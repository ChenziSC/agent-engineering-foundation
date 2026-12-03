import { createHash } from 'node:crypto';
import path from 'node:path';
import { resolveDeliveryEvidenceProvider } from '../../../../adapters/delivery-evidence/remote-resolver.mjs';
import { defaultAdapterRegistry } from '../../../../adapters/registry.mjs';
import { FoundationError } from '../shared/errors.mjs';
import { assertNoSymlinkSegments, relativeInside, statOrNull } from '../shared/filesystem.mjs';
import { readStructuredDocument } from '../shared/structured-document.mjs';
import { findIndexFile, pathsOverlap, safeProjectPath, stringArray } from '../shared/constants.mjs';
import { governanceConfiguration } from '../shared/project-manifest.mjs';
import { canonicalJson, verifyLifecycleChain } from '../specflow/archive-receipt.mjs';
import { isControlMarkdownPath, isSafePackageScriptsOnlyChange } from '../specflow/alignment.mjs';

export async function inspectSourceControlSnapshot(
  target,
  {
    baseRevision,
    sourceRevision = 'HEAD',
    includePaths = [],
    excludePaths = [],
    provider = 'local-git',
    adapterRegistry = defaultAdapterRegistry,
  } = {},
) {
  const projectRoot = path.resolve(target);
  if (typeof baseRevision !== 'string' || !baseRevision.trim()) {
    throw new FoundationError('invalid-source-control-revision', '必须提供非空 baseRevision');
  }
  if (typeof sourceRevision !== 'string' || !sourceRevision.trim()) {
    throw new FoundationError('invalid-source-control-revision', 'sourceRevision 必须是非空字符串');
  }
  if (typeof provider !== 'string' || !provider.trim()) {
    throw new FoundationError('invalid-source-control-provider', 'provider 必须是非空字符串');
  }
  for (const [label, values] of [
    ['includePaths', includePaths],
    ['excludePaths', excludePaths],
  ]) {
    if (!Array.isArray(values) || values.some((value) => typeof value !== 'string')) {
      throw new FoundationError('invalid-source-control-path', `${label} 必须是相对路径数组`);
    }
  }
  const adapter = adapterRegistry?.get?.('source-control', provider);
  if (!adapter || typeof adapter.inspectMergeCandidate !== 'function') {
    throw new FoundationError('source-control-provider-unavailable', 'Source Control Provider 未注册或不支持候选检查', {
      provider,
    });
  }
  try {
    const snapshot = await adapter.inspectMergeCandidate({
      projectRoot,
      baseRevision,
      sourceRevision,
      includePaths,
      excludePaths,
    });
    return {
      ok: true,
      command: 'source-control-inspect',
      status: 'resolved',
      target: projectRoot,
      snapshot,
    };
  } catch (error) {
    throw new FoundationError(error.code || 'source-control-inspect-failed', error.message, error.details);
  }
}

const CHANGE_GATE_PHASES = new Set(['work', 'delivery']);
const CHANGE_GATE_EXEMPTIONS = new Set([
  'assets-only',
  'docs-only',
  'generated-only',
  'scripts-only',
  'styles-only',
  'tests-only',
]);

function changeGatePathMatchesExemption(exemption, candidatePath, { projectRoot, baseRevision, sourceRevision } = {}) {
  const normalized = candidatePath.replace(/\\/gu, '/');
  if (exemption === 'assets-only') {
    return /\.(?:avif|gif|jpe?g|png|svg|webp|woff2?|ttf|otf)$/iu.test(normalized);
  }
  if (exemption === 'docs-only') {
    return /\.(?:adoc|md|mdx|rst|txt)$/iu.test(normalized) && !isControlMarkdownPath(normalized);
  }
  if (exemption === 'scripts-only') {
    return Boolean(projectRoot && baseRevision && sourceRevision) &&
      isSafePackageScriptsOnlyChange(projectRoot, baseRevision, sourceRevision, normalized);
  }
  if (exemption === 'styles-only') return /\.(?:css|less|sass|scss|styl)$/iu.test(normalized);
  if (exemption === 'tests-only') {
    return (
      /(^|\/)(?:__tests__|test|tests)(\/|$)/u.test(normalized) ||
      /\.(?:test|spec)\.[^/]+$/u.test(normalized) ||
      /(^|\/)(?:test_[^/]+|[^/]+_test)\.(?:go|py|rs)$/u.test(normalized) ||
      /\.snap$/u.test(normalized)
    );
  }
  if (exemption === 'generated-only') {
    return (
      /(^|\/)(?:generated|__generated__)(\/|$)/u.test(normalized) ||
      /\.generated\.[^/]+$/u.test(normalized)
    );
  }
  return false;
}

