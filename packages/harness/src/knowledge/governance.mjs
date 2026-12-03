import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { FoundationError } from '../shared/errors.mjs';
import { assertNoSymlinkSegments, relativeInside, statOrNull } from '../shared/filesystem.mjs';
import { readStructuredDocument, serializeStructuredDocument } from '../shared/structured-document.mjs';
import {
  duplicateStrings,
  findIndexFile,
  normalizedIndexVersion,
  pathsOverlap,
  posixProjectPath,
  safeProjectPath,
  stringArray,
  validKnowledgeProjectionMarker,
} from '../shared/constants.mjs';
import { governanceConfiguration } from '../shared/project-manifest.mjs';
import { discoverFrontmatterKnowledge } from './frontmatter.mjs';

function markdownRuleLines(markdown) {
  const rules = [];
  for (const [index, line] of markdown.split(/\r?\n/u).entries()) {
    const match = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+?)\s*$/u);
    if (!match) continue;
    const normalized = match[1].replace(/\s+/gu, ' ').trim().toLocaleLowerCase('zh-CN');
    if (normalized.length < 8) continue;
    rules.push({ line: index + 1, normalized });
  }
  return rules;
}

function ruleDirectory(relative) {
  const directory = path.posix.dirname(relative);
  return directory === '.' ? '' : directory;
}

function isAncestorRule(parent, child) {
  const parentDirectory = ruleDirectory(parent);
  const childDirectory = ruleDirectory(child);
  return parentDirectory !== childDirectory && (!parentDirectory || childDirectory.startsWith(`${parentDirectory}/`));
}

export async function inspectRuleNavigation(projectRoot, loaded, mappings) {
  const errors = [];
  const warnings = [];
  const checks = [];
  const referenced = new Set(['AGENTS.md']);
  for (const mapping of mappings) {
    for (const rule of Array.isArray(mapping?.module_rules) ? mapping.module_rules : []) referenced.add(posixProjectPath(rule));
  }
  const documents = [];
  for (const relative of [...referenced].sort((left, right) => left.localeCompare(right))) {
    try {
      const absolute = safeProjectPath(projectRoot, relative, '规则文件');
      await assertNoSymlinkSegments(projectRoot, absolute);
      const entry = await statOrNull(absolute);
      if (!entry?.isFile() || entry.isSymbolicLink()) {
        errors.push({ code: 'rule-file-missing', path: relative });
        continue;
      }
      const buffer = await readFile(absolute);
      const warningThreshold = Math.floor(loaded.context.maxRuleFileBytes * 0.85);
      if (buffer.length > loaded.context.maxRuleFileBytes) {
        errors.push({
          code: 'rule-file-budget-exceeded',
          path: relative,
          bytes: buffer.length,
          limit: loaded.context.maxRuleFileBytes,
        });
      } else if (buffer.length >= warningThreshold) {
        warnings.push({
          code: 'rule-file-approaching-budget',
          path: relative,
          bytes: buffer.length,
          limit: loaded.context.maxRuleFileBytes,
          thresholdBytes: warningThreshold,
        });
      }
      documents.push({ path: relative, bytes: buffer.length, rules: markdownRuleLines(buffer.toString('utf8')) });
    } catch (error) {
      errors.push({ code: error.code || 'invalid-rule-file', path: relative, message: error.message });
    }
  }
  let duplicateCount = 0;
  for (const parent of documents) {
    const parentRules = new Map(parent.rules.map((rule) => [rule.normalized, rule.line]));
    for (const child of documents) {
      if (!isAncestorRule(parent.path, child.path)) continue;
      for (const rule of child.rules) {
        const parentLine = parentRules.get(rule.normalized);
        if (!parentLine) continue;
        duplicateCount += 1;
        warnings.push({
          code: 'duplicate-inherited-rule',
          parent: parent.path,
          parentLine,
          child: child.path,
          childLine: rule.line,
          fingerprint: `sha256:${createHash('sha256').update(rule.normalized).digest('hex')}`,
        });
      }
    }
  }
  checks.push({
    code: 'rule-navigation',
    ruleFiles: documents.length,
    duplicateInheritedRules: duplicateCount,
    status: errors.length ? 'fail' : warnings.length ? 'warn' : 'pass',
  });
  return { errors, warnings, checks, documents };
}

