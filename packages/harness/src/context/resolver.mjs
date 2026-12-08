import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { FoundationError } from '../shared/errors.mjs';
import { assertNoSymlinkSegments, relativeInside, statOrNull } from '../shared/filesystem.mjs';
import { readStructuredDocument } from '../shared/structured-document.mjs';
import {
  findIndexFile,
  pathsOverlap,
  posixProjectPath,
  safeProjectPath,
  stringArray,
} from '../shared/constants.mjs';
import {
  ancestorRulePaths,
  checkKnowledgeGovernance,
  loadGovernanceIndexes,
} from '../knowledge/governance.mjs';
import { discoverFrontmatterKnowledge, matchGlobPattern } from '../knowledge/frontmatter.mjs';
import { governanceConfiguration } from '../shared/project-manifest.mjs';
import { buildSpecContextIndex } from './markdown-index.mjs';

export async function resolveProjectContext(target, { taskType, paths = [] } = {}) {
  const projectRoot = path.resolve(target);
  if (taskType !== undefined && (typeof taskType !== 'string' || !taskType.trim())) {
    throw new FoundationError('invalid-context-selector', 'taskType 必须是非空字符串');
  }
  if (!Array.isArray(paths) || paths.some((candidate) => typeof candidate !== 'string' || !candidate.trim())) {
    throw new FoundationError('invalid-context-selector', 'paths 必须是非空相对路径数组');
  }
  const knowledgeCheck = await checkKnowledgeGovernance(projectRoot);
  if (!knowledgeCheck.ok) {
    return { ...knowledgeCheck, command: 'context-resolve', status: 'blocked', activeSpecs: [], knowledge: [], loadPlan: [] };
  }
  let loaded = null;
  let frontmatterMode = false;
  try {
    loaded = await loadGovernanceIndexes(projectRoot);
  } catch (error) {
    if (error.code === 'missing-knowledge-index' && knowledgeCheck.mode === 'frontmatter-globs') {
      const config = await governanceConfiguration(projectRoot);
      loaded = {
        directories: config.directories,
        context: config.context,
        knowledgeRoot: safeProjectPath(projectRoot, config.directories.knowledge, 'Knowledge 目录'),
        registry: { version: 1, entries: [] },
        codeEntryMap: { version: 1, entries: [] },
      };
      frontmatterMode = true;
    } else {
      throw error;
    }
  }
  const frontmatterKnowledge = await discoverFrontmatterKnowledge(projectRoot, loaded.directories.knowledge);
  const requestedPaths = paths.map((candidate) => {
    safeProjectPath(projectRoot, candidate, 'Context 路径');
    return candidate;
  });
  const taskTypeRoutes = taskType
    ? loaded.codeEntryMap.entries.filter((entry) => entry.task_type === taskType)
    : [];
  const pathRoutes = requestedPaths.length
    ? loaded.codeEntryMap.entries.filter((entry) =>
        entry.start_paths.some((start) => requestedPaths.some((candidate) => pathsOverlap(start, candidate))))
    : [];
  const mappings = [...(requestedPaths.length ? pathRoutes : taskTypeRoutes)]
    .sort((left, right) => left.task_type.localeCompare(right.task_type));
  const warnings = [];
  const matchedFrontmatter = frontmatterKnowledge.entries.filter((entry) =>
    !requestedPaths.length
      ? !taskType
      : requestedPaths.some((candidate) => entry.globs.some((pattern) => matchGlobPattern(pattern, candidate))),
  );
  if (taskType && taskTypeRoutes.length === 0 && !frontmatterMode) {
    warnings.push({ code: 'unknown-task-type', taskType });
  }
  if (requestedPaths.length && pathRoutes.length === 0 && matchedFrontmatter.length === 0) {
    warnings.push({ code: 'path-route-not-found', paths: requestedPaths });
  }
  if (
    taskTypeRoutes.length &&
    requestedPaths.length &&
    !taskTypeRoutes.some((taskRoute) => pathRoutes.includes(taskRoute))
  ) {
    warnings.push({
      code: 'context-selector-conflict',
      taskType,
      taskTypeRoutes: taskTypeRoutes.map((entry) => entry.task_type).sort((left, right) => left.localeCompare(right)),
      pathRoutes: pathRoutes.map((entry) => entry.task_type).sort((left, right) => left.localeCompare(right)),
    });
  }
  const matchedRoutes = mappings.map((entry) => {
    const matchingPaths = requestedPaths.filter((candidate) =>
      entry.start_paths.some((start) => pathsOverlap(start, candidate)));
    const matchReasons = [];
    if (taskType === entry.task_type) matchReasons.push({ selector: 'task-type', value: taskType });
    if (matchingPaths.length) matchReasons.push({ selector: 'path', values: matchingPaths });
    return { taskType: entry.task_type, matchReasons };
  });
  const selectedIds = new Set(mappings.flatMap((entry) => entry.knowledge));
  if (!taskType && !requestedPaths.length) {
    for (const entry of loaded.registry.entries) if (entry.status !== 'retired') selectedIds.add(entry.id);
  } else {
    for (const entry of loaded.registry.entries) {
      if (requestedPaths.some((candidate) => entry.scope.some((scope) => pathsOverlap(scope, candidate)))) selectedIds.add(entry.id);
    }
  }
  const knowledge = loaded.registry.entries
    .filter((entry) => selectedIds.has(entry.id) && entry.status !== 'retired')
    .map((entry) => ({ id: entry.id, status: entry.status, path: path.posix.join(loaded.directories.knowledge, entry.path.replace(/^\.\//u, '')) }));
  const existingKnowledgePaths = new Set(knowledge.map((entry) => entry.path));
  for (const item of matchedFrontmatter) {
    if (!existingKnowledgePaths.has(item.path)) {
      existingKnowledgePaths.add(item.path);
      knowledge.push({ id: item.id, status: 'current', path: item.path, source: 'frontmatter-globs' });
    }
  }

  const selectedRulePaths = [
    ...new Set([
      ...(await ancestorRulePaths(projectRoot, requestedPaths)),
      ...mappings.flatMap((entry) => entry.module_rules.map(posixProjectPath)),
    ]),
  ].sort((left, right) => left.localeCompare(right));
  const ruleFiles = [];
  for (const rulePath of selectedRulePaths) {
    const absolute = safeProjectPath(projectRoot, rulePath, 'Context 规则');
    await assertNoSymlinkSegments(projectRoot, absolute);
    const buffer = await readFile(absolute);
    if (buffer.length > loaded.context.maxRuleFileBytes) {
      throw new FoundationError('rule-file-budget-exceeded', '规则文件超过 Manifest 声明的单文件预算', {
        path: rulePath,
        bytes: buffer.length,
        limit: loaded.context.maxRuleFileBytes,
      });
    }
    ruleFiles.push({ path: rulePath, bytes: buffer.length });
  }

  const specsRoot = safeProjectPath(projectRoot, loaded.directories.specs, 'Specs 目录');
  const activeSpecs = [];
  const specsStat = await statOrNull(specsRoot);
  if (specsStat?.isDirectory() && !specsStat.isSymbolicLink()) {
    const directories = (await readdir(specsRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory() && !entry.isSymbolicLink());
    for (const directory of directories.sort((left, right) => left.name.localeCompare(right.name))) {
      const metaPath = await findIndexFile(path.join(specsRoot, directory.name), 'meta');
      if (!metaPath) continue;
      const meta = await readStructuredDocument(metaPath, 'Specflow Meta');
      if (!['draft', 'planned', 'in-progress'].includes(meta.status)) continue;
      if (meta.id !== directory.name || !stringArray(meta.scope) || !meta.artifacts || typeof meta.artifacts !== 'object') {
        throw new FoundationError('invalid-spec-meta', 'Active Spec Meta 结构无效', { directory: directory.name });
      }
      if (requestedPaths.length && !requestedPaths.some((candidate) => meta.scope.some((scope) => pathsOverlap(scope, candidate)))) continue;
      for (const scopedPath of meta.scope) safeProjectPath(projectRoot, scopedPath, 'Spec scope');
      const artifacts = [];
      for (const role of ['spec', 'plan', 'tasks']) {
        const value = meta.artifacts[role];
        if (role !== 'spec' && value === null) continue;
        if (typeof value !== 'string' || path.isAbsolute(value)) {
          throw new FoundationError('invalid-spec-meta', 'Active Spec 缺少安全的必需或已声明产物路径', { directory: directory.name, role });
        }
        const specDirectory = path.join(specsRoot, directory.name);
        const artifactPath = path.resolve(specDirectory, value);
        relativeInside(specDirectory, artifactPath);
        await assertNoSymlinkSegments(projectRoot, artifactPath);
        if (!(await statOrNull(artifactPath))?.isFile()) {
          throw new FoundationError('spec-artifact-missing', 'Active Spec 必需或已声明产物不存在', { directory: directory.name, role });
        }
        const relativePath = path.relative(projectRoot, artifactPath).split(path.sep).join('/');
        artifacts.push({ role, path: relativePath, buffer: await readFile(artifactPath) });
      }
      activeSpecs.push({
        id: meta.id,
        status: meta.status,
        directory: path.posix.join(loaded.directories.specs, directory.name),
        scope: meta.scope,
        summary: meta.active_context?.summary || null,
        nextTaskId: meta.active_context?.next_task_id || null,
        artifacts: artifacts.map((artifact) => artifact.path),
        markdownBytes: artifacts.reduce((total, artifact) => total + artifact.buffer.length, 0),
        artifactDocuments: artifacts,
      });
    }
  }
  let allocatedFullTextBytes = 0;
  const allocationOrder = [...activeSpecs].sort(
    (left, right) => left.markdownBytes - right.markdownBytes || left.id.localeCompare(right.id),
  );
  for (const spec of allocationOrder) {
    if (spec.markdownBytes > loaded.context.perSpecFullTextBytes) {
      spec.loadMode = 'sectioned';
      spec.loadReason = 'per-spec-budget-exceeded';
      continue;
    }
    if (allocatedFullTextBytes + spec.markdownBytes > loaded.context.totalFullTextBytes) {
      spec.loadMode = 'sectioned';
      spec.loadReason = 'total-budget-exceeded';
      continue;
    }
    spec.loadMode = 'full';
    spec.loadReason = 'within-budget';
    allocatedFullTextBytes += spec.markdownBytes;
  }
  for (const spec of activeSpecs) {
    spec.contextIndex =
      spec.loadMode === 'sectioned'
        ? buildSpecContextIndex(spec.artifactDocuments, loaded.context.maxIndexEntriesPerArtifact)
        : null;
    delete spec.artifactDocuments;
  }
  const loadPlan = [
    ...new Set([
      ...selectedRulePaths,
      ...activeSpecs.filter((entry) => entry.loadMode === 'full').flatMap((entry) => entry.artifacts),
      ...knowledge.map((entry) => entry.path),
    ]),
  ];
  const totalMarkdownBytes = activeSpecs.reduce((total, spec) => total + spec.markdownBytes, 0);
  return {
    ok: true,
    command: 'context-resolve',
    status: knowledge.some((entry) => entry.status === 'review-required') ? 'review-required' : 'resolved',
    target: projectRoot,
    selectors: { taskType: taskType || null, paths: requestedPaths },
    matchedRoutes,
    startPaths: [
      ...new Set(mappings.flatMap((entry) => entry.start_paths.map((candidate) => posixProjectPath(candidate) || '.'))),
    ].sort((left, right) => left.localeCompare(right)),
    warnings,
    contextBudget: {
      ...loaded.context,
      activeSpecCount: activeSpecs.length,
      fullTextSpecCount: activeSpecs.filter((entry) => entry.loadMode === 'full').length,
      sectionedSpecCount: activeSpecs.filter((entry) => entry.loadMode === 'sectioned').length,
      totalMarkdownBytes,
      allocatedFullTextBytes,
      remainingFullTextBytes: loaded.context.totalFullTextBytes - allocatedFullTextBytes,
    },
    activeSpecs,
    ruleFiles,
    knowledge,
    loadPlan,
    excludeByDefault: [
      ...new Set(mappings.flatMap((entry) => entry.exclude_by_default.map((candidate) => posixProjectPath(candidate) || '.'))),
    ].sort((left, right) => left.localeCompare(right)),
  };
}
