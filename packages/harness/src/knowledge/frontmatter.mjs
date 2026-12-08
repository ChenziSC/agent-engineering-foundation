import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { assertNoSymlinkSegments, relativeInside, statOrNull } from '../shared/filesystem.mjs';
import { parseSupportedYaml } from '../shared/structured-document.mjs';
import { posixProjectPath } from '../shared/constants.mjs';

function globToRegExp(pattern) {
  const normalized = posixProjectPath(pattern);
  let regex = '^';
  let index = 0;
  while (index < normalized.length) {
    const char = normalized[index];
    if (char === '*' && normalized[index + 1] === '*') {
      if (normalized[index + 2] === '/') {
        regex += '(?:.*/)?';
        index += 3;
      } else {
        regex += '.*';
        index += 2;
      }
      continue;
    }
    if (char === '*') {
      regex += '[^/]*';
      index += 1;
      continue;
    }
    if (char === '?') {
      regex += '[^/]';
      index += 1;
      continue;
    }
    regex += char.replace(/[.+^${}()|[\]\\]/gu, '\\$&');
    index += 1;
  }
  regex += '$';
  return new RegExp(regex, 'u');
}

function globStaticPrefix(pattern) {
  const segments = posixProjectPath(pattern).split('/');
  const prefix = [];
  for (const segment of segments) {
    if (/[*?]/u.test(segment)) break;
    prefix.push(segment);
  }
  return prefix.join('/');
}

export function matchGlobPattern(pattern, targetPath) {
  const normalizedTarget = posixProjectPath(targetPath);
  if (!normalizedTarget || normalizedTarget === '.') return true;
  const regex = globToRegExp(pattern);
  if (regex.test(normalizedTarget) || regex.test(`${normalizedTarget}/index`)) return true;
  const prefix = globStaticPrefix(pattern);
  if (prefix && (prefix === normalizedTarget || prefix.startsWith(`${normalizedTarget}/`))) {
    return true;
  }
  return false;
}

function isSafeGlobPattern(pattern) {
  if (typeof pattern !== 'string' || !pattern.trim()) return false;
  if (path.isAbsolute(pattern) || pattern.includes('\\')) return false;
  const segments = pattern.split('/');
  return !segments.includes('..');
}

function extractYamlFrontmatter(markdown) {
  if (!markdown.startsWith('---\n') && !markdown.startsWith('---\r\n')) return null;
  const normalized = markdown.replace(/\r\n/gu, '\n');
  const end = normalized.indexOf('\n---', 4);
  if (end < 0) return null;
  return normalized.slice(4, end);
}

async function collectKnowledgeMarkdownFiles(projectRoot, knowledgeRoot, current, files, errors) {
  const entries = await readdir(current, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(current, entry.name);
    const rel = relativeInside(projectRoot, full).split(path.sep).join('/');
    if (entry.isSymbolicLink()) {
      errors.push({ code: 'unsafe-symlink', path: rel, message: 'Knowledge 目录内不允许 Symlink' });
      continue;
    }
    if (entry.isDirectory()) {
      await collectKnowledgeMarkdownFiles(projectRoot, knowledgeRoot, full, files, errors);
    } else if (entry.isFile() && entry.name.endsWith('.md') && !(current === knowledgeRoot && entry.name === 'README.md')) {
      files.push({ full, relative: rel });
    }
  }
}

export async function discoverFrontmatterKnowledge(projectRoot, knowledgeDirRelative = 'knowledge') {
  const knowledgeRoot = path.resolve(projectRoot, knowledgeDirRelative);
  const stat = await statOrNull(knowledgeRoot);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) {
    return { entries: [], errors: [], hasFrontmatterFiles: false };
  }
  await assertNoSymlinkSegments(projectRoot, knowledgeRoot);
  const files = [];
  const errors = [];
  await collectKnowledgeMarkdownFiles(projectRoot, knowledgeRoot, knowledgeRoot, files, errors);

  const entries = [];
  let hasFrontmatterFiles = false;
  for (const file of files) {
    const content = await readFile(file.full, 'utf8');
    const rawFrontmatter = extractYamlFrontmatter(content);
    if (rawFrontmatter === null) continue;
    hasFrontmatterFiles = true;
    let parsed;
    try {
      parsed = parseSupportedYaml(rawFrontmatter);
    } catch (error) {
      errors.push({ code: 'invalid-knowledge-frontmatter', path: file.relative, message: error.message });
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      errors.push({ code: 'invalid-knowledge-frontmatter', path: file.relative, message: 'Frontmatter 必须是对象' });
      continue;
    }
    if (parsed.owner !== undefined && (typeof parsed.owner !== 'string' || !parsed.owner.trim())) {
      errors.push({ code: 'invalid-knowledge-frontmatter', path: file.relative, message: 'owner 必须是非空字符串' });
      continue;
    }
    if (
      parsed.globs !== undefined &&
      (!Array.isArray(parsed.globs) || parsed.globs.length === 0 || parsed.globs.some((item) => !isSafeGlobPattern(item)))
    ) {
      errors.push({
        code: 'invalid-knowledge-frontmatter-globs',
        path: file.relative,
        message: 'globs 必须是非空的安全相对路径模式数组',
      });
      continue;
    }
    if (Array.isArray(parsed.globs) && parsed.globs.length > 0) {
      const relativeToKnowledge = path.relative(knowledgeRoot, file.full).split(path.sep).join('/');
      const id = relativeToKnowledge.replace(/\.md$/u, '').replace(/[^a-zA-Z0-9_-]+/gu, '-').toLowerCase();
      entries.push({
        id,
        path: file.relative,
        relativeToKnowledge,
        owner: parsed.owner || null,
        globs: parsed.globs.map(posixProjectPath),
      });
    }
  }
  return { entries, errors, hasFrontmatterFiles };
}