export async function ancestorRulePaths(projectRoot, requestedPaths) {
  const paths = new Set(['AGENTS.md']);
  for (const requested of requestedPaths) {
    const absolute = safeProjectPath(projectRoot, requested, 'Context 路径');
    const entry = await statOrNull(absolute);
    const relative = posixProjectPath(path.relative(projectRoot, entry?.isFile() ? path.dirname(absolute) : absolute));
    const segments = relative ? relative.split('/') : [];
    for (let index = 0; index <= segments.length; index += 1) {
      const candidate = [...segments.slice(0, index), 'AGENTS.md'].join('/');
      const candidatePath = safeProjectPath(projectRoot, candidate, '祖先规则');
      await assertNoSymlinkSegments(projectRoot, candidatePath);
      if ((await statOrNull(candidatePath))?.isFile()) paths.add(candidate);
    }
  }
  return [...paths].sort((left, right) => left.localeCompare(right));
}

export async function loadGovernanceIndexes(projectRoot) {
  const { directories, context } = await governanceConfiguration(projectRoot);
  const knowledgeRoot = safeProjectPath(projectRoot, directories.knowledge, 'Knowledge 目录');
  const [registryPath, mapPath] = await Promise.all([
    findIndexFile(knowledgeRoot, 'registry'),
    findIndexFile(knowledgeRoot, 'code-entry-map'),
  ]);
  if (!registryPath || !mapPath) {
    throw new FoundationError('missing-knowledge-index', 'Knowledge Registry 或 Code Entry Map 不存在');
  }
  await Promise.all([
    assertNoSymlinkSegments(projectRoot, registryPath),
    assertNoSymlinkSegments(projectRoot, mapPath),
  ]);
  const [registry, codeEntryMap] = await Promise.all([
    readStructuredDocument(registryPath, 'Knowledge Registry'),
    readStructuredDocument(mapPath, 'Code Entry Map'),
  ]);
  return { directories, context, knowledgeRoot, registryPath, mapPath, registry, codeEntryMap };
}

