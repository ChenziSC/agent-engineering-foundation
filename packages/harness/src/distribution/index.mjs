import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { defaultAdapterRegistry } from '../../../../adapters/registry.mjs';
import { FoundationError } from '../shared/errors.mjs';
import {
  assertNoSymlinkSegments,
  digestTree,
  statOrNull,
} from '../shared/filesystem.mjs';
import {
  REPO_ROOT,
  UPDATE_GUARD_RELATIVE_PATH,
  UPDATE_GUARD_SOURCE_RELATIVE_PATH,
  digestFile,
  readFoundationVersion,
} from '../shared/constants.mjs';
import { readProjectManifest } from '../shared/project-manifest.mjs';
import {
  installSkill,
  inspectProjectSourceLink,
  inspectReplaceableRuntimeDirectory,
  planSkill,
  readInstallState,
  resolveHost,
  resolveHostSkillsDirectory,
  resolveProjectSourceRuntime,
  updateSkill,
  validSourceRuntimeRecord,
  writeInstallState,
} from './skills.mjs';
import { applyManagedUpdateGuard, planManagedUpdateGuard } from './guard.mjs';
import {
  readDistributionManifest,
  readSkillRecommendations,
  selectDistributionProfile,
} from './manifest.mjs';

export { readDistributionManifest, readSkillRecommendations, recommendSkills } from './manifest.mjs';
export { applyManagedUpdateGuard, planManagedUpdateGuard } from './guard.mjs';

export async function planDistribution({
  target,
  manifestPath = 'distribution/manifest.yaml',
  recommendationsPath = 'distribution/recommendations.json',
  profile,
  includeSkills = [],
  repoRoot = REPO_ROOT,
  adapterRegistry = defaultAdapterRegistry,
} = {}) {
  const distribution = await readDistributionManifest(repoRoot, manifestPath);
  const recommendations = await readSkillRecommendations(repoRoot, distribution, recommendationsPath);
  const foundationVersion = await readFoundationVersion(repoRoot);
  const projectRoot = path.resolve(target);
  const installState = await readInstallState(projectRoot);
  const projectManifest = await readProjectManifest(projectRoot);
  const hostIntegration = projectManifest.integrations.find((integration) => integration.capability === 'host');
  const hostAdapter = resolveHost(adapterRegistry, hostIntegration.adapterId);
  const sourceRuntime = resolveProjectSourceRuntime(hostAdapter, projectRoot, hostIntegration, repoRoot);
  const selection = selectDistributionProfile({
    distribution,
    recommendations,
    state: installState,
    requestedProfile: profile,
    requestedIncludes: includeSkills,
    sourceRuntime,
  });
  const updateGuard = await planManagedUpdateGuard({
    projectRoot,
    installState,
    producer: Boolean(sourceRuntime),
  });
  const items = [];
  for (const entry of selection.entries) {
    const source = distribution.runtimeSkills.get(entry.name);
    if (source.digest !== entry.version.value) {
      throw new FoundationError('distribution-source-mismatch', 'Distribution Manifest 的版本摘要与 Skill 内容不一致', {
        name: entry.name,
        declared: entry.version.value,
        actual: source.digest,
      });
    }
    if (!sourceRuntime) {
      const operation = installState.records[entry.name] ? 'update' : 'install';
      items.push({
        entry,
        sourceFiles: source.files,
        plan: await planSkill({
          target: projectRoot,
          name: entry.name,
          operation,
          repoRoot,
          adapterRegistry,
          sourceFiles: source.files,
        }),
      });
    }
  }
  if (sourceRuntime) {
    const link = await inspectProjectSourceLink(projectRoot, sourceRuntime);
    let sourceLinkAction = 'blocked';
    const conflicts = [...updateGuard.conflicts];
    if (link.status === 'missing') sourceLinkAction = 'add';
    else if (link.status === 'valid') {
      const recordsCurrent = distribution.manifest.skills.every((entry) =>
        validSourceRuntimeRecord(installState.records[entry.name], {
          hostId: hostIntegration.adapterId,
          projectRoot,
          skillsRoot: sourceRuntime.skillsRoot,
          entry,
        }));
      sourceLinkAction =
        recordsCurrent &&
        installState.foundationVersion === foundationVersion &&
        installState.distributionProfile === selection.name &&
        updateGuard.action === 'producer-skip'
          ? 'noop'
          : 'refresh-state';
    } else if (
      link.status === 'not-link' &&
      (await inspectReplaceableRuntimeDirectory(
        projectRoot,
        sourceRuntime,
        distribution.manifest,
        installState,
        hostIntegration.adapterId,
      ))
    ) {
      sourceLinkAction = 'replace-managed-copy';
    } else {
      conflicts.push({
        type: link.status === 'wrong-target' ? 'source-link-target-mismatch' : 'source-runtime-target-conflict',
        path: path.relative(projectRoot, sourceRuntime.skillsRoot).split(path.sep).join('/'),
      });
    }
    return {
      ok: conflicts.length === 0,
      command: 'distribution-plan',
      status: conflicts.length ? 'blocked' : 'planned',
      runtimeMode: 'source-link',
      sourceLinkAction,
      sourceLink: {
        path: path.relative(projectRoot, sourceRuntime.skillsRoot).split(path.sep).join('/'),
        target: sourceRuntime.linkTarget.split(path.sep).join('/'),
      },
      manifest: distribution.path,
      manifestDigest: distribution.digest,
      recommendations: recommendations.path,
      profile: selection.name,
      profileSource: selection.source,
      profileMinimumSkills: selection.minimumSkills,
      includedSkills: selection.includedSkills,
      maintainedSkills: selection.maintainedSkills,
      firstApplyRequiresExplicitSelection: false,
      foundationVersion,
      installedFoundationVersion: installState.foundationVersion || null,
      target: projectRoot,
      items: distribution.manifest.skills.map((entry) => ({
        name: entry.name,
        version: entry.version.value,
        action: sourceLinkAction,
      })),
      updateGuard,
      conflicts,
    };
  }
  const conflicts = [
    ...items.flatMap(({ entry, plan }) => plan.conflicts.map((conflict) => ({ name: entry.name, ...conflict }))),
    ...updateGuard.conflicts,
  ];
  return {
    ok: conflicts.length === 0,
    command: 'distribution-plan',
    status: conflicts.length ? 'blocked' : 'planned',
    runtimeMode: 'copy',
    manifest: distribution.path,
    manifestDigest: distribution.digest,
    recommendations: recommendations.path,
    profile: selection.name,
    profileSource: selection.source,
    profileMinimumSkills: selection.minimumSkills,
    includedSkills: selection.includedSkills,
    maintainedSkills: selection.maintainedSkills,
    firstApplyRequiresExplicitSelection:
      !recommendations.implicit &&
      installState.foundationVersion === undefined &&
      Object.keys(installState.records).length === 0,
    foundationVersion,
    installedFoundationVersion: installState.foundationVersion || null,
    target: projectRoot,
    items: items.map(({ entry, plan }) => ({ name: entry.name, version: entry.version.value, action: plan.action, plan })),
    updateGuard,
    conflicts,
  };
}