function changeGateChangedPaths(snapshot) {
  return [
    ...new Set(
      (snapshot.evidence?.changes || []).flatMap((change) =>
        (change.paths || []).map((entry) => entry.path),
      ),
    ),
  ].sort();
}

async function loadChangeGateSpec(projectRoot, specId) {
  if (typeof specId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,127}$/u.test(specId)) {
    throw new FoundationError('invalid-change-gate-spec', 'specId 必须是稳定的小写连字符标识');
  }
  const { directories } = await governanceConfiguration(projectRoot);
  const specsRoot = safeProjectPath(projectRoot, directories.specs, 'Specs 目录');
  const specDirectory = safeProjectPath(projectRoot, path.posix.join(directories.specs, specId), 'Spec 目录');
  relativeInside(specsRoot, specDirectory);
  await assertNoSymlinkSegments(projectRoot, specDirectory);
  const specStat = await statOrNull(specDirectory);
  if (!specStat?.isDirectory() || specStat.isSymbolicLink()) {
    throw new FoundationError('change-gate-spec-missing', '关联的 Spec 目录不存在', { specId });
  }
  const metaPath = await findIndexFile(specDirectory, 'meta');
  if (!metaPath) throw new FoundationError('change-gate-spec-meta-missing', '关联的 Spec 缺少 Meta', { specId });
  await assertNoSymlinkSegments(projectRoot, metaPath);
  const meta = await readStructuredDocument(metaPath, 'Specflow Meta');
  if (
    !meta ||
    typeof meta !== 'object' ||
    Array.isArray(meta) ||
    meta.id !== specId ||
    !['draft', 'planned', 'in-progress', 'archived', 'superseded', 'cancelled'].includes(meta.status) ||
    !stringArray(meta.scope) ||
    !meta.artifacts ||
    typeof meta.artifacts !== 'object' ||
    Array.isArray(meta.artifacts)
  ) {
    throw new FoundationError('invalid-change-gate-spec-meta', '关联的 Spec Meta 结构无效', { specId });
  }
  for (const scopedPath of meta.scope) safeProjectPath(projectRoot, scopedPath, 'Spec scope');
  return {
    specId,
    specDirectory,
    specDirectoryRelative: path.relative(projectRoot, specDirectory).split(path.sep).join('/'),
    meta,
  };
}

function normalizeChangeGateSpecIds(specId, specIds) {
  const values = [
    ...(typeof specId === 'string' && specId ? [specId] : []),
    ...(Array.isArray(specIds) ? specIds : typeof specIds === 'string' && specIds ? [specIds] : []),
  ];
  return [...new Set(values)].sort();
}

function changeGateResult(projectRoot, phase, errors, evidence) {
  return {
    ok: errors.length === 0,
    command: 'change-gate-check',
    status: errors.length ? 'blocked' : 'pass',
    target: projectRoot,
    phase,
    errors,
    evidence,
  };
}