export async function checkKnowledgeGovernance(target) {
  const projectRoot = path.resolve(target);
  const errors = [];
  const warnings = [];
  const checks = [];
  let loaded;
  try {
    loaded = await loadGovernanceIndexes(projectRoot);
  } catch (error) {
    if (error.code === 'missing-knowledge-index') {
      try {
        const config = await governanceConfiguration(projectRoot);
        const frontmatter = await discoverFrontmatterKnowledge(projectRoot, config.directories.knowledge);
        if (frontmatter.hasFrontmatterFiles || frontmatter.errors.length > 0) {
          errors.push(...frontmatter.errors);
          for (const item of frontmatter.entries) {
            checks.push({ code: 'knowledge-frontmatter-entry', id: item.id, path: item.path, globs: item.globs.length, status: 'pass' });
          }
          const ruleNavigation = await inspectRuleNavigation(projectRoot, { context: config.context }, []);
          errors.push(...ruleNavigation.errors);
          warnings.push(...ruleNavigation.warnings);
          checks.push(...ruleNavigation.checks);
          return {
            ok: errors.length === 0,
            command: 'knowledge-check',
            mode: 'frontmatter-globs',
            status: errors.length ? 'fail' : warnings.length ? 'warn' : 'pass',
            target: projectRoot,
            errors,
            warnings,
            checks,
          };
        }
      } catch (frontmatterError) {
        return {
          ok: false,
          command: 'knowledge-check',
          status: 'fail',
          target: projectRoot,
          errors: [{ code: frontmatterError.code || 'invalid-knowledge-index', message: frontmatterError.message }],
          warnings,
          checks,
        };
      }
    }
    return {
      ok: false,
      command: 'knowledge-check',
      status: 'fail',
      target: projectRoot,
      errors: [{ code: error.code || 'invalid-knowledge-index', message: error.message }],
      warnings,
      checks,
    };
  }
  const frontmatter = await discoverFrontmatterKnowledge(projectRoot, loaded.directories.knowledge);
  errors.push(...frontmatter.errors);
  const { registry, codeEntryMap, knowledgeRoot } = loaded;
  if (normalizedIndexVersion(registry) !== 1 || !Array.isArray(registry.entries)) {
    errors.push({ code: 'invalid-knowledge-registry' });
  }
  if (normalizedIndexVersion(codeEntryMap) !== 1 || !Array.isArray(codeEntryMap.entries)) {
    errors.push({ code: 'invalid-code-entry-map' });
  }
  const entries = Array.isArray(registry.entries) ? registry.entries : [];
  const byId = new Map();
  for (const entry of entries) {
    const entryErrorCount = errors.length;
    const valid =
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      typeof entry.id === 'string' &&
      /^[a-z0-9][a-z0-9-]{0,63}$/u.test(entry.id) &&
      typeof entry.title === 'string' &&
      ['current', 'review-required', 'retired'].includes(entry.status) &&
      typeof entry.path === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/u.test(entry.last_reviewed_at) &&
      stringArray(entry.scope) &&
      stringArray(entry.topics) &&
      stringArray(entry.authoritative_sources) &&
      stringArray(entry.refresh_triggers) &&
      stringArray(entry.load_when) &&
      Array.isArray(entry.source_evidence) &&
      (entry.status_reason === undefined ||
        entry.status_reason === null ||
        (typeof entry.status_reason === 'string' && entry.status_reason.trim().length > 0)) &&
      (entry.superseded_by === undefined ||
        entry.superseded_by === null ||
        (typeof entry.superseded_by === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(entry.superseded_by))) &&
      (entry.last_projection === undefined || validKnowledgeProjectionMarker(entry.last_projection));
    if (!valid || byId.has(entry?.id)) {
      errors.push({ code: byId.has(entry?.id) ? 'duplicate-knowledge-id' : 'invalid-knowledge-entry', id: entry?.id });
      continue;
    }
    if (
      entry.status !== 'retired' &&
      ((entry.status_reason !== undefined && entry.status_reason !== null) ||
        (entry.superseded_by !== undefined && entry.superseded_by !== null))
    ) {
      errors.push({ code: 'active-knowledge-has-retirement-metadata', id: entry.id });
    }
    if (entry.last_projection) {
      const expectsCurrent = ['create', 'update', 'still-valid'].includes(entry.last_projection.action);
      if ((expectsCurrent && entry.status !== 'current') || (!expectsCurrent && entry.status !== 'retired')) {
        errors.push({ code: 'knowledge-projection-status-mismatch', id: entry.id });
      }
      if (entry.last_projection.reviewed_at !== entry.last_reviewed_at) {
        errors.push({ code: 'knowledge-projection-review-date-mismatch', id: entry.id });
      }
      if (entry.last_projection.action === 'supersede' && !entry.superseded_by) {
        errors.push({ code: 'knowledge-projection-target-missing', id: entry.id });
      }
      if (entry.last_projection.action === 'retire' && entry.superseded_by) {
        errors.push({ code: 'knowledge-retire-has-supersede-target', id: entry.id });
      }
    }
    byId.set(entry.id, entry);
    try {
      for (const scopedPath of entry.scope) safeProjectPath(projectRoot, scopedPath, 'Knowledge scope');
      const documentPath = path.resolve(knowledgeRoot, entry.path);
      relativeInside(knowledgeRoot, documentPath);
      await assertNoSymlinkSegments(projectRoot, documentPath);
      if (!(await statOrNull(documentPath))?.isFile()) errors.push({ code: 'knowledge-document-missing', id: entry.id });
      const evidenceByPath = new Map();
      for (const evidence of entry.source_evidence) {
        if (
          !evidence ||
          typeof evidence !== 'object' ||
          Array.isArray(evidence) ||
          typeof evidence.path !== 'string' ||
          typeof evidence.digest !== 'string' ||
          !/^sha256:[a-f0-9]{64}$/u.test(evidence.digest) ||
          evidenceByPath.has(evidence.path)
        ) {
          errors.push({ code: 'invalid-knowledge-source-evidence', id: entry.id });
          continue;
        }
        evidenceByPath.set(evidence.path, evidence.digest);
      }
      if (
        evidenceByPath.size !== entry.authoritative_sources.length ||
        entry.authoritative_sources.some((source) => !evidenceByPath.has(source))
      ) {
        errors.push({ code: 'knowledge-source-evidence-incomplete', id: entry.id });
      }
      for (const source of entry.authoritative_sources) {
        const sourcePath = safeProjectPath(projectRoot, source, 'Knowledge 权威来源');
        await assertNoSymlinkSegments(projectRoot, sourcePath);
        const sourceStat = await statOrNull(sourcePath);
        if (!sourceStat?.isFile()) {
          errors.push({ code: 'knowledge-source-missing', id: entry.id, source });
          continue;
        }
        const actual = `sha256:${createHash('sha256').update(await readFile(sourcePath)).digest('hex')}`;
        if (evidenceByPath.get(source) !== actual) {
          const issue = { code: 'knowledge-source-digest-mismatch', id: entry.id, source };
          if (entry.status === 'current') errors.push(issue);
          else warnings.push(issue);
        }
      }
      if (entry.status === 'review-required') warnings.push({ code: 'knowledge-review-required', id: entry.id });
      checks.push({ code: 'knowledge-entry', id: entry.id, status: errors.length === entryErrorCount ? 'pass' : 'fail' });
    } catch (error) {
      errors.push({ code: error.code || 'invalid-knowledge-entry', id: entry.id, message: error.message });
    }
  }
  for (const entry of entries) {
    if (!entry?.superseded_by) continue;
    const target = byId.get(entry.superseded_by);
    if (!target) errors.push({ code: 'knowledge-supersede-target-missing', id: entry.id, target: entry.superseded_by });
    else if (target.status !== 'current') {
      errors.push({ code: 'knowledge-supersede-target-not-current', id: entry.id, target: entry.superseded_by });
    }
    const visited = new Set([entry.id]);
    let cursor = target;
    while (cursor?.superseded_by) {
      if (visited.has(cursor.superseded_by)) {
        errors.push({ code: 'knowledge-supersession-cycle', id: entry.id });
        break;
      }
      visited.add(cursor.superseded_by);
      cursor = byId.get(cursor.superseded_by);
    }
  }
  const mappings = Array.isArray(codeEntryMap.entries) ? codeEntryMap.entries : [];
  const taskTypes = new Set();
  for (const mapping of mappings) {
    const mappingErrorCount = errors.length;
    if (
      !mapping ||
      typeof mapping.task_type !== 'string' ||
      !stringArray(mapping.start_paths) ||
      !stringArray(mapping.module_rules) ||
      !stringArray(mapping.knowledge) ||
      !Array.isArray(mapping.exclude_by_default) ||
      !mapping.exclude_by_default.every((item) => typeof item === 'string') ||
      taskTypes.has(mapping.task_type)
    ) {
      errors.push({ code: taskTypes.has(mapping?.task_type) ? 'duplicate-task-type' : 'invalid-code-entry', taskType: mapping?.task_type });
      continue;
    }
    taskTypes.add(mapping.task_type);
    for (const field of ['start_paths', 'module_rules', 'knowledge', 'exclude_by_default']) {
      for (const duplicate of duplicateStrings(mapping[field])) {
        errors.push({ code: 'duplicate-code-entry-value', taskType: mapping.task_type, field, value: duplicate });
      }
    }
    const excluded = new Set(mapping.exclude_by_default.map(posixProjectPath));
    for (const [field, candidates] of [
      ['start_paths', mapping.start_paths],
      ['module_rules', mapping.module_rules],
    ]) {
      for (const candidate of candidates) {
        if (excluded.has(posixProjectPath(candidate))) {
          errors.push({ code: 'code-entry-path-conflict', taskType: mapping.task_type, field, path: candidate });
        }
      }
    }
    for (const id of mapping.knowledge) {
      if (!byId.has(id)) errors.push({ code: 'unknown-knowledge-reference', taskType: mapping.task_type, id });
      else if (byId.get(id).status === 'retired') {
        errors.push({ code: 'retired-knowledge-reference', taskType: mapping.task_type, id });
      }
    }
    for (const candidate of [...mapping.start_paths, ...mapping.module_rules, ...mapping.exclude_by_default]) {
      try {
        safeProjectPath(projectRoot, candidate, 'Code Entry Map 路径');
      } catch (error) {
        errors.push({ code: error.code || 'unsafe-governance-path', taskType: mapping.task_type });
      }
    }
    for (const startPath of mapping.start_paths) {
      try {
        const absolute = safeProjectPath(projectRoot, startPath, '起始路径');
        await assertNoSymlinkSegments(projectRoot, absolute);
        if (!(await statOrNull(absolute))) errors.push({ code: 'start-path-missing', taskType: mapping.task_type, path: startPath });
      } catch (error) {
        if (error.code === 'unsafe-symlink') {
          errors.push({ code: error.code, taskType: mapping.task_type, path: startPath });
        }
      }
    }
    for (const moduleRule of mapping.module_rules) {
      try {
        const rulePath = safeProjectPath(projectRoot, moduleRule, '模块规则');
        await assertNoSymlinkSegments(projectRoot, rulePath);
        if (!(await statOrNull(rulePath))?.isFile()) errors.push({ code: 'module-rule-missing', taskType: mapping.task_type, path: moduleRule });
      } catch (error) {
        if (error.code === 'unsafe-symlink') {
          errors.push({ code: error.code, taskType: mapping.task_type, path: moduleRule });
        }
      }
    }
    for (const excludedPath of mapping.exclude_by_default) {
      try {
        const absolute = safeProjectPath(projectRoot, excludedPath, '默认排除路径');
        await assertNoSymlinkSegments(projectRoot, absolute);
        if (!(await statOrNull(absolute))) warnings.push({ code: 'excluded-path-missing', taskType: mapping.task_type, path: excludedPath });
      } catch (error) {
        if (error.code === 'unsafe-symlink') {
          errors.push({ code: error.code, taskType: mapping.task_type, path: excludedPath });
        }
      }
    }
    checks.push({ code: 'code-entry', taskType: mapping.task_type, status: errors.length === mappingErrorCount ? 'pass' : 'fail' });
  }
  const ruleNavigation = await inspectRuleNavigation(projectRoot, loaded, mappings);
  errors.push(...ruleNavigation.errors);
  warnings.push(...ruleNavigation.warnings);
  checks.push(...ruleNavigation.checks);
  return {
    ok: errors.length === 0,
    command: 'knowledge-check',
    status: errors.length ? 'fail' : warnings.length ? 'warn' : 'pass',
    target: projectRoot,
    errors,
    warnings,
    checks,
    registryEntries: entries.length,
    codeEntries: mappings.length,
    ruleFiles: ruleNavigation.documents.map(({ path: rulePath, bytes }) => ({ path: rulePath, bytes })),
  };
}

