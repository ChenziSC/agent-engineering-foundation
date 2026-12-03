import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { defaultAdapterRegistry } from '../../../../adapters/registry.mjs';
import { FoundationError } from '../shared/errors.mjs';
import { assertNoSymlinkSegments, digestTree, relativeInside, statOrNull } from '../shared/filesystem.mjs';
import { REPO_ROOT, REQUIRED_STARTER_FILES, assertSimpleName } from '../shared/constants.mjs';
import { readProjectManifest } from '../shared/project-manifest.mjs';
import { checkComponentRegistry } from '../component/validate-registry.mjs';
import { checkSpecflowGovernance } from '../specflow/governance.mjs';
import { checkKnowledgeGovernance, loadGovernanceIndexes } from '../knowledge/governance.mjs';
import {
  inspectProjectSourceLink,
  readInstallState,
  resolveHost,
  resolveHostSkillsDirectory,
  resolveProjectSourceRuntime,
} from '../distribution/skills.mjs';

async function collectMarkdownFilesForScan(projectRoot, current, files) {
  const entries = await readdir(current, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const full = path.join(current, entry.name);
    if (entry.isDirectory()) {
      await collectMarkdownFilesForScan(projectRoot, full, files);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push({ full, relative: relativeInside(projectRoot, full).split(path.sep).join('/') });
    }
  }
}

async function scanDeprecatedGovernanceReferences(projectRoot, deprecatedReferences, knowledgeDir = 'knowledge') {
  const targets = [];
  const seen = new Set();
  const addFile = async (relative) => {
    const normalized = relative.replace(/\\/gu, '/');
    if (seen.has(normalized)) return;
    const full = path.resolve(projectRoot, normalized);
    try {
      relativeInside(projectRoot, full);
      await assertNoSymlinkSegments(projectRoot, full);
      const stat = await statOrNull(full);
      if (stat?.isFile() && !stat.isSymbolicLink()) {
        seen.add(normalized);
        targets.push({ full, relative: normalized });
      }
    } catch {
      // Invalid or unsafe rule paths are already reported by rule-navigation checks.
    }
  };
  await addFile('AGENTS.md');
  try {
    const loaded = await loadGovernanceIndexes(projectRoot);
    for (const entry of Array.isArray(loaded.codeEntryMap?.entries) ? loaded.codeEntryMap.entries : []) {
      for (const rulePath of Array.isArray(entry?.module_rules) ? entry.module_rules : []) {
        if (typeof rulePath === 'string') await addFile(rulePath);
      }
    }
  } catch {
    // Projects without centralized code-entry-map still scan root AGENTS.md and knowledge/.
  }
  const knowledgeRoot = path.join(projectRoot, knowledgeDir);
  if ((await statOrNull(knowledgeRoot))?.isDirectory()) {
    await collectMarkdownFilesForScan(projectRoot, knowledgeRoot, targets);
  }
  const hits = [];
  for (const file of targets) {
    const content = await readFile(file.full, 'utf8');
    for (const reference of deprecatedReferences) {
      if (content.includes(reference)) {
        hits.push({
          code: 'stale-governance-reference',
          path: file.relative,
          reference,
        });
      }
    }
  }
  return { scannedFiles: targets.length, hits };
}

