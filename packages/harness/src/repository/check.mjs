import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { defaultAdapterRegistry } from '../../../../adapters/registry.mjs';
import { buildEvalRun } from '../../../../frameworks/skill-eval/scripts/eval-runner.mjs';
import { FoundationError } from '../shared/errors.mjs';
import { relativeInside, statOrNull } from '../shared/filesystem.mjs';
import { readJson, validateYamlSubset } from '../shared/structured-document.mjs';
import {
  MANAGED_UPDATE_DECLARATION,
  MAX_GIT_COMMAND_OUTPUT_BYTES,
  REPO_ROOT,
  REQUIRED_REPOSITORY_ENTRIES,
  collectRepositoryFiles,
} from '../shared/constants.mjs';
import { readProjectManifest } from '../shared/project-manifest.mjs';
import { checkSpecflowGovernance } from '../specflow/governance.mjs';
import { checkKnowledgeGovernance } from '../knowledge/governance.mjs';
import {
  discoverSkills,
  inspectProjectSourceLink,
  resolveHost,
  resolveProjectSourceRuntime,
} from '../distribution/skills.mjs';
import { readDistributionManifest, readSkillRecommendations } from '../distribution/index.mjs';
import {
  genericSecretPatterns,
  isScannableText,
  MAX_SCANNABLE_TEXT_BYTES,
  scanSensitivePath,
  scanSensitiveText,
} from './sensitive-scan.mjs';
import { checkDependencyDirection } from './dependency-direction.mjs';

async function runGit(root, args, { input, maxOutputBytes = MAX_GIT_COMMAND_OUTPUT_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', root, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    let outputBytes = 0;
    let overflowed = false;
    const collect = (chunks, chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        overflowed = true;
        child.kill();
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on('data', (chunk) => collect(stdout, chunk));
    child.stderr.on('data', (chunk) => collect(stderr, chunk));
    child.on('error', (error) => reject(new FoundationError('git-scan-failed', '无法启动 Git 扫描', { reason: error.message })));
    child.on('close', (code) => {
      if (overflowed) {
        reject(new FoundationError('git-scan-too-large', 'Git 扫描命令输出超过安全上限'));
        return;
      }
      const result = { stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
      if (code !== 0) {
        reject(
          new FoundationError('git-scan-failed', 'Git 扫描命令执行失败', {
            args,
            exitCode: code,
            stderr: result.stderr.toString('utf8').trim().slice(0, 500),
          }),
        );
        return;
      }
      resolve(result);
    });
    child.stdin.end(input);
  });
}

function addGitObject(objects, oid, scope, objectPath) {
  if (!/^[0-9a-f]{40,64}$/u.test(oid)) return;
  const descriptor = objects.get(oid) || { scopes: new Set(), paths: new Set() };
  descriptor.scopes.add(scope);
  if (objectPath) descriptor.paths.add(objectPath);
  objects.set(oid, descriptor);
}

async function collectGitObjects(root, gitScope) {
  const objects = new Map();
  const staged = await runGit(root, ['ls-files', '-s', '-z']);
  for (const record of staged.stdout.toString('utf8').split('\0').filter(Boolean)) {
    const match = record.match(/^\d+ ([0-9a-f]{40,64}) [0-3]\t([\s\S]+)$/u);
    if (match) addGitObject(objects, match[1], 'staged', match[2]);
  }
  if (gitScope === 'staged') return objects;

  const revisionArgs = gitScope === 'all' ? ['rev-list', '--objects', '--all', '--reflog'] : ['rev-list', '--objects', '--all'];
  const revisions = await runGit(root, revisionArgs);
  for (const line of revisions.stdout.toString('utf8').split(/\r?\n/u).filter(Boolean)) {
    const separator = line.indexOf(' ');
    const oid = separator === -1 ? line : line.slice(0, separator);
    const objectPath = separator === -1 ? undefined : line.slice(separator + 1);
    addGitObject(objects, oid, 'history', objectPath);
  }

  if (gitScope === 'all') {
    const unreachable = await runGit(root, ['fsck', '--full', '--no-reflogs', '--unreachable']);
    const output = Buffer.concat([unreachable.stdout, unreachable.stderr]).toString('utf8');
    for (const match of output.matchAll(/(?:unreachable|dangling)\s+\w+\s+([0-9a-f]{40,64})/gu)) {
      addGitObject(objects, match[1], 'unreachable');
    }
  }
  return objects;
}

async function describeGitObjects(root, objectIds) {
  const descriptions = new Map();
  for (let index = 0; index < objectIds.length; index += 1000) {
    const chunk = objectIds.slice(index, index + 1000);
    const result = await runGit(root, ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], {
      input: `${chunk.join('\n')}\n`,
    });
    for (const line of result.stdout.toString('utf8').trim().split(/\r?\n/u).filter(Boolean)) {
      const match = line.match(/^([0-9a-f]{40,64}) (\w+) (\d+)$/u);
      if (match) descriptions.set(match[1], { type: match[2], size: Number(match[3]) });
    }
  }
  return descriptions;
}