function validateKnowledgeProjectionDocument(projection) {
  const errors = [];
  const allowedProjectionKeys = new Set(['impact', 'reason', 'decisions']);
  if (
    !projection ||
    typeof projection !== 'object' ||
    Array.isArray(projection) ||
    Object.keys(projection).some((key) => !allowedProjectionKeys.has(key)) ||
    !['reviewed', 'none'].includes(projection.impact) ||
    !Array.isArray(projection.decisions)
  ) {
    return [{ code: 'invalid-knowledge-projection' }];
  }
  if (projection.impact === 'none') {
    if (typeof projection.reason !== 'string' || !projection.reason.trim() || projection.decisions.length) {
      errors.push({ code: 'invalid-no-impact-projection' });
    }
    return errors;
  }
  if (!projection.decisions.length) errors.push({ code: 'knowledge-decisions-missing' });
  const ids = new Set();
  const allowedDecisionKeys = new Set(['action', 'knowledge_id', 'target_knowledge_id', 'reason', 'evidence_refs']);
  for (const decision of projection.decisions) {
    const valid =
      decision &&
      typeof decision === 'object' &&
      !Array.isArray(decision) &&
      !Object.keys(decision).some((key) => !allowedDecisionKeys.has(key)) &&
      ['create', 'update', 'still-valid', 'supersede', 'retire'].includes(decision.action) &&
      typeof decision.knowledge_id === 'string' &&
      /^[a-z0-9][a-z0-9-]{0,63}$/u.test(decision.knowledge_id) &&
      typeof decision.reason === 'string' &&
      decision.reason.trim().length > 0 &&
      stringArray(decision.evidence_refs) &&
      decision.evidence_refs.length > 0;
    if (!valid) {
      errors.push({ code: 'invalid-knowledge-decision', id: decision?.knowledge_id });
      continue;
    }
    if (ids.has(decision.knowledge_id)) errors.push({ code: 'duplicate-knowledge-decision', id: decision.knowledge_id });
    ids.add(decision.knowledge_id);
    if (
      decision.action === 'supersede'
        ? typeof decision.target_knowledge_id !== 'string' ||
          !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(decision.target_knowledge_id) ||
          decision.target_knowledge_id === decision.knowledge_id
        : decision.target_knowledge_id !== undefined && decision.target_knowledge_id !== null
    ) {
      errors.push({ code: 'invalid-knowledge-target', id: decision.knowledge_id });
    }
  }
  return errors;
}

