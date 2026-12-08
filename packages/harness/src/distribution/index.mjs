import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { defaultAdapterRegistry } from '../../../../adapters/registry.mjs';
import { FoundationError } from '../shared/errors.mjs';
import {
  assertNoSymlinkSegments,
  collectFiles,
  digestTree,
  relativeInside,
  statOrNull,
} from '../shared/filesystem.mjs';
import { readJson, readStructuredDocument } from '../shared/structured-document.mjs';
import { canonicalJson } from '../specflow/archive-receipt.mjs';
import {
  REPO_ROOT,
  UPDATE_GUARD_RELATIVE_PATH,
  UPDATE_GUARD_SOURCE_RELATIVE_PATH,
  assertExactObjectKeys,
  assertSimpleName,
  compareSemver,
  digestFile,
  readFoundationVersion,
  stringArray,
} from '../shared/constants.mjs';
import { readProjectManifest } from '../shared/project-manifest.mjs';
import {
  describeSkillSource,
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

export async function planManagedUpdateGuard({ projectRoot, installState, producer }) {
  const sourcePath = path.join(REPO_ROOT, UPDATE_GUARD_SOURCE_RELATIVE_PATH);
  const sourceStat = await statOrNull(sourcePath);
  if (!sourceStat?.isFile() || sourceStat.isSymbolicLink()) {
    throw new FoundationError('invalid-update-guard-source', '共享 Skill Update Guard 源文件缺失或不安全');
  }
  const sourceDigest = await digestFile(sourcePath);
  const destination = path.join(projectRoot, UPDATE_GUARD_RELATIVE_PATH);
  await assertNoSymlinkSegments(projectRoot, path.dirname(destination));
  const destinationStat = await statOrNull(destination);
  if (producer) {
    if (!destinationStat && !installState.updateGuardDigest) {
      return {
        action: 'producer-skip',
        path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
        sourceDigest,
        targetDigest: null,
        conflicts: [],
      };
    }
    const targetDigest = destinationStat?.isFile() && !destinationStat.isSymbolicLink()
      ? await digestFile(destination)
      : null;
    if (targetDigest && targetDigest === installState.updateGuardDigest) {
      return {
        action: 'remove-managed',
        path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
        sourceDigest,
        targetDigest,
        conflicts: [],
      };
    }
    return {
      action: 'blocked',
      path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
      sourceDigest,
      targetDigest,
      conflicts: [{ type: 'producer-update-guard-conflict', path: UPDATE_GUARD_RELATIVE_PATH }],
    };
  }
  if (!destinationStat) {
    return {
      action: 'add',
      path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
      sourceDigest,
      targetDigest: null,
      conflicts: [],
    };
  }
  if (!destinationStat.isFile() || destinationStat.isSymbolicLink()) {
    return {
      action: 'blocked',
      path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
      sourceDigest,
      targetDigest: null,
      conflicts: [{ type: 'unsafe-update-guard-target', path: UPDATE_GUARD_RELATIVE_PATH }],
    };
  }
  const targetDigest = await digestFile(destination);
  if (targetDigest === sourceDigest) {
    return {
      action: 'noop',
      path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
      sourceDigest,
      targetDigest,
      conflicts: [],
    };
  }
  if (installState.updateGuardDigest && targetDigest === installState.updateGuardDigest) {
    return {
      action: 'update',
      path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
      sourceDigest,
      targetDigest,
      conflicts: [],
    };
  }
  return {
    action: 'blocked',
    path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
    sourceDigest,
    targetDigest,
    conflicts: [{ type: 'user-modified-update-guard', path: UPDATE_GUARD_RELATIVE_PATH }],
  };
}

export async function readSkillRecommendations(
  repoRoot,
  distribution,
  recommendationsPath = 'distribution/recommendations.json',
) {
  const root = path.resolve(repoRoot);
  const absolute = path.resolve(root, recommendationsPath);
  relativeInside(root, absolute);
  await assertNoSymlinkSegments(root, absolute);
  const stat = await statOrNull(absolute);
  const publishedNames = distribution.manifest.skills.map(({ name }) => name).sort();
  if (!stat) {
    return {
      path: null,
      defaultProfile: 'full',
      profiles: [{ name: 'full', description: 'Distribution Manifest 中的完整公开 Skill 集合。', skills: publishedNames }],
      skills: publishedNames.map((name) => ({
        name,
        tier: 'optional',
        defaultSelected: true,
        requiredWhen: '兼容旧 Distribution，按既有完整集合继续维护。',
        reason: '当前来源没有独立推荐契约，因此保持历史完整集合语义。',
        when: '由采用方按任务边界决定。',
      })),
      implicit: true,
    };
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐契约必须是仓库内的普通文件', {
      path: recommendationsPath,
    });
  }
  const recommendations = await readJson(absolute, 'Skill 推荐契约');
  assertExactObjectKeys(
    recommendations,
    ['version', 'defaultProfile', 'profiles', 'skills'],
    'Skill 推荐契约',
    'invalid-skill-recommendations',
  );
  if (recommendations.version !== 1 || !Array.isArray(recommendations.profiles) || !recommendations.profiles.length) {
    throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐契约必须使用 version 1 且至少声明一个 Profile');
  }
  if (!Array.isArray(recommendations.skills) || recommendations.skills.length !== publishedNames.length) {
    throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐契约必须覆盖全部可发布 Skill');
  }
  const profileNames = new Set();
  const profiles = recommendations.profiles.map((profile) => {
    assertExactObjectKeys(
      profile,
      ['name', 'description', 'skills'],
      'Skill 推荐 Profile',
      'invalid-skill-recommendations',
    );
    assertSimpleName(profile.name, 'Skill 推荐 Profile 名称');
    if (profileNames.has(profile.name)) {
      throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐 Profile 不能重名', { name: profile.name });
    }
    profileNames.add(profile.name);
    if (typeof profile.description !== 'string' || !profile.description.trim()) {
      throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐 Profile 必须提供非空说明', { name: profile.name });
    }
    if (!stringArray(profile.skills) || !profile.skills.length || new Set(profile.skills).size !== profile.skills.length) {
      throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐 Profile 必须声明非空且不重复的 Skill 集合', {
        name: profile.name,
      });
    }
    for (const name of profile.skills) {
      if (!publishedNames.includes(name)) {
        throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐 Profile 引用了未发布 Skill', {
          profile: profile.name,
          name,
        });
      }
    }
    return { ...profile, skills: [...profile.skills].sort() };
  });
  if (!profileNames.has(recommendations.defaultProfile)) {
    throw new FoundationError('invalid-skill-recommendations', '默认 Skill 推荐 Profile 不存在', {
      name: recommendations.defaultProfile,
    });
  }
  if (recommendations.defaultProfile !== 'core') {
    throw new FoundationError('invalid-skill-recommendations', 'version 1 推荐契约必须以 core 作为默认 Profile');
  }
  const full = profiles.find(({ name }) => name === 'full');
  if (!full || full.skills.length !== publishedNames.length || full.skills.some((name, index) => name !== publishedNames[index])) {
    throw new FoundationError('invalid-skill-recommendations', 'full Profile 必须精确覆盖 Distribution Manifest 全集');
  }
  const recommendationNames = new Set();
  const skillRecommendations = recommendations.skills.map((item) => {
    assertExactObjectKeys(
      item,
      ['name', 'tier', 'defaultSelected', 'requiredWhen', 'reason', 'when'],
      'Skill 推荐条目',
      'invalid-skill-recommendations',
    );
    assertSimpleName(item.name, 'Skill 推荐条目名称');
    if (recommendationNames.has(item.name) || !publishedNames.includes(item.name)) {
      throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐条目未知或重复', { name: item.name });
    }
    if (
      !['core', 'onboarding', 'optional'].includes(item.tier) ||
      typeof item.defaultSelected !== 'boolean' ||
      typeof item.requiredWhen !== 'string' ||
      !item.requiredWhen.trim() ||
      typeof item.reason !== 'string' ||
      !item.reason.trim() ||
      typeof item.when !== 'string' ||
      !item.when.trim()
    ) {
      throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐条目必须声明有效层级和适用条件', {
        name: item.name,
      });
    }
    recommendationNames.add(item.name);
    return item;
  });
  if (publishedNames.some((name) => !recommendationNames.has(name))) {
    throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐条目遗漏可发布 Skill');
  }
  const core = profiles.find(({ name }) => name === 'core');
  const coreRecommendations = skillRecommendations
    .filter(({ tier }) => tier === 'core')
    .map(({ name }) => name)
    .sort();
  if (
    !core ||
    core.skills.length !== coreRecommendations.length ||
    core.skills.some((name, index) => name !== coreRecommendations[index])
  ) {
    throw new FoundationError('invalid-skill-recommendations', 'core Profile 必须精确覆盖 tier=core 的 Skill');
  }
  for (const item of skillRecommendations) {
    if (item.defaultSelected !== core.skills.includes(item.name)) {
      throw new FoundationError('invalid-skill-recommendations', 'defaultSelected 必须与 core Profile 精确一致', {
        name: item.name,
      });
    }
  }
  return {
    path: path.relative(root, absolute).split(path.sep).join('/'),
    defaultProfile: recommendations.defaultProfile,
    profiles,
    skills: skillRecommendations.sort((left, right) => left.name.localeCompare(right.name)),
    implicit: false,
  };
}