async function readGitObjectBatch(root, objectIds) {
  if (objectIds.length === 0) return new Map();
  const expectedLimit = objectIds.length * 200 + MAX_SCANNABLE_TEXT_BYTES * objectIds.length + 1024;
  const result = await runGit(root, ['cat-file', '--batch'], {
    input: `${objectIds.join('\n')}\n`,
    maxOutputBytes: Math.min(MAX_GIT_COMMAND_OUTPUT_BYTES, expectedLimit),
  });
  const contents = new Map();
  let offset = 0;
  while (offset < result.stdout.length) {
    const lineEnd = result.stdout.indexOf(10, offset);
    if (lineEnd === -1) break;
    const header = result.stdout.subarray(offset, lineEnd).toString('utf8');
    const match = header.match(/^([0-9a-f]{40,64}) (\w+) (\d+)$/u);
    if (!match) break;
    const size = Number(match[3]);
    const start = lineEnd + 1;
    contents.set(match[1], result.stdout.subarray(start, start + size));
    offset = start + size + 1;
  }
  return contents;
}

async function scanGitObjects(root, gitScope, normalizedTerms, secretPatterns, errors) {
  if (!['staged', 'reachable', 'all'].includes(gitScope)) {
    throw new FoundationError('invalid-git-scope', 'gitScope 只能是 none、staged、reachable 或 all');
  }
  const topLevel = (await runGit(root, ['rev-parse', '--show-toplevel'])).stdout.toString('utf8').trim();
  if (path.resolve(topLevel) !== root) {
    throw new FoundationError('invalid-git-root', 'Git 扫描目标必须是仓库根目录', { root, topLevel });
  }
  const objects = await collectGitObjects(root, gitScope);
  for (const [oid, descriptor] of objects) {
    for (const objectPath of descriptor.paths) {
      scanSensitivePath(
        objectPath,
        { gitScope: [...descriptor.scopes].sort(), objectId: oid.slice(0, 12), path: objectPath },
        normalizedTerms,
        errors,
      );
    }
  }
  const descriptions = await describeGitObjects(root, [...objects.keys()]);
  const candidates = [...descriptions]
    .filter(([, description]) => ['blob', 'commit', 'tag'].includes(description.type) && description.size <= MAX_SCANNABLE_TEXT_BYTES)
    .map(([oid]) => oid);
  let scannedObjects = 0;
  for (let index = 0; index < candidates.length; index += 20) {
    const contents = await readGitObjectBatch(root, candidates.slice(index, index + 20));
    for (const [oid, buffer] of contents) {
      if (!isScannableText(buffer)) continue;
      const descriptor = objects.get(oid);
      scanSensitiveText(
        buffer.toString('utf8'),
        {
          gitScope: [...descriptor.scopes].sort(),
          objectId: oid.slice(0, 12),
          paths: [...descriptor.paths].sort().slice(0, 10),
        },
        normalizedTerms,
        secretPatterns,
        errors,
      );
      scannedObjects += 1;
    }
  }
  return { objects: objects.size, scannedObjects };
}

function isJsonSchemaFile(relative) {
  return /\.schema(?:\.example)?\.json$/u.test(relative);
}