function knowledgeProjectionDecisionDigest(decision) {
  const canonical = {
    action: decision.action,
    knowledge_id: decision.knowledge_id,
    target_knowledge_id: decision.target_knowledge_id || null,
    reason: decision.reason,
    evidence_refs: [...decision.evidence_refs].sort(),
  };
  return `sha256:${createHash('sha256').update(JSON.stringify(canonical)).digest('hex')}`;
}

function expectedKnowledgeProjectionMarker(decision, specId, reviewedAt) {
  return {
    spec_id: specId,
    action: decision.action,
    reviewed_at: reviewedAt,
    decision_digest: knowledgeProjectionDecisionDigest(decision),
  };
}

function knowledgeProjectionMarkerMatches(entry, decision, specId, reviewedAt) {
  return JSON.stringify(entry.last_projection) === JSON.stringify(expectedKnowledgeProjectionMarker(decision, specId, reviewedAt));
}

async function refreshKnowledgeSourceEvidence(projectRoot, entry) {
  const evidence = [];
  for (const source of entry.authoritative_sources) {
    const sourcePath = safeProjectPath(projectRoot, source, 'Knowledge 权威来源');
    await assertNoSymlinkSegments(projectRoot, sourcePath);
    if (!(await statOrNull(sourcePath))?.isFile()) {
      throw new FoundationError('knowledge-source-missing', 'Knowledge 权威来源不存在', { id: entry.id, source });
    }
    evidence.push({
      path: source,
      digest: `sha256:${createHash('sha256').update(await readFile(sourcePath)).digest('hex')}`,
    });
  }
  return evidence;
}

