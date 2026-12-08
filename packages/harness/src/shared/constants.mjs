import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FoundationError } from './errors.mjs';
import { collectFiles, relativeInside, statOrNull } from './filesystem.mjs';
import { readJson } from './structured-document.mjs';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
export const STARTER_ROOT = path.join(REPO_ROOT, 'starter', 'minimal');
export const STATE_RELATIVE_PATH = path.join('.agent-foundation', 'installed-skills.json');
export const UPDATE_GUARD_RELATIVE_PATH = path.join('.agent-foundation', 'update-guard.mjs');
export const UPDATE_GUARD_SOURCE_RELATIVE_PATH = path.join('packages', 'harness', 'src', 'runtime', 'update-guard.mjs');
export const MANAGED_UPDATE_MARKER = '<!-- foundation-managed-auto-update:v1 -->';
export const MANAGED_UPDATE_DECLARATION = `${MANAGED_UPDATE_MARKER}
执行领域步骤前，若项目根存在 \`.agent-foundation/update-guard.mjs\`，先运行 \`node .agent-foundation/update-guard.mjs --target <项目根>\`；返回 \`updated\` 时重读本文件，\`degraded\` 时报告原因码并继续使用当前版本。生产者 Source Link 不安装该 Guard。`;
export const REQUIRED_STARTER_FILES = [
  'AGENTS.md',
  'agent-foundation.json',
  path.join('specs', 'README.md'),
  path.join('knowledge', 'README.md'),
];
export const REQUIRED_REPOSITORY_ENTRIES = new Map([
  ['AGENTS.md', 'file'],
  ['README.md', 'file'],
  ['package.json', 'file'],
  ['docs', 'directory'],
  ['knowledge', 'directory'],
  ['specs', 'directory'],
  ['frameworks', 'directory'],
  ['skills', 'directory'],
  ['templates', 'directory'],
  ['blueprints', 'directory'],
  ['starter', 'directory'],
  ['packages', 'directory'],
  ['adapters', 'directory'],
  ['distribution', 'directory'],
]);
export const REPOSITORY_IGNORED_DIRECTORIES = new Set(['.git', 'node_modules']);
export const MAX_GIT_COMMAND_OUTPUT_BYTES = 128 * 1024 * 1024;
export const DEFAULT_CONTEXT_POLICY = Object.freeze({
  perSpecFullTextBytes: 32 * 1024,
  totalFullTextBytes: 64 * 1024,
  maxIndexEntriesPerArtifact: 256,
  maxRuleFileBytes: 32 * 1024,
});

export function assertSimpleName(name, label = '名称') {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(name)) {
    throw new FoundationError('invalid-name', `${label}必须使用小写字母、数字和连字符`, { name });
  }
}

export async function collectRepositoryFiles(root) {
  const files = [];
  async function visit(current, relative) {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.isDirectory() && REPOSITORY_IGNORED_DIRECTORIES.has(entry.name)) continue;
      const absolute = path.join(current, entry.name);
      const childRelative = relative ? path.join(relative, entry.name) : entry.name;
      if (entry.isSymbolicLink()) {
        files.push({ relative: childRelative, type: 'symlink' });
      } else if (entry.isDirectory()) {
        await visit(absolute, childRelative);
      } else if (entry.isFile()) {
        files.push({ relative: childRelative, type: 'file' });
      }
    }
  }
  await visit(root, '');
  return files;
}

export function parseFrontmatter(markdown, source) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/u);
  if (!match) throw new FoundationError('invalid-skill', 'SKILL.md 缺少有效 Frontmatter', { source });
  const values = {};
  for (const line of match[1].split(/\r?\n/u)) {
    const field = line.match(/^([a-zA-Z][a-zA-Z0-9_-]*):\s*(.*)$/u);
    if (!field) continue;
    values[field[1]] = field[2].replace(/^['"]|['"]$/gu, '').trim();
  }
  if (!values.name || !values.description) {
    throw new FoundationError('invalid-skill', 'SKILL.md Frontmatter 必须包含 name 和 description', { source });
  }
  return values;
}

export async function validateMarkdownLinks(skillRoot, includedFiles) {
  const missing = [];
  const files = includedFiles || await collectFiles(skillRoot);
  const included = includedFiles
    ? new Set(includedFiles.map((relative) => relative.split(path.sep).join('/')))
    : null;
  for (const relative of files) {
    if (!relative.endsWith('.md')) continue;
    const markdown = await readFile(path.join(skillRoot, relative), 'utf8');
    for (const match of markdown.matchAll(/\[[^\]]*\]\(([^)]+)\)/gu)) {
      const raw = match[1].trim().replace(/^<|>$/gu, '');
      if (!raw || raw.startsWith('#') || /^[a-z][a-z0-9+.-]*:/iu.test(raw)) continue;
      const target = raw.split('#', 1)[0];
      if (!target) continue;
      const resolved = path.resolve(skillRoot, path.dirname(relative), target);
      try {
        relativeInside(skillRoot, resolved);
      } catch {
        missing.push({ from: relative, target, reason: 'outside-skill' });
        continue;
      }
      if (!existsSync(resolved)) {
        missing.push({ from: relative, target, reason: 'missing' });
        continue;
      }
      if (included) {
        const targetRelative = path.relative(skillRoot, resolved).split(path.sep).join('/');
        if (!included.has(targetRelative)) missing.push({ from: relative, target, reason: 'not-distributed' });
      }
    }
  }
  return missing;
}