function changeGateDigest(evidence) {
  const payload = {
    schemaVersion: evidence.schemaVersion,
    phase: evidence.phase,
    association: evidence.association,
    provider: evidence.provider,
    baseRevision: evidence.baseRevision,
    sourceRevision: evidence.sourceRevision,
    snapshotDigest: evidence.snapshotDigest,
    receiptScopeDigest: evidence.receiptScopeDigest,
    receiptScope: evidence.receiptScope,
    deliveryReceipts: evidence.delivery.map(({ specId, receiptDigest }) => ({ specId, receiptDigest })),
    changedPaths: evidence.changedPaths,
  };
  if (evidence.externalDelivery) {
    payload.externalDelivery = {
      provider: evidence.externalDelivery.provider,
      repository: evidence.externalDelivery.repository,
      revision: evidence.externalDelivery.revision,
      checks: evidence.externalDelivery.checks.map(({ id, name, app, status, conclusion, workflowPath, workflowRunId }) => ({
        id,
        name,
        app,
        status,
        conclusion,
        workflowPath,
        workflowRunId,
      })),
    };
  }
  return `sha256:${createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;
}

async function validateDeliveryGate(projectRoot, spec, snapshot, evidenceSnapshot, errors) {
  if (spec.meta.status !== 'archived') {
    errors.push({ code: 'change-gate-spec-not-archived', specId: spec.specId, status: spec.meta.status });
    return null;
  }
  const receiptRelative = spec.meta.artifacts.archive_receipt;
  if (typeof receiptRelative !== 'string' || !receiptRelative || path.isAbsolute(receiptRelative)) {
    errors.push({ code: 'change-gate-receipt-missing', specId: spec.specId });
    return null;
  }
  const receiptPath = path.resolve(spec.specDirectory, receiptRelative);
  try {
    relativeInside(spec.specDirectory, receiptPath);
    await assertNoSymlinkSegments(projectRoot, receiptPath);
    const lifecycleDir =
      typeof spec.meta.artifacts.lifecycle_dir === 'string' && spec.meta.artifacts.lifecycle_dir
        ? spec.meta.artifacts.lifecycle_dir
        : './lifecycle';
    const chain = await verifyLifecycleChain(spec.specDirectory, { receiptPath: receiptRelative, lifecycleDir });
    if (
      chain.specId !== spec.specId ||
      chain.currentState !== spec.meta.status ||
      canonicalJson(chain.currentRelations) !== canonicalJson(spec.meta.relations) ||
      spec.meta.authorization?.terminal_transition_confirmed !== true
    ) {
      errors.push({ code: 'change-gate-lifecycle-mismatch', specId: spec.specId });
    }
    const receipt = await readStructuredDocument(receiptPath, 'Archive Receipt');
    const receiptSnapshot = receipt?.snapshot;
    const expectedExcludes = [...(evidenceSnapshot.change.excludes || [])].sort();
    const actualExcludes = [...(receiptSnapshot?.change?.excludes || [])].sort();
    if (
      receiptSnapshot?.base_revision !== evidenceSnapshot.baseRevision ||
      receiptSnapshot?.change?.scope !== evidenceSnapshot.scope ||
      receiptSnapshot?.change?.algorithm !== evidenceSnapshot.change.algorithm ||
      receiptSnapshot?.change?.digest !== evidenceSnapshot.change.digest ||
      JSON.stringify(actualExcludes) !== JSON.stringify(expectedExcludes)
    ) {
      errors.push({ code: 'change-gate-receipt-snapshot-mismatch', specId: spec.specId });
    }
    return {
      receiptPath: path.relative(projectRoot, receiptPath).split(path.sep).join('/'),
      receiptDigest: chain.lastDigest,
      lifecycleEvents: chain.events,
      currentState: chain.currentState,
      fullCandidateDigest: snapshot.change.digest,
      receiptScopeDigest: evidenceSnapshot.change.digest,
    };
  } catch (error) {
    errors.push({ code: error.code || 'change-gate-receipt-invalid', specId: spec.specId, message: error.message });
    return null;
  }
}

export async function checkChangeGate(
  target,
  {
    baseRevision,
    sourceRevision = 'HEAD',
    specId,
    specIds = [],
    exemption,
    phase = 'work',
    includePaths = [],
    excludePaths = [],
    provider = 'local-git',
    deliveryProvider,
    repository,
    deliveryRemote,
    requiredChecks = [],
    adapterRegistry = defaultAdapterRegistry,
  } = {},
) {
  const projectRoot = path.resolve(target);
  if (!CHANGE_GATE_PHASES.has(phase)) {
    throw new FoundationError('invalid-change-gate-phase', 'phase 必须是 work 或 delivery');
  }
  const associatedSpecIds = normalizeChangeGateSpecIds(specId, specIds);
  const hasSpec = associatedSpecIds.length > 0;
  const hasExemption = typeof exemption === 'string' && exemption.length > 0;
  const modeErrors = [];
  if (hasSpec === hasExemption) {
    modeErrors.push({ code: 'change-gate-association-required', message: '必须且只能提供一个或多个 specIds，或一个 exemption' });
  }
  if (hasExemption && !CHANGE_GATE_EXEMPTIONS.has(exemption)) {
    modeErrors.push({ code: 'invalid-change-gate-exemption', exemption });
  }
  const hasDeliveryConfiguration =
    deliveryProvider !== undefined ||
    repository !== undefined ||
    deliveryRemote !== undefined ||
    (Array.isArray(requiredChecks) && requiredChecks.length > 0);
  if (!Array.isArray(requiredChecks) || requiredChecks.some((value) => typeof value !== 'string')) {
    modeErrors.push({ code: 'invalid-change-gate-delivery-checks' });
  }
  if (hasDeliveryConfiguration && phase !== 'delivery') {
    modeErrors.push({ code: 'change-gate-delivery-provider-phase', message: '外部交付 Provider 只允许用于 delivery 阶段' });
  }
  const usesAutomaticDeliveryProvider =
    hasDeliveryConfiguration && (deliveryProvider === undefined || deliveryProvider === 'auto') && repository === undefined;
  const usesExplicitDeliveryProvider =
    typeof deliveryProvider === 'string' && deliveryProvider && deliveryProvider !== 'auto' && typeof repository === 'string' && repository;
  if (hasDeliveryConfiguration && (!requiredChecks.length || (!usesAutomaticDeliveryProvider && !usesExplicitDeliveryProvider))) {
    modeErrors.push({
      code: 'change-gate-delivery-provider-config-invalid',
      message: '外部交付门禁必须提供 requiredChecks，并选择自动识别或同时显式提供 Provider 与 Repository',
    });
  }
  if (deliveryRemote !== undefined && !usesAutomaticDeliveryProvider) {
    modeErrors.push({
      code: 'change-gate-delivery-remote-mode',
      message: 'deliveryRemote 只用于自动识别外部交付 Provider',
    });
  }
  if (modeErrors.length) return changeGateResult(projectRoot, phase, modeErrors, null);

  let fullSnapshot;
  let evidenceSnapshot;
  try {
    fullSnapshot = (
      await inspectSourceControlSnapshot(projectRoot, {
        baseRevision,
        sourceRevision,
        provider,
        adapterRegistry,
      })
    ).snapshot;
    evidenceSnapshot =
      includePaths.length || excludePaths.length
        ? (
            await inspectSourceControlSnapshot(projectRoot, {
              baseRevision,
              sourceRevision,
              includePaths,
              excludePaths,
              provider,
              adapterRegistry,
            })
          ).snapshot
        : fullSnapshot;
  } catch (error) {
    return changeGateResult(
      projectRoot,
      phase,
      [{ code: error.code || 'change-gate-source-control-failed', message: error.message }],
      null,
    );
  }

  const changedPaths = changeGateChangedPaths(fullSnapshot);
  const errors = [];
  if (!changedPaths.length) errors.push({ code: 'change-gate-empty-candidate' });
  let association;
  const delivery = [];
  let externalDelivery;
  let selectedDeliveryProvider = deliveryProvider;
  let selectedRepository = repository;
  if (hasExemption) {
    const mismatchedPaths = changedPaths.filter(
      (candidate) =>
        !changeGatePathMatchesExemption(exemption, candidate, {
          projectRoot,
          baseRevision: fullSnapshot.baseRevision,
          sourceRevision: fullSnapshot.sourceRevision,
        }),
    );
    if (mismatchedPaths.length) {
      errors.push({ code: 'change-gate-exemption-scope-mismatch', exemption, paths: mismatchedPaths });
    }
    association = { mode: 'exemption', exemption };
  } else {
    const specs = [];
    for (const associatedSpecId of associatedSpecIds) {
      try {
        specs.push(await loadChangeGateSpec(projectRoot, associatedSpecId));
      } catch (error) {
        errors.push({
          code: error.code || 'change-gate-spec-invalid',
          specId: associatedSpecId,
          message: error.message,
        });
      }
    }
    const evidencePrefixes = specs.map(({ specDirectoryRelative: directory }) => ({
      directory,
      prefix: `${directory}/`,
    }));
    const implementationPaths = changedPaths.filter(
      (candidate) =>
        !evidencePrefixes.some(({ directory, prefix }) => candidate === directory || candidate.startsWith(prefix)),
    );
    const uncoveredPaths = implementationPaths.filter(
      (candidate) => !specs.some((spec) => spec.meta.scope.some((scope) => pathsOverlap(scope, candidate))),
    );
    if (uncoveredPaths.length) {
      errors.push({ code: 'change-gate-spec-scope-mismatch', specIds: associatedSpecIds, paths: uncoveredPaths });
    }
    for (const spec of specs) {
      if (phase === 'work' && !['planned', 'in-progress'].includes(spec.meta.status)) {
        errors.push({ code: 'change-gate-spec-not-active', specId: spec.specId, status: spec.meta.status });
      }
      if (phase === 'delivery') {
        const result = await validateDeliveryGate(projectRoot, spec, fullSnapshot, evidenceSnapshot, errors);
        if (result) delivery.push({ specId: spec.specId, ...result });
      }
    }
    association = {
      mode: 'spec',
      specIds: associatedSpecIds,
      specs: specs.map((spec) => ({ specId: spec.specId, status: spec.meta.status })),
      implementationPaths,
      evidencePaths: changedPaths.filter((candidate) => !implementationPaths.includes(candidate)),
    };
  }
  if (hasDeliveryConfiguration && errors.length === 0) {
    if (usesAutomaticDeliveryProvider) {
      try {
        const resolved = resolveDeliveryEvidenceProvider({
          projectRoot,
          adapterRegistry,
          remoteName: deliveryRemote,
        });
        selectedDeliveryProvider = resolved.provider;
        selectedRepository = resolved.repository;
      } catch (error) {
        errors.push({
          code: error.code || 'delivery-evidence-provider-resolution-failed',
          message: '无法从 Git Remote 选择外部交付 Provider',
        });
      }
    }
    const adapter = adapterRegistry?.get?.('delivery-evidence', selectedDeliveryProvider);
    if (!adapter || typeof adapter.inspectDeliveryEvidence !== 'function') {
      if (errors.length === 0) {
        errors.push({ code: 'delivery-evidence-provider-unavailable', provider: selectedDeliveryProvider });
      }
    } else if (errors.length === 0) {
      try {
        const candidate = await adapter.inspectDeliveryEvidence({
          repository: selectedRepository,
          revision: fullSnapshot.sourceRevision,
          requiredChecks,
        });
        if (
          !candidate ||
          candidate.capability !== 'delivery-evidence' ||
          candidate.provider !== selectedDeliveryProvider ||
          candidate.repository !== selectedRepository ||
          candidate.revision !== fullSnapshot.sourceRevision ||
          !Array.isArray(candidate.checks)
        ) {
          errors.push({ code: 'delivery-evidence-binding-mismatch', provider: selectedDeliveryProvider });
        } else {
          externalDelivery = {
            ...candidate,
            providerSelection: usesAutomaticDeliveryProvider ? 'remote' : 'explicit',
          };
        }
      } catch (error) {
        errors.push({
          code: error.code || 'delivery-evidence-inspect-failed',
          message: '外部交付证据复核失败',
        });
      }
    }
  }
  const evidence = {
    schemaVersion: 2,
    phase,
    provider: fullSnapshot.provider,
    baseRevision: fullSnapshot.baseRevision,
    sourceRevision: fullSnapshot.sourceRevision,
    snapshotDigest: fullSnapshot.change.digest,
    receiptScopeDigest: evidenceSnapshot.change.digest,
    receiptScope: {
      includes: evidenceSnapshot.change.includes,
      excludes: evidenceSnapshot.change.excludes,
    },
    changedPaths,
    association,
    delivery,
    ...(externalDelivery ? { externalDelivery } : {}),
  };
  evidence.gateDigest = changeGateDigest(evidence);
  return changeGateResult(projectRoot, phase, errors, evidence);
}