function publicKnowledgeProjectionPlan(plan) {
  const { proposedRegistry: _registry, registryPath: _path, ...result } = plan;
  return result;
}

async function buildKnowledgeProjectionPlan(target, { projectionPath, specId, reviewedAt, changedPaths = [] }) {
  const projectRoot = path.resolve(target);
  if (typeof specId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,127}$/u.test(specId)) {
    throw new FoundationError('invalid-spec-id', 'specId 必须是稳定的小写连字符标识');
  }
  if (typeof reviewedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(reviewedAt)) {
    throw new FoundationError('invalid-reviewed-at', 'reviewedAt 必须使用 YYYY-MM-DD');
  }
  if (!Array.isArray(changedPaths) || changedPaths.some((candidate) => typeof candidate !== 'string' || !candidate.trim())) {
    throw new FoundationError('invalid-knowledge-paths', 'changedPaths 必须是非空相对路径数组');
  }
  const requestedPaths = changedPaths.map((candidate) => {
    safeProjectPath(projectRoot, candidate, 'Knowledge 变更路径');
    return candidate.replace(/^\.\//u, '').replace(/\\/gu, '/').replace(/\/$/u, '');
  });
  const projectionAbsolute = safeProjectPath(projectRoot, projectionPath, 'Knowledge Projection');
  await assertNoSymlinkSegments(projectRoot, projectionAbsolute);
  if (!(await statOrNull(projectionAbsolute))?.isFile()) {
    throw new FoundationError('knowledge-projection-missing', 'Knowledge Projection 文件不存在');
  }
  const projection = await readStructuredDocument(projectionAbsolute, 'Knowledge Projection');
  const projectionErrors = validateKnowledgeProjectionDocument(projection);
  if (projectionErrors.length) {
    return {
      ok: false,
      command: 'knowledge-projection-plan',
      status: 'blocked',
      target: projectRoot,
      specId,
      reviewedAt,
      errors: projectionErrors,
      warnings: [],
      changes: [],
      registryChanged: false,
    };
  }
  const loaded = await loadGovernanceIndexes(projectRoot);
  const knowledgeCheck = await checkKnowledgeGovernance(projectRoot);
  const registryEntries = Array.isArray(loaded.registry.entries) ? loaded.registry.entries : [];
  const matchedKnowledgeIds = requestedPaths.length
    ? registryEntries
        .filter(
          (entry) =>
            entry &&
            entry.status !== 'retired' &&
            Array.isArray(entry.scope) &&
            entry.scope.some((scope) => requestedPaths.some((candidate) => pathsOverlap(scope, candidate))),
        )
        .map((entry) => entry.id)
        .sort()
    : [];
  const coverage = {
    mode: requestedPaths.length ? 'path-overlap' : 'not-provided',
    paths: requestedPaths,
    matchedKnowledgeIds,
  };
  const coverageWarnings = requestedPaths.length ? [] : [{ code: 'knowledge-coverage-paths-not-provided' }];
  if (projection.impact === 'none') {
    const noImpactErrors = [
      ...knowledgeCheck.errors,
      ...matchedKnowledgeIds.map((id) => ({ code: 'knowledge-impact-unaddressed', id })),
    ];
    if (noImpactErrors.length) {
      return {
        ok: false,
        command: 'knowledge-projection-plan',
        status: 'blocked',
        target: projectRoot,
        specId,
        reviewedAt,
        errors: noImpactErrors,
        warnings: coverageWarnings,
        coverage,
        changes: [],
        registryChanged: false,
      };
    }
    return {
      ok: true,
      command: 'knowledge-projection-plan',
      status: 'no-impact',
      target: projectRoot,
      specId,
      reviewedAt,
      errors: [],
      warnings: coverageWarnings,
      coverage,
      changes: [],
      registryChanged: false,
      reason: projection.reason,
    };
  }
  const decisionIds = new Set(projection.decisions.map((decision) => decision.knowledge_id));
  const repairableCodes = new Set([
    'invalid-knowledge-source-evidence',
    'knowledge-source-evidence-incomplete',
    'knowledge-source-digest-mismatch',
  ]);
  const blockingErrors = knowledgeCheck.errors.filter(
    (error) => !decisionIds.has(error.id) || !repairableCodes.has(error.code),
  );
  for (const id of matchedKnowledgeIds) {
    if (!decisionIds.has(id)) blockingErrors.push({ code: 'knowledge-impact-unaddressed', id });
  }
  if (blockingErrors.length) {
    return {
      ok: false,
      command: 'knowledge-projection-plan',
      status: 'blocked',
      target: projectRoot,
      specId,
      reviewedAt,
      errors: blockingErrors,
      warnings: coverageWarnings,
      coverage,
      changes: [],
      registryChanged: false,
    };
  }

  const proposedRegistry = structuredClone(loaded.registry);
  const entries = Array.isArray(proposedRegistry.entries) ? proposedRegistry.entries : [];
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const errors = [];
  const changes = [];
  const decisions = [...projection.decisions].sort((left, right) => left.knowledge_id.localeCompare(right.knowledge_id));
  const positiveActions = new Set(['create', 'update', 'still-valid']);
  for (const decision of decisions) {
    const entry = byId.get(decision.knowledge_id);
    if (!entry) {
      errors.push({ code: 'knowledge-entry-not-prepared', id: decision.knowledge_id, action: decision.action });
      continue;
    }
    const documentPath = path.resolve(loaded.knowledgeRoot, entry.path);
    try {
      relativeInside(loaded.knowledgeRoot, documentPath);
      await assertNoSymlinkSegments(projectRoot, documentPath);
      if (!(await statOrNull(documentPath))?.isFile()) errors.push({ code: 'knowledge-document-missing', id: entry.id });
    } catch (error) {
      errors.push({ code: error.code || 'unsafe-governance-path', id: entry.id });
    }
    const alreadyApplied = knowledgeProjectionMarkerMatches(entry, decision, specId, reviewedAt);
    if (decision.action === 'create' && entry.status !== 'review-required' && !alreadyApplied) {
      errors.push({ code: 'knowledge-create-not-prepared', id: entry.id });
    }
    if (decision.action !== 'create' && entry.status === 'retired' && !alreadyApplied) {
      errors.push({ code: 'knowledge-entry-already-retired', id: entry.id });
    }
    entry.status = positiveActions.has(decision.action) ? 'current' : 'retired';
    entry.last_reviewed_at = reviewedAt;
    if (entry.status === 'current') {
      entry.status_reason = null;
      entry.superseded_by = null;
    } else {
      entry.status_reason = decision.reason;
      entry.superseded_by = decision.action === 'supersede' ? decision.target_knowledge_id : null;
    }
    entry.last_projection = expectedKnowledgeProjectionMarker(decision, specId, reviewedAt);
  }
  for (const decision of decisions.filter((item) => item.action === 'supersede')) {
    const targetEntry = byId.get(decision.target_knowledge_id);
    if (!targetEntry) errors.push({ code: 'knowledge-supersede-target-missing', id: decision.knowledge_id, target: decision.target_knowledge_id });
    else if (targetEntry.status !== 'current') {
      errors.push({ code: 'knowledge-supersede-target-not-current', id: decision.knowledge_id, target: decision.target_knowledge_id });
    }
  }
  for (const decision of decisions.filter((item) => ['supersede', 'retire'].includes(item.action))) {
    for (const mapping of loaded.codeEntryMap.entries) {
      if (mapping.knowledge.includes(decision.knowledge_id)) {
        errors.push({
          code: 'retired-knowledge-still-routed',
          id: decision.knowledge_id,
          taskType: mapping.task_type,
        });
      }
    }
  }
  if (errors.length) {
    return {
      ok: false,
      command: 'knowledge-projection-plan',
      status: 'blocked',
      target: projectRoot,
      specId,
      reviewedAt,
      errors,
      warnings: coverageWarnings,
      coverage,
      changes: [],
      registryChanged: false,
    };
  }
  for (const decision of decisions) {
    const original = loaded.registry.entries.find((entry) => entry.id === decision.knowledge_id);
    const entry = byId.get(decision.knowledge_id);
    entry.source_evidence = await refreshKnowledgeSourceEvidence(projectRoot, entry);
    changes.push({
      id: entry.id,
      action: decision.action,
      beforeStatus: original.status,
      afterStatus: entry.status,
      targetKnowledgeId: decision.target_knowledge_id || null,
      sourceEvidenceCount: entry.source_evidence.length,
    });
  }
  const registryChanged = JSON.stringify(proposedRegistry) !== JSON.stringify(loaded.registry);
  return {
    ok: true,
    command: 'knowledge-projection-plan',
    status: registryChanged ? 'planned' : 'unchanged',
    target: projectRoot,
    specId,
    reviewedAt,
    errors: [],
    warnings: coverageWarnings,
    coverage,
    changes,
    registryChanged,
    registryPath: loaded.registryPath,
    proposedRegistry,
  };
}