export async function applyDistribution(options = {}) {
  const plan = await planDistribution(options);
  if (
    plan.firstApplyRequiresExplicitSelection &&
    !options.profile
  ) {
    throw new FoundationError(
      'skill-selection-required',
      '首次 Distribution Apply 必须在用户确认后显式传入 --profile core 或 --profile full',
      {
        recommendCommand: 'agent-foundation skill recommend',
        planCommand: 'agent-foundation distribution plan --profile <core|full> [--include-skill <name>]',
      },
    );
  }
  if (!plan.ok) {
    throw new FoundationError('distribution-conflict', 'Distribution 计划存在冲突，未开始写入', { plan });
  }
  const distribution = await readDistributionManifest(
    options.repoRoot || REPO_ROOT,
    options.manifestPath || 'distribution/manifest.yaml',
  );
  if (plan.runtimeMode === 'source-link') {
    const projectRoot = path.resolve(plan.target);
    const repoRoot = path.resolve(options.repoRoot || REPO_ROOT);
    const projectManifest = await readProjectManifest(projectRoot);
    const hostIntegration = projectManifest.integrations.find((integration) => integration.capability === 'host');
    const adapterRegistry = options.adapterRegistry || defaultAdapterRegistry;
    const hostAdapter = resolveHost(adapterRegistry, hostIntegration.adapterId);
    const sourceRuntime = resolveProjectSourceRuntime(hostAdapter, projectRoot, hostIntegration, repoRoot);
    const state = await readInstallState(projectRoot);
    const beforeState = structuredClone(state);
    const backup = `${sourceRuntime.skillsRoot}.backup-${randomUUID()}`;
    const updateGuardPath = path.join(projectRoot, UPDATE_GUARD_RELATIVE_PATH);
    const updateGuardBackup = `${updateGuardPath}.backup-${randomUUID()}`;
    let createdLink = false;
    let movedManagedCopy = false;
    let movedManagedUpdateGuard = false;
    let completed = false;
    const now = new Date().toISOString();
    try {
      if (plan.sourceLinkAction === 'replace-managed-copy') {
        await rename(sourceRuntime.skillsRoot, backup);
        movedManagedCopy = true;
      }
      if (['add', 'replace-managed-copy'].includes(plan.sourceLinkAction)) {
        await mkdir(path.dirname(sourceRuntime.skillsRoot), { recursive: true });
        await symlink(sourceRuntime.linkTarget, sourceRuntime.skillsRoot, 'dir');
        createdLink = true;
      }
      if (plan.updateGuard.action === 'remove-managed') {
        await rename(updateGuardPath, updateGuardBackup);
        movedManagedUpdateGuard = true;
      }
      state.foundationVersion = plan.foundationVersion;
      state.distributionProfile = plan.profile;
      delete state.updateGuardDigest;
      state.records = Object.fromEntries(
        distribution.manifest.skills.map((entry) => {
          const previous = beforeState.records[entry.name];
          return [
            entry.name,
            {
              host: hostIntegration.adapterId,
              mode: 'source',
              scope: 'project',
              path: path.relative(projectRoot, path.join(sourceRuntime.skillsRoot, entry.name)).split(path.sep).join('/'),
              source: entry.source,
              installedAt: previous?.installedAt || now,
              updatedAt: now,
            },
          ];
        }),
      );
      if (plan.sourceLinkAction !== 'noop' || movedManagedUpdateGuard) {
        await writeInstallState(projectRoot, state);
      }
      const verification = await verifyDistribution(options);
      if (!verification.ok) {
        throw new FoundationError('distribution-verification-failed', 'Source Link 应用后校验失败', { verification });
      }
      if (movedManagedCopy) await rm(backup, { recursive: true, force: true });
      if (movedManagedUpdateGuard) await rm(updateGuardBackup, { force: true });
      completed = true;
      return {
        ok: true,
        command: 'distribution-apply',
        status: plan.sourceLinkAction === 'noop' && !movedManagedUpdateGuard ? 'unchanged' : 'applied',
        runtimeMode: 'source-link',
        manifest: plan.manifest,
        manifestDigest: plan.manifestDigest,
        profile: plan.profile,
        includedSkills: plan.includedSkills,
        foundationVersion: plan.foundationVersion,
        target: plan.target,
        sourceLink: plan.sourceLink,
        updateGuard: plan.updateGuard,
      };
    } catch (error) {
      if (createdLink) await rm(sourceRuntime.skillsRoot, { force: true }).catch(() => {});
      if (movedManagedCopy) await rename(backup, sourceRuntime.skillsRoot).catch(() => {});
      if (movedManagedUpdateGuard) await rename(updateGuardBackup, updateGuardPath).catch(() => {});
      await writeInstallState(projectRoot, beforeState).catch(() => {});
      throw error;
    } finally {
      await rm(backup, { recursive: true, force: true }).catch(() => {});
      if (completed) await rm(updateGuardBackup, { force: true }).catch(() => {});
    }
  }
  const results = [];
  for (const item of plan.items) {
    const currentSource = distribution.runtimeSkills.get(item.name);
    if (currentSource.digest !== item.version) {
      throw new FoundationError('distribution-source-mismatch', 'Distribution Apply 前 Skill 内容已偏离 Manifest', {
        name: item.name,
        declared: item.version,
        actual: currentSource.digest,
      });
    }
    const apply = item.plan.operation === 'update' ? updateSkill : installSkill;
    results.push(
      await apply({
        target: plan.target,
        name: item.name,
        repoRoot: options.repoRoot || REPO_ROOT,
        adapterRegistry: options.adapterRegistry || defaultAdapterRegistry,
        sourceFiles: currentSource.files,
      }),
    );
  }
  const updateGuardStatus = await applyManagedUpdateGuard(
    path.resolve(plan.target),
    plan.updateGuard,
  );
  const installState = await readInstallState(plan.target);
  const installStateChanged =
    installState.foundationVersion !== plan.foundationVersion ||
    installState.distributionProfile !== plan.profile;
  if (installStateChanged) {
    installState.foundationVersion = plan.foundationVersion;
    installState.distributionProfile = plan.profile;
    await writeInstallState(plan.target, installState);
  }
  const verification = await verifyDistribution(options);
  if (!verification.ok) {
    throw new FoundationError('distribution-verification-failed', 'Distribution Apply 后校验失败；已完成项保持可重入状态', {
      verification,
    });
  }
  return {
    ok: true,
    command: 'distribution-apply',
    status:
      results.every((result) => result.status === 'unchanged') &&
      !installStateChanged &&
      updateGuardStatus === 'unchanged'
        ? 'unchanged'
        : 'applied',
    runtimeMode: 'copy',
    manifest: plan.manifest,
    manifestDigest: plan.manifestDigest,
    profile: plan.profile,
    includedSkills: plan.includedSkills,
    foundationVersion: plan.foundationVersion,
    target: plan.target,
    updateGuard: { ...plan.updateGuard, status: updateGuardStatus },
    results,
  };
}