function isIgnoredAndTrackedInGit(projectRoot, relativePath) {
  const ignored = spawnSync('git', ['check-ignore', '--no-index', '-q', '--', relativePath], {
    cwd: projectRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  if (ignored.status !== 0) return false;
  const tracked = spawnSync('git', ['ls-files', '--', relativePath], {
    cwd: projectRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return tracked.status === 0 && tracked.stdout.trim().length > 0;
}

export async function doctorProject(target, { adapterRegistry = defaultAdapterRegistry } = {}) {
  const projectRoot = path.resolve(target);
  const errors = [];
  const warnings = [];
  const checks = [];
  const projectStat = await statOrNull(projectRoot);
  if (!projectStat || !projectStat.isDirectory() || projectStat.isSymbolicLink()) {
    return {
      ok: false,
      command: 'doctor',
      status: 'fail',
      target: projectRoot,
      errors: [{ code: 'invalid-project-root', path: projectRoot }],
      warnings,
      checks,
    };
  }

  for (const relative of REQUIRED_STARTER_FILES) {
    const filePath = path.join(projectRoot, relative);
    const fileStat = await statOrNull(filePath);
    if (!fileStat?.isFile() || fileStat.isSymbolicLink()) errors.push({ code: 'missing-required-file', path: relative });
    else checks.push({ code: 'required-file', path: relative, status: 'pass' });
  }

  let manifest = null;
  let hostIntegration = null;
  let hostAdapter = null;
  let sourceRuntime = null;
  let deprecatedReferences = [];
  let knowledgeDirectory = 'knowledge';
  try {
    manifest = await readProjectManifest(projectRoot);
    knowledgeDirectory = manifest.directories.knowledge;
    deprecatedReferences = Array.isArray(manifest.context?.deprecatedReferences)
      ? manifest.context.deprecatedReferences
      : [];
    hostIntegration = manifest.integrations.find((integration) => integration.capability === 'host');
    hostAdapter = resolveHost(adapterRegistry, hostIntegration.adapterId);
    const hostSkillsDirectory = resolveHostSkillsDirectory(hostAdapter, projectRoot, hostIntegration);
    sourceRuntime = resolveProjectSourceRuntime(hostAdapter, projectRoot, hostIntegration, REPO_ROOT);
    if (sourceRuntime) {
      const link = await inspectProjectSourceLink(projectRoot, sourceRuntime);
      if (link.status !== 'valid') {
        throw new FoundationError('invalid-host-source-link', '生产者 Source Link 缺失或目标不正确', {
          status: link.status,
        });
      }
      checks.push({ code: 'host-source-link', status: 'pass' });
    } else {
      await assertNoSymlinkSegments(projectRoot, hostSkillsDirectory);
    }
    checks.push({ code: 'manifest-contract', status: 'pass' });
    for (const integration of manifest.integrations) {
      const adapter = adapterRegistry?.get?.(integration.capability, integration.adapterId);
      if (!adapter && integration.capability !== 'host') {
        warnings.push({
          code: 'adapter-unavailable',
          capability: integration.capability,
          adapterId: integration.adapterId,
        });
      } else if (adapter) {
        checks.push({
          code: 'integration-adapter',
          capability: integration.capability,
          adapterId: integration.adapterId,
          status: 'pass',
        });
      }
    }
  } catch (error) {
    errors.push({ code: error.code || 'invalid-manifest', message: error.message });
  }

  const knowledge = await checkKnowledgeGovernance(projectRoot);
  errors.push(...knowledge.errors);
  warnings.push(...knowledge.warnings);
  checks.push(...knowledge.checks);

  const specflow = await checkSpecflowGovernance(projectRoot);
  errors.push(...specflow.errors);
  warnings.push(...specflow.warnings);
  checks.push(...specflow.checks);

  const componentConfig = await statOrNull(path.join(projectRoot, '.component-governance', 'config.yaml'));
  if (componentConfig) {
    const components = await checkComponentRegistry(projectRoot);
    errors.push(...components.errors);
    warnings.push(...components.warnings);
    checks.push(...components.checks);
  }

  try {
    const state = await readInstallState(projectRoot);
    const hasProjectGit = Boolean(await statOrNull(path.join(projectRoot, '.git')));
    for (const [name, record] of Object.entries(state.records)) {
      try {
        assertSimpleName(name, '已安装 Skill 名称');
        if (!hostIntegration || !hostAdapter || record.host !== hostIntegration.adapterId || record.scope !== 'project') {
          errors.push({ code: 'unsupported-installed-skill-target', name });
          continue;
        }
        const destination = path.resolve(projectRoot, record.path);
        relativeInside(projectRoot, destination);
        const expected = path.join(resolveHostSkillsDirectory(hostAdapter, projectRoot, hostIntegration), name);
        if (destination !== expected) {
          errors.push({ code: 'installed-skill-path-mismatch', name, path: record.path });
          continue;
        }
        if (sourceRuntime) {
          if (
            record.mode !== 'source' ||
            record.digest !== undefined ||
            record.source !== path.posix.join('skills', name)
          ) {
            errors.push({ code: 'installed-skill-source-record-mismatch', name });
            continue;
          }
          const source = path.join(sourceRuntime.sourceRoot, name);
          await assertNoSymlinkSegments(projectRoot, source);
          const sourceStat = await statOrNull(source);
          if (!sourceStat?.isDirectory() || sourceStat.isSymbolicLink()) {
            errors.push({ code: 'installed-skill-missing', name, path: record.source });
          } else {
            checks.push({ code: 'installed-skill-source', name, status: 'pass' });
          }
          continue;
        }
        await assertNoSymlinkSegments(projectRoot, destination);
        const destinationStat = await statOrNull(destination);
        if (!destinationStat?.isDirectory() || destinationStat.isSymbolicLink()) {
          errors.push({ code: 'installed-skill-missing', name, path: record.path });
          continue;
        }
        const digest = await digestTree(destination);
        if (digest !== record.digest) errors.push({ code: 'installed-skill-modified', name, path: record.path });
        else checks.push({ code: 'installed-skill', name, status: 'pass' });
        if (hasProjectGit && isIgnoredAndTrackedInGit(projectRoot, record.path)) {
          warnings.push({
            code: 'tracked-managed-skill-copy',
            name,
            path: record.path,
            message: '受管 Skill 副本已被 .gitignore 忽略，但仍存在于 Git 跟踪索引中',
          });
        }
      } catch (error) {
        errors.push({ code: error.code || 'invalid-installed-skill', name, message: error.message });
      }
    }
  } catch (error) {
    errors.push({ code: error.code || 'invalid-install-state', message: error.message });
  }

  if (deprecatedReferences.length > 0) {
    const stale = await scanDeprecatedGovernanceReferences(projectRoot, deprecatedReferences, knowledgeDirectory);
    warnings.push(...stale.hits);
    checks.push({
      code: 'stale-references',
      files: stale.scannedFiles,
      hits: stale.hits.length,
      status: stale.hits.length ? 'warn' : 'pass',
    });
  }

  return {
    ok: errors.length === 0,
    command: 'doctor',
    status: errors.length ? 'fail' : warnings.length ? 'warn' : 'pass',
    target: projectRoot,
    errors,
    warnings,
    checks,
  };
}