export async function readDistributionManifest(repoRoot, manifestPath) {
  const root = path.resolve(repoRoot);
  const absolute = path.resolve(root, manifestPath);
  relativeInside(root, absolute);
  await assertNoSymlinkSegments(root, absolute);
  const stat = await statOrNull(absolute);
  if (!stat?.isFile() || stat.isSymbolicLink()) {
    throw new FoundationError('invalid-distribution-manifest', 'Distribution Manifest 必须是仓库内的普通文件', {
      path: manifestPath,
    });
  }
  const manifest = await readStructuredDocument(absolute, 'Distribution Manifest');
  assertExactObjectKeys(manifest, ['version', 'skills'], 'Distribution Manifest', 'invalid-distribution-manifest');
  if (manifest.version !== 1 || !Array.isArray(manifest.skills) || !manifest.skills.length) {
    throw new FoundationError('invalid-distribution-manifest', 'Distribution Manifest 必须使用 version 1 且至少声明一个 Skill');
  }

  const names = new Set();
  const runtimeSkills = new Map();
  for (const entry of manifest.skills) {
    assertExactObjectKeys(
      entry,
      ['name', 'source', 'version', 'distributable', 'required_files', 'optional_resources'],
      'Distribution Skill 条目',
      'invalid-distribution-manifest',
    );
    assertSimpleName(entry.name, 'Distribution Skill 名称');
    if (names.has(entry.name)) {
      throw new FoundationError('invalid-distribution-manifest', 'Distribution Manifest 不能重复声明 Skill', {
        name: entry.name,
      });
    }
    names.add(entry.name);
    if (entry.source !== `skills/${entry.name}` || entry.distributable !== true) {
      throw new FoundationError(
        'invalid-distribution-manifest',
        '可分发 Skill 必须显式声明仓库内 skills/<name> 来源与 distributable: true',
        { name: entry.name },
      );
    }
    assertExactObjectKeys(entry.version, ['type', 'value'], 'Distribution Skill 版本', 'invalid-distribution-manifest');
    if (entry.version.type !== 'content-hash' || !/^sha256:[a-f0-9]{64}$/u.test(entry.version.value)) {
      throw new FoundationError('invalid-distribution-manifest', 'Skill 版本必须是有效的 SHA-256 内容摘要', {
        name: entry.name,
      });
    }
    if (!stringArray(entry.required_files) || !entry.required_files.includes('SKILL.md')) {
      throw new FoundationError('invalid-distribution-manifest', 'required_files 必须包含 SKILL.md', { name: entry.name });
    }
    const allowedOptionalResources = new Set(['agents', 'references', 'assets', 'scripts', 'evals', 'tests']);
    if (
      !Array.isArray(entry.optional_resources) ||
      entry.optional_resources.some((item) => typeof item !== 'string' || !allowedOptionalResources.has(item)) ||
      new Set(entry.optional_resources).size !== entry.optional_resources.length
    ) {
      throw new FoundationError('invalid-distribution-manifest', 'optional_resources 包含未知或重复目录', {
        name: entry.name,
      });
    }
    if (new Set(entry.required_files).size !== entry.required_files.length) {
      throw new FoundationError('invalid-distribution-manifest', 'required_files 不能重复', { name: entry.name });
    }
    for (const relative of entry.required_files) {
      if (!/^[A-Za-z0-9._/-]+$/u.test(relative) || path.isAbsolute(relative) || relative.split('/').includes('..')) {
        throw new FoundationError('invalid-distribution-manifest', 'required_files 只能引用 Skill 内的安全相对路径', {
          name: entry.name,
          path: relative,
        });
      }
      const requiredPath = path.resolve(root, entry.source, relative);
      relativeInside(path.join(root, entry.source), requiredPath);
      const requiredStat = await statOrNull(requiredPath);
      if (!requiredStat?.isFile() || requiredStat.isSymbolicLink()) {
        throw new FoundationError('invalid-distribution-manifest', 'Distribution Skill 缺少 required_files 声明的文件', {
          name: entry.name,
          path: relative,
        });
      }
    }
    const runtimeFiles = [...entry.required_files];
    for (const resource of entry.optional_resources) {
      const resourceRoot = path.resolve(root, entry.source, resource);
      relativeInside(path.join(root, entry.source), resourceRoot);
      const resourceStat = await statOrNull(resourceRoot);
      if (!resourceStat) continue;
      if (!resourceStat.isDirectory() || resourceStat.isSymbolicLink()) {
        throw new FoundationError('invalid-distribution-manifest', 'optional_resources 必须引用 Skill 内的普通目录', {
          name: entry.name,
          resource,
        });
      }
      for (const relative of await collectFiles(resourceRoot)) {
        runtimeFiles.push(path.join(resource, relative));
      }
    }
    const runtime = await describeSkillSource(entry.name, { repoRoot: root, files: runtimeFiles });
    runtimeSkills.set(entry.name, runtime);
  }
  return {
    path: path.relative(root, absolute).split(path.sep).join('/'),
    digest: `sha256:${createHash('sha256').update(canonicalJson(manifest)).digest('hex')}`,
    manifest,
    runtimeSkills,
  };
}