export async function planKnowledgeProjection(target, options) {
  return publicKnowledgeProjectionPlan(await buildKnowledgeProjectionPlan(target, options));
}

export async function applyKnowledgeProjection(target, options) {
  const projectRoot = path.resolve(target);
  const initial = await buildKnowledgeProjectionPlan(projectRoot, options);
  if (!initial.ok || !initial.registryChanged) {
    return { ...publicKnowledgeProjectionPlan(initial), command: 'knowledge-projection-apply' };
  }
  const lockPath = `${initial.registryPath}.projection.lock`;
  try {
    await writeFile(lockPath, `${JSON.stringify({ specId: options.specId, reviewedAt: options.reviewedAt })}\n`, { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new FoundationError('knowledge-projection-locked', '已有 Knowledge Projection 正在应用');
    throw error;
  }
  const extension = path.extname(initial.registryPath);
  const temporary = `${initial.registryPath.slice(0, -extension.length)}.tmp-${randomUUID()}${extension}`;
  const rollback = `${initial.registryPath.slice(0, -extension.length)}.rollback-${randomUUID()}${extension}`;
  try {
    const plan = await buildKnowledgeProjectionPlan(projectRoot, options);
    if (!plan.ok) return { ...publicKnowledgeProjectionPlan(plan), command: 'knowledge-projection-apply' };
    if (!plan.registryChanged) return { ...publicKnowledgeProjectionPlan(plan), command: 'knowledge-projection-apply' };
    const serialized = serializeStructuredDocument(plan.registryPath, plan.proposedRegistry);
    await writeFile(temporary, serialized, { flag: 'wx' });
    const roundTrip = await readStructuredDocument(temporary, 'Knowledge Registry 候选');
    if (JSON.stringify(roundTrip) !== JSON.stringify(plan.proposedRegistry)) {
      throw new FoundationError('knowledge-projection-roundtrip-failed', 'Knowledge Registry 候选无法无损回读');
    }
    const originalRegistry = await readFile(plan.registryPath);
    await rename(temporary, plan.registryPath);
    const verification = await buildKnowledgeProjectionPlan(projectRoot, options);
    if (!verification.ok || verification.registryChanged) {
      await writeFile(rollback, originalRegistry, { flag: 'wx' });
      await rename(rollback, plan.registryPath);
      throw new FoundationError('knowledge-projection-verify-failed', 'Knowledge Projection 应用后复核失败');
    }
    return {
      ...publicKnowledgeProjectionPlan(verification),
      command: 'knowledge-projection-apply',
      status: 'applied',
      appliedChanges: plan.changes,
    };
  } finally {
    await rm(temporary, { force: true });
    await rm(rollback, { force: true });
    await rm(lockPath, { force: true });
  }
}

export async function verifyKnowledgeProjection(target, options) {
  const plan = await buildKnowledgeProjectionPlan(target, options);
  if (!plan.ok) return { ...publicKnowledgeProjectionPlan(plan), command: 'knowledge-projection-verify' };
  if (plan.status === 'no-impact') {
    return { ...publicKnowledgeProjectionPlan(plan), command: 'knowledge-projection-verify' };
  }
  return {
    ...publicKnowledgeProjectionPlan(plan),
    command: 'knowledge-projection-verify',
    ok: !plan.registryChanged,
    status: plan.registryChanged ? 'drift' : 'verified',
  };
}
