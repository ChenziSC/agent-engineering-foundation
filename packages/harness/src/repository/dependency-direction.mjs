import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { statOrNull } from '../shared/filesystem.mjs';

const CHECKED_LAYERS = ['packages', 'adapters', 'frameworks'];
const JS_EXTENSIONS = new Set(['.mjs', '.js', '.cjs']);
const IGNORED_DIRS = new Set(['.git', 'node_modules']);

const STATIC_FROM_PREFIX_RE = /(?:^|[;\n])\s*(?:import|export)\b[^;]*?\bfrom\s*$/u;
const STATIC_SIDE_EFFECT_PREFIX_RE = /(?:^|[;\n])\s*import\s+$/u;
const DYNAMIC_CALL_PREFIX_RE = /(?:^|[^.\w$])(?:import|require)\s*\(\s*$/u;

async function collectJsFiles(root, current, results) {
  const entries = await readdir(current, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
    const full = path.join(current, entry.name);
    if (entry.isDirectory()) {
      await collectJsFiles(root, full, results);
    } else if (entry.isFile() && JS_EXTENSIONS.has(path.extname(entry.name))) {
      results.push(full);
    }
  }
}

function tokenizeWithoutComments(source) {
  const tokens = [];
  let code = '';
  let i = 0;
  const len = source.length;
  const flushCode = () => {
    if (code) {
      tokens.push({ type: 'code', value: code });
      code = '';
    }
  };
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "'" || ch === '"') {
      flushCode();
      const quote = ch;
      let literal = '';
      i += 1;
      while (i < len) {
        const current = source[i];
        if (current === '\\' && i + 1 < len) {
          literal += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (current === quote) break;
        literal += current;
      }
      tokens.push({ type: 'string', value: literal });
      continue;
    }
    if (ch === '`') {
      flushCode();
      let literal = '';
      i += 1;
      while (i < len) {
        const current = source[i];
        if (current === '\\' && i + 1 < len) {
          literal += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (current === '`') break;
        literal += current;
      }
      tokens.push({ type: 'template', value: literal });
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      code += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          break;
        }
        code += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    code += ch;
    i += 1;
  }
  flushCode();
  return tokens;
}

function extractSpecifiers(source) {
  const tokens = tokenizeWithoutComments(source);
  const specifiers = [];
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    const previous = tokens[index - 1];
    if (token.type !== 'string' || previous.type !== 'code') continue;
    if (
      STATIC_FROM_PREFIX_RE.test(previous.value) ||
      STATIC_SIDE_EFFECT_PREFIX_RE.test(previous.value) ||
      DYNAMIC_CALL_PREFIX_RE.test(previous.value)
    ) {
      specifiers.push(token.value);
    }
  }
  return specifiers;
}

function targetsSkillsLayer(root, filePath, specifier) {
  if (specifier.startsWith('.')) {
    const resolved = path.resolve(path.dirname(filePath), specifier);
    const relative = path.relative(root, resolved).split(path.sep).join('/');
    return relative === 'skills' || relative.startsWith('skills/');
  }
  return /(?:^|\/)skills\//u.test(specifier);
}

export async function checkDependencyDirection(repoRoot) {
  const root = path.resolve(repoRoot);
  const files = [];
  for (const layer of CHECKED_LAYERS) {
    const layerRoot = path.join(root, layer);
    const stat = await statOrNull(layerRoot);
    if (stat?.isDirectory() && !stat.isSymbolicLink()) {
      await collectJsFiles(root, layerRoot, files);
    }
  }

  const errors = [];
  for (const filePath of files) {
    const source = await readFile(filePath, 'utf8');
    const relative = path.relative(root, filePath).split(path.sep).join('/');
    for (const specifier of extractSpecifiers(source)) {
      if (targetsSkillsLayer(root, filePath, specifier)) {
        errors.push({
          code: 'forbidden-reverse-dependency',
          path: relative,
          specifier,
          message: 'packages/、adapters/、frameworks/ 不得反向导入 skills/ 目录内的实现',
        });
      }
    }
  }

  return {
    scannedFiles: files.length,
    errors,
  };
}