function selectDistributionProfile({
  distribution,
  recommendations,
  state,
  requestedProfile,
  requestedIncludes = [],
  sourceRuntime,
}) {
  let name;
  let source;
  if (sourceRuntime) {
    if (requestedProfile && requestedProfile !== 'full') {
      throw new FoundationError(
        'source-runtime-profile-not-supported',
        'Foundation 生产者 Source Link 固定暴露完整 Skill 源目录，只支持 full Profile',
        { requestedProfile },
      );
    }
    name = 'full';
    source = 'source-runtime';
  } else if (requestedProfile) {
    assertSimpleName(requestedProfile, 'Distribution Profile');
    name = requestedProfile;
    source = 'explicit';
  } else if (state.distributionProfile) {
    name = state.distributionProfile;
    source = 'installed-state';
  } else if (state.foundationVersion) {
    name = 'full';
    source = 'legacy-full';
  } else {
    name = recommendations.defaultProfile;
    source = 'default';
  }
  const profile = recommendations.profiles.find((item) => item.name === name);
  if (!profile) {
    throw new FoundationError('unknown-distribution-profile', '未知 Distribution Profile', {
      requested: name,
      available: recommendations.profiles.map((item) => item.name),
    });
  }
  const published = new Set(distribution.manifest.skills.map((entry) => entry.name));
  if (!stringArray(requestedIncludes) || new Set(requestedIncludes).size !== requestedIncludes.length) {
    throw new FoundationError('invalid-distribution-selection', 'include-skill 必须是非重复的 Skill 名称集合');
  }
  for (const includedName of requestedIncludes) {
    assertSimpleName(includedName, 'include-skill');
    if (!published.has(includedName)) {
      throw new FoundationError('invalid-distribution-selection', 'include-skill 引用了未发布 Skill', {
        name: includedName,
      });
    }
    if (profile.skills.includes(includedName)) {
      throw new FoundationError('invalid-distribution-selection', 'include-skill 已包含在所选 Profile 中', {
        profile: name,
        name: includedName,
      });
    }
  }
  const maintainedNames = new Set(profile.skills);
  for (const includedName of requestedIncludes) maintainedNames.add(includedName);
  for (const installedName of Object.keys(state.records)) {
    if (published.has(installedName)) maintainedNames.add(installedName);
  }
  const entries = distribution.manifest.skills.filter((entry) => maintainedNames.has(entry.name));
  return {
    name,
    source,
    description: profile.description,
    minimumSkills: profile.skills,
    includedSkills: [...requestedIncludes].sort(),
    maintainedSkills: entries.map((entry) => entry.name),
    entries,
  };
}