export async function checkRepository({ repoRoot = REPO_ROOT, denyTerms = [], gitScope = 'none' } = {}) {
  const root = path.resolve(repoRoot);
  const errors = [];
  const warnings = [];
  const checks = [];
  if (!['none', 'staged', 'reachable', 'all'].includes(gitScope)) {
    throw new FoundationError('invalid-git-scope', 'gitScope 只能是 none、staged、reachable 或 all');
  }
  const rootStat = await statOrNull(root);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) {
    return {
      ok: false,
      command: 'repository-check',
      status: 'fail',
      target: root,
      errors: [{ code: 'invalid-repository-root', path: root }],
      warnings,
      checks,
    };
  }

  for (const [relative, type] of REQUIRED_REPOSITORY_ENTRIES) {
    const entry = await statOrNull(path.join(root, relative));
    const validType = type === 'file' ? entry?.isFile() : entry?.isDirectory();
    if (!validType || entry.isSymbolicLink()) errors.push({ code: 'invalid-repository-entry', path: relative, type });
    else checks.push({ code: 'repository-entry', path: relative, status: 'pass' });
  }

  const repositoryEntries = await collectRepositoryFiles(root);
  const files = repositoryEntries.filter((entry) => entry.type === 'file').map((entry) => entry.relative);
  let allowedSourceLink = null;
  if (await statOrNull(path.join(root, 'agent-foundation.json'))) {
    try {
      const projectManifest = await readProjectManifest(root);
      const hostIntegration = projectManifest.integrations.find((integration) => integration.capability === 'host');
      const hostAdapter = resolveHost(defaultAdapterRegistry, hostIntegration.adapterId);
      const sourceRuntime = resolveProjectSourceRuntime(hostAdapter, root, hostIntegration, root);
      if (sourceRuntime) {
        const inspection = await inspectProjectSourceLink(root, sourceRuntime);
        if (inspection.status === 'valid') {
          allowedSourceLink = path.relative(root, sourceRuntime.skillsRoot);
          checks.push({
            code: 'repository-source-link',
            path: allowedSourceLink.split(path.sep).join('/'),
            status: 'pass',
          });
        } else {
          errors.push({ code: 'repository-source-link-invalid', status: inspection.status });
        }
      }
    } catch (error) {
      errors.push({ code: error.code || 'invalid-repository-source-runtime', message: error.message });
    }
  }
  for (const entry of repositoryEntries.filter((item) => item.type === 'symlink')) {
    if (allowedSourceLink && entry.relative === allowedSourceLink) continue;
    errors.push({ code: 'repository-symlink', path: entry.relative });
  }

  for (const relative of files.filter((file) => file.endsWith('.json'))) {
    try {
      const document = await readJson(path.join(root, relative), relative);
      if (isJsonSchemaFile(relative)) {
        if (
          !document ||
          typeof document !== 'object' ||
          typeof document.$schema !== 'string' ||
          document.type !== 'object' ||
          !document.properties ||
          typeof document.properties !== 'object' ||
          !Array.isArray(document.required)
        ) {
          errors.push({ code: 'invalid-json-schema-structure', path: relative });
          continue;
        }
      }
      checks.push({ code: isJsonSchemaFile(relative) ? 'json-schema' : 'json', path: relative, status: 'pass' });
    } catch (error) {
      errors.push({ code: error.code || 'invalid-json', path: relative, message: error.message });
    }
  }

  for (const relative of files.filter((file) => /\.ya?ml$/u.test(file))) {
    const issues = validateYamlSubset(await readFile(path.join(root, relative), 'utf8'));
    if (issues.length) errors.push({ code: 'invalid-supported-yaml-subset', path: relative, issues });
    else checks.push({ code: 'yaml-subset', path: relative, status: 'pass' });
  }

  const markdownErrorCount = errors.length;
  for (const relative of files.filter((file) => file.endsWith('.md'))) {
    const markdown = await readFile(path.join(root, relative), 'utf8');
    for (const match of markdown.matchAll(/\[[^\]]*\]\(([^)]+)\)/gu)) {
      const raw = match[1].trim().replace(/^<|>$/gu, '');
      if (!raw || raw.startsWith('#') || /^[a-z][a-z0-9+.-]*:/iu.test(raw)) continue;
      const target = raw.split('#', 1)[0];
      if (!target) continue;
      const resolved = path.resolve(root, path.dirname(relative), target);
      try {
        relativeInside(root, resolved);
      } catch {
        errors.push({ code: 'markdown-link-outside-repository', path: relative, target });
        continue;
      }
      if (!existsSync(resolved)) errors.push({ code: 'markdown-link-missing', path: relative, target });
    }
  }
  checks.push({
    code: 'markdown-links',
    files: files.filter((file) => file.endsWith('.md')).length,
    status: errors.length === markdownErrorCount ? 'pass' : 'fail',
  });

  try {
    const skills = await discoverSkills({ repoRoot: root });
    for (const skill of skills) {
      const skillMarkdown = await readFile(path.join(root, 'skills', skill.name, 'SKILL.md'), 'utf8');
      if (!skillMarkdown.includes(MANAGED_UPDATE_DECLARATION)) {
        errors.push({ code: 'skill-managed-update-marker-missing', name: skill.name });
      } else {
        checks.push({ code: 'skill-managed-update', name: skill.name, status: 'pass' });
      }
      const evalRoot = path.join(root, 'skills', skill.name, 'evals');
      if (!(await statOrNull(evalRoot))?.isDirectory()) {
        warnings.push({ code: 'skill-evals-missing', name: skill.name });
        continue;
      }
      const rubric = await statOrNull(path.join(evalRoot, 'rubric.md'));
      const casesRoot = path.join(evalRoot, 'cases');
      const cases = (await statOrNull(casesRoot))?.isDirectory()
        ? (await readdir(casesRoot, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
        : [];
      if (!rubric?.isFile() || rubric.isSymbolicLink() || cases.length === 0) {
        errors.push({ code: 'invalid-skill-evals', name: skill.name });
      } else {
        checks.push({ code: 'skill', name: skill.name, evalCases: cases.length, status: 'pass' });
        const replay = await statOrNull(path.join(evalRoot, 'replay.json'));
        if (replay) {
          if (!replay.isFile() || replay.isSymbolicLink()) {
            errors.push({ code: 'invalid-skill-eval-replay', name: skill.name });
          } else {
            try {
              const report = await buildEvalRun({ skillRoot: path.join(root, 'skills', skill.name) });
              checks.push({
                code: 'skill-eval-replay',
                name: skill.name,
                evalCases: report.cases.length,
                result: report.summary.result,
                digest: report.integrity.payload_digest,
                status: report.summary.result === 'pass' ? 'pass' : 'fail',
              });
              if (report.summary.result !== 'pass') {
                errors.push({ code: 'skill-eval-replay-not-passing', name: skill.name, result: report.summary.result });
              }
            } catch (error) {
              errors.push({ code: 'invalid-skill-eval-replay', name: skill.name, message: error.message });
            }
          }
        }
      }
    }
    const distributionPath = path.join(root, 'distribution', 'manifest.yaml');
    const distributionStat = await statOrNull(distributionPath);
    if (!distributionStat) {
      warnings.push({ code: 'distribution-manifest-missing' });
    } else {
      const distribution = await readDistributionManifest(root, 'distribution/manifest.yaml');
      const mismatchStart = errors.length;
      for (const entry of distribution.manifest.skills) {
        const source = distribution.runtimeSkills.get(entry.name);
        if (source.digest !== entry.version.value) {
          errors.push({
            code: 'distribution-source-mismatch',
            name: entry.name,
            declared: entry.version.value,
            actual: source.digest,
          });
        }
      }
      checks.push({
        code: 'distribution-manifest',
        skills: distribution.manifest.skills.length,
        digest: distribution.digest,
        status: errors.length === mismatchStart ? 'pass' : 'fail',
      });
      const recommendations = await readSkillRecommendations(
        root,
        distribution,
        'distribution/recommendations.json',
      );
      if (recommendations.implicit) {
        errors.push({ code: 'skill-recommendations-missing' });
      }
      checks.push({
        code: 'skill-recommendations',
        path: recommendations.path,
        defaultProfile: recommendations.defaultProfile,
        profiles: recommendations.profiles.length,
        skills: recommendations.skills.length,
        status: recommendations.implicit ? 'fail' : 'pass',
      });
    }
  } catch (error) {
    errors.push({ code: error.code || 'invalid-skills', message: error.message, details: error.details });
  }

  const knowledge = await checkKnowledgeGovernance(root);
  errors.push(...knowledge.errors);
  warnings.push(...knowledge.warnings);
  checks.push(...knowledge.checks);

  const specflow = await checkSpecflowGovernance(root);
  errors.push(...specflow.errors);
  warnings.push(...specflow.warnings);
  checks.push(...specflow.checks);

  const normalizedTerms = [...new Set(denyTerms.map((term) => term.trim()).filter(Boolean))];
  const secretPatterns = genericSecretPatterns();
  const sensitiveErrorCount = errors.length;
  let scannedFiles = 0;
  let skippedLargeFiles = 0;
  let skippedBinaryFiles = 0;
  for (const relative of files) {
    scanSensitivePath(relative, { path: relative }, normalizedTerms, errors);
    const fileStat = await lstat(path.join(root, relative));
    if (fileStat.size > MAX_SCANNABLE_TEXT_BYTES) {
      skippedLargeFiles += 1;
      continue;
    }
    const buffer = await readFile(path.join(root, relative));
    if (!isScannableText(buffer)) {
      skippedBinaryFiles += 1;
      continue;
    }
    scanSensitiveText(buffer.toString('utf8'), { path: relative }, normalizedTerms, secretPatterns, errors);
    scannedFiles += 1;
  }
  checks.push({
    code: 'sensitive-content-scan',
    files: scannedFiles,
    skippedLargeFiles,
    skippedBinaryFiles,
    customTerms: normalizedTerms.length,
    status: errors.length === sensitiveErrorCount ? 'pass' : 'fail',
  });

  const dependencyDirection = await checkDependencyDirection(root);
  errors.push(...dependencyDirection.errors);
  checks.push({
    code: 'dependency-direction',
    files: dependencyDirection.scannedFiles,
    violations: dependencyDirection.errors.length,
    status: dependencyDirection.errors.length === 0 ? 'pass' : 'fail',
  });

  const canonicalArchiveScript = path.join(root, 'packages', 'harness', 'src', 'specflow', 'archive-receipt.mjs');
  const skillArchiveScript = path.join(root, 'skills', 'specflow', 'scripts', 'archive-receipt.mjs');
  const [canonicalArchiveStat, skillArchiveStat] = await Promise.all([
    statOrNull(canonicalArchiveScript),
    statOrNull(skillArchiveScript),
  ]);
  if (canonicalArchiveStat?.isFile() && skillArchiveStat?.isFile()) {
    const [canonicalContent, skillContent] = await Promise.all([
      readFile(canonicalArchiveScript, 'utf8'),
      readFile(skillArchiveScript, 'utf8'),
    ]);
    const synced = canonicalContent === skillContent;
    if (!synced) {
      errors.push({
        code: 'skill-script-sync-mismatch',
        canonical: 'packages/harness/src/specflow/archive-receipt.mjs',
        skillScript: 'skills/specflow/scripts/archive-receipt.mjs',
        message: '可分发自包含脚本与权威确定性实现内容不一致',
      });
    }
    checks.push({
      code: 'skill-script-sync',
      path: 'skills/specflow/scripts/archive-receipt.mjs',
      status: synced ? 'pass' : 'fail',
    });
  }

  if (gitScope !== 'none') {
    const gitErrorCount = errors.length;
    const git = await scanGitObjects(root, gitScope, normalizedTerms, secretPatterns, errors);
    checks.push({
      code: 'git-sensitive-content-scan',
      scope: gitScope,
      objects: git.objects,
      scannedObjects: git.scannedObjects,
      status: errors.length === gitErrorCount ? 'pass' : 'fail',
    });
  }

  return {
    ok: errors.length === 0,
    command: 'repository-check',
    status: errors.length ? 'fail' : warnings.length ? 'warn' : 'pass',
    target: root,
    errors,
    warnings,
    checks,
  };
}