export function stringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0);
}

export function validKnowledgeProjectionMarker(value) {
  const allowedKeys = new Set(['spec_id', 'action', 'reviewed_at', 'decision_digest']);
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !Object.keys(value).some((key) => !allowedKeys.has(key)) &&
    typeof value.spec_id === 'string' &&
    /^[a-z0-9][a-z0-9-]{0,127}$/u.test(value.spec_id) &&
    ['create', 'update', 'still-valid', 'supersede', 'retire'].includes(value.action) &&
    typeof value.reviewed_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/u.test(value.reviewed_at) &&
    typeof value.decision_digest === 'string' &&
    /^sha256:[a-f0-9]{64}$/u.test(value.decision_digest)
  );
}

export function normalizedIndexVersion(document) {
  return document?.schemaVersion ?? document?.version;
}

export function pathsOverlap(left, right) {
  const normalize = (value) => value.replace(/^\.\//u, '').replace(/\\/gu, '/').replace(/\/$/u, '');
  const a = normalize(left);
  const b = normalize(right);
  if (a === '.' || b === '.' || a === '' || b === '') return true;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function posixProjectPath(value) {
  return value.split(path.sep).join('/').replace(/^\.\//u, '').replace(/\/$/u, '');
}

export function duplicateStrings(values) {
  const seen = new Set();
  const duplicates = new Set();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return [...duplicates].sort((left, right) => left.localeCompare(right));
}

export async function findIndexFile(directory, basename) {
  for (const extension of ['json', 'yaml', 'yml']) {
    const candidate = path.join(directory, `${basename}.${extension}`);
    const entry = await statOrNull(candidate);
    if (entry?.isFile() && !entry.isSymbolicLink()) return candidate;
  }
  return null;
}

export function safeProjectPath(projectRoot, relative, label) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)) {
    throw new FoundationError('unsafe-governance-path', `${label} 必须是项目内相对路径`, { path: relative });
  }
  const absolute = path.resolve(projectRoot, relative);
  relativeInside(projectRoot, absolute);
  return absolute;
}

export async function ensureDirectories(root, directory, createdDirectories) {
  const relative = relativeInside(root, directory);
  let current = path.resolve(root);
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const currentStat = await statOrNull(current);
    if (currentStat?.isSymbolicLink()) {
      throw new FoundationError('unsafe-symlink', '写入路径包含 Symlink', { path: current });
    }
    if (currentStat && !currentStat.isDirectory()) {
      throw new FoundationError('path-conflict', '预期目录的位置已经存在文件', { path: current });
    }
    if (!currentStat) {
      await mkdir(current);
      createdDirectories.push(current);
    }
  }
}

export async function digestFile(filePath) {
  return `sha256:${createHash('sha256').update(await readFile(filePath)).digest('hex')}`;
}

export async function readFoundationVersion(repoRoot = REPO_ROOT) {
  const packageJson = await readJson(path.join(repoRoot, 'package.json'), 'Foundation Package');
  if (typeof packageJson.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(packageJson.version)) {
    throw new FoundationError('invalid-foundation-version', 'Foundation Package 必须声明有效版本');
  }
  return packageJson.version;
}

export function parseComparableSemver(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/u);
  if (!match) return null;
  return {
    core: match.slice(1, 4).map((part) => BigInt(part)),
    prerelease: match[4] === undefined ? null : match[4].split('.'),
  };
}

export function comparePrereleaseIdentifiers(left, right) {
  if (left === right) return 0;
  const leftNumeric = /^\d+$/u.test(left);
  const rightNumeric = /^\d+$/u.test(right);
  if (leftNumeric && rightNumeric) {
    const leftValue = BigInt(left);
    const rightValue = BigInt(right);
    return leftValue < rightValue ? -1 : 1;
  }
  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  return left < right ? -1 : 1;
}

export function compareSemver(left, right) {
  const parsedLeft = parseComparableSemver(left);
  const parsedRight = parseComparableSemver(right);
  if (!parsedLeft || !parsedRight) return null;
  for (let index = 0; index < parsedLeft.core.length; index += 1) {
    if (parsedLeft.core[index] === parsedRight.core[index]) continue;
    return parsedLeft.core[index] < parsedRight.core[index] ? -1 : 1;
  }
  if (parsedLeft.prerelease === null || parsedRight.prerelease === null) {
    if (parsedLeft.prerelease === parsedRight.prerelease) return 0;
    return parsedLeft.prerelease === null ? 1 : -1;
  }
  const length = Math.max(parsedLeft.prerelease.length, parsedRight.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = parsedLeft.prerelease[index];
    const rightIdentifier = parsedRight.prerelease[index];
    if (leftIdentifier === undefined || rightIdentifier === undefined) {
      if (leftIdentifier === rightIdentifier) return 0;
      return leftIdentifier === undefined ? -1 : 1;
    }
    const comparison = comparePrereleaseIdentifiers(leftIdentifier, rightIdentifier);
    if (comparison !== 0) return comparison;
  }
  return 0;
}

export function assertExactObjectKeys(value, expected, label, code = 'invalid-contract') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new FoundationError(code, `${label}必须是对象`);
  }
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new FoundationError(code, `${label}字段与契约不一致`, { actual, expected: wanted });
  }
  return value;
}