export async function recommendSkills({
  manifestPath = 'distribution/manifest.yaml',
  recommendationsPath = 'distribution/recommendations.json',
  repoRoot = REPO_ROOT,
} = {}) {
  const distribution = await readDistributionManifest(repoRoot, manifestPath);
  const recommendations = await readSkillRecommendations(repoRoot, distribution, recommendationsPath);
  return {
    ok: true,
    command: 'skill-recommend',
    manifest: distribution.path,
    recommendations: recommendations.path,
    defaultProfile: recommendations.defaultProfile,
    firstApplyRequiresExplicitSelection: true,
    selectionOptions: [
      {
        id: 'core',
        profile: 'core',
        includeSkillsAllowed: false,
        description: '安装默认核心集合。',
      },
      {
        id: 'core-plus-optional',
        profile: 'core',
        includeSkillsAllowed: true,
        description: '安装核心集合，并通过一个或多个 include-skill 增加接入期或可选能力。',
      },
      {
        id: 'full',
        profile: 'full',
        includeSkillsAllowed: false,
        description: '安装完整公开能力目录。',
      },
    ],
    profiles: recommendations.profiles,
    skills: recommendations.skills,
  };
}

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

export async function applyManagedUpdateGuard(projectRoot, guardPlan) {
  if (guardPlan.action === 'noop') {
    const state = await readInstallState(projectRoot);
    if (state.updateGuardDigest !== guardPlan.sourceDigest) {
      state.updateGuardDigest = guardPlan.sourceDigest;
      await writeInstallState(projectRoot, state);
      return 'recorded';
    }
    return 'unchanged';
  }
  if (!['add', 'update'].includes(guardPlan.action)) {
    throw new FoundationError('invalid-update-guard-plan', '消费者 Update Guard 计划不可写入', { action: guardPlan.action });
  }
  const source = path.join(REPO_ROOT, UPDATE_GUARD_SOURCE_RELATIVE_PATH);
  if ((await digestFile(source)) !== guardPlan.sourceDigest) {
    throw new FoundationError('update-guard-source-changed', 'Update Guard 源在计划后发生变化');
  }
  const destination = path.join(projectRoot, UPDATE_GUARD_RELATIVE_PATH);
  const directory = path.dirname(destination);
  await assertNoSymlinkSegments(projectRoot, directory);
  await mkdir(directory, { recursive: true });
  const temporary = `${destination}.tmp-${randomUUID()}`;
  const backup = `${destination}.backup-${randomUUID()}`;
  const beforeState = await readInstallState(projectRoot);
  const state = structuredClone(beforeState);
  let movedExisting = false;
  let completed = false;
  try {
    await cp(source, temporary, { errorOnExist: true, force: false });
    if ((await digestFile(temporary)) !== guardPlan.sourceDigest) {
      throw new FoundationError('update-guard-copy-mismatch', 'Update Guard 复制摘要不一致');
    }
    if (guardPlan.action === 'update') {
      await rename(destination, backup);
      movedExisting = true;
    }
    await rename(temporary, destination);
    state.updateGuardDigest = guardPlan.sourceDigest;
    await writeInstallState(projectRoot, state);
    completed = true;
    if (movedExisting) await rm(backup, { force: true });
    return guardPlan.action === 'add' ? 'installed' : 'updated';
  } catch (error) {
    if (movedExisting) {
      await rm(destination, { force: true }).catch(() => {});
      await rename(backup, destination).catch(() => {});
    } else {
      await rm(destination, { force: true }).catch(() => {});
    }
    await writeInstallState(projectRoot, beforeState).catch(() => {});
    throw error;
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
    if (completed) await rm(backup, { force: true }).catch(() => {});
  }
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

function distributionHasManagedState(plan) {
  if (plan.runtimeMode === 'source-link') return plan.sourceLinkAction !== 'add';
  return plan.items.some(({ plan: itemPlan }) => itemPlan.managed);
}

function distributionNeedsApply(plan) {
  if (plan.runtimeMode === 'source-link') return plan.sourceLinkAction !== 'noop';
  return plan.updateGuard.action !== 'noop' || plan.items.some(({ action }) => action !== 'noop');
}

export async function planUpgrade(options = {}) {
  const distribution = await planDistribution(options);
  const installedFoundationVersion = distribution.installedFoundationVersion;
  const foundationVersion = distribution.foundationVersion;
  const conflicts = [...distribution.conflicts];
  let action = 'blocked';

  if (!distributionHasManagedState(distribution)) {
    conflicts.push({
      type: 'foundation-not-installed',
      message: '目标项目尚未通过 Distribution 安装 Foundation；请使用安装流程而不是 Upgrade',
    });
  } else if (installedFoundationVersion === null) {
    action = 'migrate';
  } else {
    const versionDirection = compareSemver(installedFoundationVersion, foundationVersion);
    if (versionDirection === null) {
      conflicts.push({ type: 'invalid-installed-foundation-version', version: installedFoundationVersion });
    } else if (versionDirection > 0) {
      conflicts.push({
        type: 'foundation-downgrade-not-supported',
        installedFoundationVersion,
        requestedFoundationVersion: foundationVersion,
      });
    } else if (versionDirection < 0) {
      action = 'upgrade';
    } else {
      action = distributionNeedsApply(distribution) ? 'refresh' : 'noop';
    }
  }

  if (conflicts.length) action = 'blocked';
  return {
    ok: conflicts.length === 0,
    command: 'upgrade-plan',
    status: conflicts.length ? 'blocked' : 'planned',
    action,
    target: distribution.target,
    installedFoundationVersion,
    foundationVersion,
    conflicts,
    distribution,
  };
}

export async function applyUpgrade(options = {}) {
  const plan = await planUpgrade(options);
  if (!plan.ok) {
    throw new FoundationError('upgrade-conflict', 'Foundation 升级计划存在冲突，目标保持不变', { plan });
  }
  const distribution = plan.action === 'noop' ? null : await applyDistribution(options);
  const verification = await verifyDistribution(options);
  if (!verification.ok) {
    throw new FoundationError('upgrade-verification-failed', 'Foundation 升级后校验失败', { plan, verification });
  }
  const statuses = {
    migrate: 'migrated',
    noop: 'unchanged',
    refresh: 'refreshed',
    upgrade: 'upgraded',
  };
  return {
    ok: true,
    command: 'upgrade-apply',
    status: statuses[plan.action],
    action: plan.action,
    target: plan.target,
    previousFoundationVersion: plan.installedFoundationVersion,
    foundationVersion: plan.foundationVersion,
    distribution,
    verification,
  };
}