export async function verifyDistribution({
  target,
  manifestPath = 'distribution/manifest.yaml',
  recommendationsPath = 'distribution/recommendations.json',
  profile,
  includeSkills = [],
  repoRoot = REPO_ROOT,
  adapterRegistry = defaultAdapterRegistry,
} = {}) {
  const distribution = await readDistributionManifest(repoRoot, manifestPath);
  const recommendations = await readSkillRecommendations(repoRoot, distribution, recommendationsPath);
  const foundationVersion = await readFoundationVersion(repoRoot);
  const projectRoot = path.resolve(target);
  const state = await readInstallState(projectRoot);
  const projectManifest = await readProjectManifest(projectRoot);
  const hostIntegration = projectManifest.integrations.find((integration) => integration.capability === 'host');
  const hostAdapter = resolveHost(adapterRegistry, hostIntegration.adapterId);
  const skillsRoot = resolveHostSkillsDirectory(hostAdapter, projectRoot, hostIntegration);
  const sourceRuntime = resolveProjectSourceRuntime(hostAdapter, projectRoot, hostIntegration, repoRoot);
  const selection = selectDistributionProfile({
    distribution,
    recommendations,
    state,
    requestedProfile: profile,
    requestedIncludes: includeSkills,
    sourceRuntime,
  });
  const errors = [];
  const checks = [];
  if (state.foundationVersion !== foundationVersion) {
    errors.push({
      code: 'distribution-foundation-version-mismatch',
      expected: foundationVersion,
      actual: state.foundationVersion || null,
    });
  } else {
    checks.push({ code: 'distribution-foundation-version', version: foundationVersion, status: 'pass' });
  }
  if (sourceRuntime) {
    const producerGuard = await statOrNull(path.join(projectRoot, UPDATE_GUARD_RELATIVE_PATH));
    if (producerGuard || state.updateGuardDigest) {
      errors.push({ code: 'distribution-producer-update-guard-present', path: UPDATE_GUARD_RELATIVE_PATH });
    } else {
      checks.push({ code: 'distribution-update-guard', mode: 'producer-skip', status: 'pass' });
    }
    const link = await inspectProjectSourceLink(projectRoot, sourceRuntime);
    if (link.status !== 'valid') {
      errors.push({
        code: link.status === 'wrong-target' ? 'distribution-source-link-target-mismatch' : 'distribution-source-link-missing',
        path: path.relative(projectRoot, sourceRuntime.skillsRoot).split(path.sep).join('/'),
      });
    } else {
      checks.push({
        code: 'distribution-source-link',
        path: path.relative(projectRoot, sourceRuntime.skillsRoot).split(path.sep).join('/'),
        target: sourceRuntime.linkTarget.split(path.sep).join('/'),
        status: 'pass',
      });
    }
    for (const entry of selection.entries) {
      const source = distribution.runtimeSkills.get(entry.name);
      if (source.digest !== entry.version.value) {
        errors.push({
          code: 'distribution-source-mismatch',
          name: entry.name,
          declared: entry.version.value,
          actual: source.digest,
        });
        continue;
      }
      const record = state.records[entry.name];
      if (
        !validSourceRuntimeRecord(record, {
          hostId: hostIntegration.adapterId,
          projectRoot,
          skillsRoot,
          entry,
        })
      ) {
        errors.push({ code: 'distribution-install-record-mismatch', name: entry.name });
        continue;
      }
      checks.push({ code: 'distribution-skill-source', name: entry.name, digest: source.digest, status: 'pass' });
    }
    return {
      ok: errors.length === 0,
      command: 'distribution-verify',
      status: errors.length ? 'fail' : 'pass',
      runtimeMode: 'source-link',
      manifest: distribution.path,
      manifestDigest: distribution.digest,
      recommendations: recommendations.path,
      profile: selection.name,
      profileSource: selection.source,
      profileMinimumSkills: selection.minimumSkills,
      includedSkills: selection.includedSkills,
      maintainedSkills: selection.maintainedSkills,
      foundationVersion,
      target: projectRoot,
      errors,
      checks,
    };
  }
  const updateGuardPath = path.join(projectRoot, UPDATE_GUARD_RELATIVE_PATH);
  try {
    await assertNoSymlinkSegments(projectRoot, updateGuardPath);
    const updateGuardStat = await statOrNull(updateGuardPath);
    const updateGuardSource = path.join(REPO_ROOT, UPDATE_GUARD_SOURCE_RELATIVE_PATH);
    const expectedGuardDigest = await digestFile(updateGuardSource);
    const actualGuardDigest = updateGuardStat?.isFile() && !updateGuardStat.isSymbolicLink()
      ? await digestFile(updateGuardPath)
      : null;
    if (actualGuardDigest !== expectedGuardDigest || state.updateGuardDigest !== expectedGuardDigest) {
      errors.push({
        code: 'distribution-update-guard-mismatch',
        expected: expectedGuardDigest,
        actual: actualGuardDigest,
        recorded: state.updateGuardDigest || null,
      });
    } else {
      checks.push({ code: 'distribution-update-guard', mode: 'consumer-copy', digest: actualGuardDigest, status: 'pass' });
    }
  } catch (error) {
    errors.push({ code: error.code || 'distribution-update-guard-invalid', message: error.message });
  }
  for (const entry of selection.entries) {
    const source = distribution.runtimeSkills.get(entry.name);
    if (source.digest !== entry.version.value) {
      errors.push({ code: 'distribution-source-mismatch', name: entry.name, declared: entry.version.value, actual: source.digest });
      continue;
    }
    const record = state.records[entry.name];
    const expectedPath = path.join(skillsRoot, entry.name);
    if (!record) {
      errors.push({ code: 'distribution-skill-not-installed', name: entry.name });
      continue;
    }
    if (
      record.host !== hostIntegration.adapterId ||
      record.scope !== 'project' ||
      path.resolve(projectRoot, record.path) !== expectedPath ||
      record.digest !== entry.version.value
    ) {
      errors.push({ code: 'distribution-install-record-mismatch', name: entry.name });
      continue;
    }
    try {
      await assertNoSymlinkSegments(projectRoot, expectedPath);
      const destinationStat = await statOrNull(expectedPath);
      const digest = destinationStat?.isDirectory() && !destinationStat.isSymbolicLink() ? await digestTree(expectedPath) : null;
      if (digest !== entry.version.value) errors.push({ code: 'distribution-installed-content-mismatch', name: entry.name, actual: digest });
      else checks.push({ code: 'distribution-skill', name: entry.name, digest, status: 'pass' });
    } catch (error) {
      errors.push({ code: error.code || 'distribution-installed-content-invalid', name: entry.name, message: error.message });
    }
  }
  return {
    ok: errors.length === 0,
    command: 'distribution-verify',
    status: errors.length ? 'fail' : 'pass',
    runtimeMode: 'copy',
    manifest: distribution.path,
    manifestDigest: distribution.digest,
    recommendations: recommendations.path,
    profile: selection.name,
    profileSource: selection.source,
    profileMinimumSkills: selection.minimumSkills,
    includedSkills: selection.includedSkills,
    maintainedSkills: selection.maintainedSkills,
    foundationVersion,
    target: projectRoot,
    errors,
    checks,
  };
}

export function distributionHasManagedState(plan) {
  if (plan.runtimeMode === 'source-link') return plan.sourceLinkAction !== 'add';
  return plan.items.some(({ plan: itemPlan }) => itemPlan.managed);
}

export function distributionNeedsApply(plan) {
  if (plan.runtimeMode === 'source-link') return plan.sourceLinkAction !== 'noop';
  return plan.updateGuard.action !== 'noop' || plan.items.some(({ action }) => action !== 'noop');
}
