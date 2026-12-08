import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { FoundationError } from '../shared/errors.mjs';
import { assertNoSymlinkSegments, relativeInside, statOrNull } from '../shared/filesystem.mjs';
import { readStructuredDocument } from '../shared/structured-document.mjs';
import { findIndexFile, safeProjectPath } from '../shared/constants.mjs';
import { governanceConfiguration } from '../shared/project-manifest.mjs';
import { canonicalJson, validateSpecMetaStructure, verifyLifecycleChain } from './archive-receipt.mjs';

function relationCycle(records, field) {
  const visiting = new Set();
  const visited = new Set();
  function visit(id, trail) {
    if (visiting.has(id)) return [...trail, id];
    if (visited.has(id)) return null;
    visiting.add(id);
    const target = records.get(id)?.meta.relations[field];
    if (typeof target === 'string' && records.has(target)) {
      const cycle = visit(target, [...trail, id]);
      if (cycle) return cycle;
    }
    visiting.delete(id);
    visited.add(id);
    return null;
  }
  for (const id of records.keys()) {
    const cycle = visit(id, []);
    if (cycle) return cycle;
  }
  return null;
}

export async function checkSpecflowGovernance(target) {
  const projectRoot = path.resolve(target);
  const errors = [];
  const warnings = [];
  const checks = [];
  let directories;
  try {
    ({ directories } = await governanceConfiguration(projectRoot));
  } catch (error) {
    return {
      ok: false,
      command: 'specflow-check',
      status: 'fail',
      target: projectRoot,
      errors: [{ code: error.code || 'invalid-manifest', message: error.message }],
      warnings,
      checks,
    };
  }
  const specsRoot = safeProjectPath(projectRoot, directories.specs, 'Specs 目录');
  const specsEntry = await statOrNull(specsRoot);
  if (!specsEntry?.isDirectory() || specsEntry.isSymbolicLink()) {
    return {
      ok: false,
      command: 'specflow-check',
      status: 'fail',
      target: projectRoot,
      errors: [{ code: 'invalid-specs-root', path: directories.specs }],
      warnings,
      checks,
    };
  }
  const records = new Map();
  const entries = (await readdir(specsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.'))
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const specDir = path.join(specsRoot, entry.name);
    const metaPath = await findIndexFile(specDir, 'meta');
    if (!metaPath) {
      warnings.push({ code: 'spec-directory-without-meta', directory: entry.name });
      continue;
    }
    try {
      await assertNoSymlinkSegments(projectRoot, metaPath);
      const meta = validateSpecMetaStructure(await readStructuredDocument(metaPath, 'Specflow Meta'), {
        expectedId: entry.name,
      });
      for (const [role, artifact] of Object.entries(meta.artifacts)) {
        if (artifact === null || role === 'lifecycle_dir') continue;
        const absolute = path.resolve(specDir, artifact);
        relativeInside(specDir, absolute);
        await assertNoSymlinkSegments(specDir, absolute);
        if (!(await statOrNull(absolute))?.isFile()) {
          throw new FoundationError('spec-artifact-missing', 'Meta 引用的事项产物不存在', {
            specId: meta.id,
            role,
            path: artifact,
          });
        }
      }
      if (['archived', 'superseded', 'cancelled'].includes(meta.status)) {
        const chain = await verifyLifecycleChain(specDir, {
          receiptPath: meta.artifacts.archive_receipt,
          lifecycleDir: meta.artifacts.lifecycle_dir,
        });
        if (
          chain.currentState !== meta.status ||
          canonicalJson(chain.currentRelations) !== canonicalJson(meta.relations)
        ) {
          throw new FoundationError('spec-meta-chain-out-of-sync', '终态 Meta 未投影到 Lifecycle 链尾', {
            specId: meta.id,
          });
        }
      }
      records.set(meta.id, { meta, specDir });
      checks.push({ code: 'spec-meta', specId: meta.id, status: 'pass' });
    } catch (error) {
      errors.push({ code: error.code || 'invalid-spec-meta', specId: entry.name, message: error.message });
    }
  }

  const requireTarget = (sourceId, field, targetId, reverseField, reverseMany) => {
    const target = records.get(targetId)?.meta;
    if (!target) {
      errors.push({ code: 'spec-relation-target-missing', specId: sourceId, field, targetId });
      return;
    }
    const reverse = target.relations[reverseField];
    const reciprocal = reverseMany ? Array.isArray(reverse) && reverse.includes(sourceId) : reverse === sourceId;
    if (!reciprocal) errors.push({ code: 'spec-relation-not-reciprocal', specId: sourceId, field, targetId });
  };
  for (const [id, { meta }] of records) {
    if (meta.relations.parent) requireTarget(id, 'parent', meta.relations.parent, 'children', true);
    for (const child of meta.relations.children) requireTarget(id, 'children', child, 'parent', false);
    if (meta.relations.superseded_by) requireTarget(id, 'superseded_by', meta.relations.superseded_by, 'supersedes', true);
    for (const superseded of meta.relations.supersedes) requireTarget(id, 'supersedes', superseded, 'superseded_by', false);
  }
  for (const field of ['parent', 'superseded_by']) {
    const cycle = relationCycle(records, field);
    if (cycle) errors.push({ code: 'spec-relation-cycle', field, specIds: cycle });
  }
  checks.push({ code: 'specflow-relations', specs: records.size, status: errors.length ? 'fail' : 'pass' });
  return {
    ok: errors.length === 0,
    command: 'specflow-check',
    status: errors.length ? 'fail' : warnings.length ? 'warn' : 'pass',
    target: projectRoot,
    errors,
    warnings,
    checks,
  };
}
