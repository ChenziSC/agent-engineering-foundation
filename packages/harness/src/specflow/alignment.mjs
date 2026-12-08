#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function runGitSync(repositoryRoot, args) {
  return execFileSync('git', args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function tryReadGitFile(repositoryRoot, revision, filePath) {
  try {
    return execFileSync('git', ['show', `${revision}:${filePath}`], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort((left, right) => {
        const leftPoints = Array.from(left, (character) => character.codePointAt(0));
        const rightPoints = Array.from(right, (character) => character.codePointAt(0));
        for (let index = 0; index < Math.min(leftPoints.length, rightPoints.length); index += 1) {
          if (leftPoints[index] !== rightPoints[index]) return leftPoints[index] - rightPoints[index];
        }
        return leftPoints.length - rightPoints.length;
      })
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  throw new Error('JSON 值不受支持');
}

const SPEC_PATH_PATTERN = /^specs\/([^/]+)\/spec\.md$/u;
const PROCESS_MARKDOWN = new Set(['spec.md', 'plan.md', 'tasks.md']);
const PACKAGE_JSON_PATTERN = /(^|\/)package\.json$/u;
const BEHAVIOR_BEARING_SCRIPTS = new Set([
  'build',
  'start',
  'install',
  'preinstall',
  'postinstall',
  'prepare',
  'prepublish',
  'prepublishOnly',
  'prepack',
  'postpack',
  'publish',
  'postpublish',
]);

const REQUIRED_SECTION_GROUPS = [
  { id: 'intent', headings: ['Intent', '背景与目标', '目标'] },
  { id: 'behavior', headings: ['Behavior', '输出与行为契约', '行为契约'] },
  { id: 'boundaries', headings: ['Boundaries', '非目标', '边界与非目标'] },
  { id: 'acceptance', headings: ['Acceptance', '完成条件', '验收条件'] },
  { id: 'knowledge-impact', headings: ['Knowledge Impact', '知识影响'] },
];

function splitNonEmptyLines(value) {
  return value ? value.split(/\r?\n/u).filter(Boolean) : [];
}

export function isControlMarkdownPath(filePath) {
  const normalized = filePath.replace(/\\/gu, '/');
  return (
    /(^|\/)(?:AGENTS|SKILL)\.md$/u.test(normalized) ||
    /^\.(?:github|gitlab|ci)\//u.test(normalized) ||
    /^\.gitlab-ci\.ya?ml$/u.test(normalized)
  );
}

function isTestPath(filePath) {
  const normalized = filePath.replace(/\\/gu, '/');
  return (
    /(^|\/)(?:__tests__|test|tests|e2e)(\/|$)/u.test(normalized) ||
    /\.(?:test|spec)\.[^/]+$/u.test(normalized) ||
    /(^|\/)(?:test_[^/]+|[^/]+_test)\.(?:go|py|rs)$/u.test(normalized) ||
    /\.snap$/u.test(normalized)
  );
}

function isStylePath(filePath) {
  return /\.(?:css|less|sass|scss|styl)$/iu.test(filePath);
}

function isAssetPath(filePath) {
  return /\.(?:avif|gif|jpe?g|png|svg|webp|woff2?|ttf|otf|mp3|mp4|webm)$/iu.test(filePath);
}

function isGeneratedPath(filePath) {
  const normalized = filePath.replace(/\\/gu, '/');
  return (
    /(^|\/)(?:generated|__generated__)(\/|$)/u.test(normalized) ||
    /\.generated\.[^/]+$/u.test(normalized)
  );
}

export function isDeterministicNonBehaviorPath(filePath) {
  const normalized = filePath.replace(/\\/gu, '/');
  if (isTestPath(normalized) || isStylePath(normalized) || isAssetPath(normalized) || isGeneratedPath(normalized)) {
    return true;
  }
  return /\.(?:adoc|md|mdx|rst|txt)$/iu.test(normalized) && !isControlMarkdownPath(normalized);
}

export function isSafePackageScriptsOnlyChange(repositoryRoot, baseRef, sourceRef, filePath) {
  const normalized = filePath.replace(/\\/gu, '/');
  if (!PACKAGE_JSON_PATTERN.test(normalized)) return false;
  const beforeSource = tryReadGitFile(repositoryRoot, baseRef, normalized);
  const afterSource = tryReadGitFile(repositoryRoot, sourceRef, normalized);
  if (!beforeSource || !afterSource) return false;
  let before;
  let after;
  try {
    before = JSON.parse(beforeSource);
    after = JSON.parse(afterSource);
  } catch {
    return false;
  }
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return false;
  const { scripts: beforeScripts = {}, ...beforeRest } = before;
  const { scripts: afterScripts = {}, ...afterRest } = after;
  if (canonicalJson(beforeRest) !== canonicalJson(afterRest)) return false;
  if (!beforeScripts || !afterScripts || typeof beforeScripts !== 'object' || typeof afterScripts !== 'object') {
    return false;
  }
  const allKeys = [...new Set([...Object.keys(beforeScripts), ...Object.keys(afterScripts)])];
  const changedKeys = allKeys.filter((key) => beforeScripts[key] !== afterScripts[key]);
  return changedKeys.length > 0 && changedKeys.every((key) => !BEHAVIOR_BEARING_SCRIPTS.has(key));
}

function frontmatterBody(source) {
  if (typeof source !== 'string') return null;
  const normalized = source.replace(/\r\n/gu, '\n');
  if (!normalized.startsWith('---\n')) return null;
  const end = normalized.indexOf('\n---', 4);
  if (end < 0) return null;
  return normalized.slice(4, end);
}

function parseAlignmentValue(source) {
  return frontmatterBody(source)?.match(/^alignment:\s*(?<alignment>pending|complete)\s*$/mu)?.groups?.alignment || null;
}

function extractSectionBody(source, headings) {
  const normalized = source.replace(/\r\n/gu, '\n');
  for (const heading of headings) {
    const marker = `## ${heading}`;
    const regex = new RegExp(`^${marker.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\s*$`, 'mu');
    const match = regex.exec(normalized);
    if (!match) continue;
    const bodyStart = match.index + match[0].length;
    const rest = normalized.slice(bodyStart);
    const nextHeading = rest.search(/\n##\s+/u);
    const body = (nextHeading < 0 ? rest : rest.slice(0, nextHeading)).trim();
    if (body) return { heading, body };
  }
  return null;
}

function isMeaningfulDetail(value) {
  return Boolean(value && value.trim() && !/<[^>]+>/u.test(value));
}

function parseImpactLine(body, labels) {
  const pattern = new RegExp(
    `^-\\s*(?:${labels.join('|')})[:：]\\s*(?<action>none|create|update|retire)\\s*[—-]\\s*(?<details>.+)$`,
    'imu',
  );
  const match = body.match(pattern);
  return match?.groups ? { action: match.groups.action.toLowerCase(), details: match.groups.details.trim() } : null;
}

function isFinalAlignmentAllowedPath(filePath, slug) {
  const normalized = filePath.replace(/\\/gu, '/');
  if (isTestPath(normalized)) return false;
  if (
    normalized.startsWith(`specs/${slug}/`) ||
    normalized.startsWith('knowledge/') ||
    /(^|\/)AGENTS\.md$/u.test(normalized)
  ) {
    return true;
  }
  return isDeterministicNonBehaviorPath(normalized);
}

export async function checkSpecflowAlignment(
  target,
  { baseRef = 'HEAD~1', sourceRef = 'HEAD', requireFinalCommit = true } = {},
) {
  const repositoryRoot = path.resolve(target);
  const errors = [];
  const warnings = [];

  let sourceHead;
  let mergeBase;
  let changedFiles;
  try {
    if (sourceRef === 'HEAD') {
      const dirty = runGitSync(repositoryRoot, ['status', '--porcelain']);
      if (dirty) {
        return {
          ok: false,
          command: 'specflow-alignment-check',
          status: 'fail',
          mode: 'dirty-worktree',
          target: repositoryRoot,
          baseRef,
          sourceRef,
          changedFiles: [],
          spec: null,
          errors: [{ code: 'alignment-dirty-worktree', message: '轻量对齐检查只针对干净提交执行，请先处理未提交变更' }],
          warnings,
        };
      }
    }
    sourceHead = runGitSync(repositoryRoot, ['rev-parse', sourceRef]);
    mergeBase = runGitSync(repositoryRoot, ['merge-base', baseRef, sourceHead]);
    changedFiles = [
      ...new Set(splitNonEmptyLines(runGitSync(repositoryRoot, ['diff', '--name-only', '--diff-filter=ACMRD', mergeBase, sourceHead]))),
    ].sort((left, right) => left.localeCompare(right));
  } catch (error) {
    return {
      ok: false,
      command: 'specflow-alignment-check',
      status: 'fail',
      mode: 'error',
      target: repositoryRoot,
      baseRef,
      sourceRef,
      changedFiles: [],
      spec: null,
      errors: [{ code: 'alignment-git-error', message: error.message }],
      warnings,
    };
  }

  const changedSpecPaths = changedFiles.filter((filePath) => SPEC_PATH_PATTERN.test(filePath));
  const deterministicOnly =
    changedFiles.length > 0 &&
    changedSpecPaths.length === 0 &&
    !changedFiles.some((filePath) => filePath.startsWith('specs/')) &&
    changedFiles.every(
      (filePath) =>
        isDeterministicNonBehaviorPath(filePath) ||
        isSafePackageScriptsOnlyChange(repositoryRoot, mergeBase, sourceHead, filePath),
    );

  if (changedFiles.length === 0 || deterministicOnly) {
    return {
      ok: true,
      command: 'specflow-alignment-check',
      status: 'pass',
      mode: changedFiles.length === 0 ? 'no-change' : 'deterministic-non-behavior',
      target: repositoryRoot,
      baseRef,
      sourceRevision: sourceHead,
      changedFiles,
      spec: null,
      errors,
      warnings,
    };
  }

  if (changedSpecPaths.length !== 1) {
    errors.push({
      code: changedSpecPaths.length === 0 ? 'alignment-spec-missing' : 'alignment-multiple-specs',
      message:
        changedSpecPaths.length === 0
          ? '行为变更必须在最终差异中包含一份主 specs/<slug>/spec.md'
          : `单次轻量对齐交付只能包含一份主 spec.md，当前命中：${changedSpecPaths.join(', ')}`,
      paths: changedSpecPaths,
    });
    return {
      ok: false,
      command: 'specflow-alignment-check',
      status: 'fail',
      mode: 'alignment',
      target: repositoryRoot,
      baseRef,
      sourceRevision: sourceHead,
      changedFiles,
      spec: null,
      errors,
      warnings,
    };
  }

  const specPath = changedSpecPaths[0];
  const slug = specPath.match(SPEC_PATH_PATTERN)[1];
  const specContent = tryReadGitFile(repositoryRoot, sourceHead, specPath);
  if (!specContent) {
    errors.push({ code: 'alignment-spec-missing', slug, path: specPath, message: '目标提交中不存在主 spec.md' });
  } else {
    const treeFiles = splitNonEmptyLines(runGitSync(repositoryRoot, ['ls-tree', '-r', '--name-only', sourceHead, `specs/${slug}`]));
    const directMarkdown = treeFiles.filter((filePath) => {
      const relative = filePath.slice(`specs/${slug}/`.length);
      return relative && !relative.includes('/') && relative.endsWith('.md');
    });
    const unsupportedMarkdown = directMarkdown.filter((filePath) => !PROCESS_MARKDOWN.has(filePath.split('/').at(-1)));
    if (directMarkdown.length > PROCESS_MARKDOWN.size || unsupportedMarkdown.length > 0) {
      errors.push({
        code: 'alignment-markdown-limit-exceeded',
        slug,
        files: directMarkdown,
        message: '轻量对齐模式下需求目录直接流程 Markdown 仅允许 spec.md、plan.md、tasks.md',
      });
    }

    const alignment = parseAlignmentValue(specContent);
    if (!alignment) {
      errors.push({ code: 'alignment-missing', slug, message: 'Spec frontmatter 缺少合法的 alignment: pending|complete' });
    } else if (alignment !== 'complete') {
      errors.push({ code: 'alignment-pending', slug, message: 'Spec alignment 仍为 pending，请完成最终对齐后再校验' });
    }

    const sections = new Map();
    for (const group of REQUIRED_SECTION_GROUPS) {
      const found = extractSectionBody(specContent, group.headings);
      if (!found) {
        errors.push({
          code: 'alignment-section-missing',
          slug,
          section: group.id,
          acceptedHeadings: group.headings,
          message: `Spec 缺少非空必需章节：${group.headings.join(' / ')}`,
        });
      } else {
        sections.set(group.id, found.body);
      }
    }

    const acceptanceBody = sections.get('acceptance') || '';
    const acMatches = [...acceptanceBody.matchAll(/^- (?:\[[ xX]\]\s+)?(?:\*\*)?(AC-\d{3})(?:\*\*)?[:：]?\s+(.+)$/gmu)];
    if (acMatches.length === 0) {
      errors.push({ code: 'alignment-acceptance-missing', slug, message: 'Acceptance 至少需要一条 AC-001 格式的验收条件' });
    }
    for (let index = 0; index < acMatches.length; index += 1) {
      const current = acMatches[index];
      const nextIndex = acMatches[index + 1]?.index ?? acceptanceBody.length;
      const block = acceptanceBody.slice(current.index, nextIndex);
      if (!/^\s*(?:-\s*)?(?:Verify|验证)[:：]\s*\S.+$/mu.test(block)) {
        errors.push({
          code: 'alignment-acceptance-verify-missing',
          slug,
          acId: current[1],
          message: `${current[1]} 缺少非空 Verify / 验证说明`,
        });
      }
    }

    const impactBody = sections.get('knowledge-impact') || '';
    const localImpact = parseImpactLine(impactBody, ['Local', 'Technical', '仓内知识', '技术知识']);
    if (!localImpact || !isMeaningfulDetail(localImpact.details)) {
      errors.push({
        code: 'alignment-knowledge-impact-invalid',
        slug,
        message: 'Knowledge Impact 必须声明 Local/Technical: none|create|update|retire 及原因',
      });
    } else if (localImpact.action !== 'none') {
      const referencedPaths = [...localImpact.details.matchAll(/`(knowledge\/[^`]+\.md)`/gu)].map((match) => match[1]);
      if (referencedPaths.length === 0 || referencedPaths.some((filePath) => !changedFiles.includes(filePath))) {
        errors.push({
          code: 'alignment-local-knowledge-unresolved',
          slug,
          paths: referencedPaths,
          message: '仓内 Knowledge Impact 非 none 时，必须列出并在本次差异中实际修改对应 knowledge/*.md',
        });
      }
    }

    const externalImpact = parseImpactLine(impactBody, ['External', 'Business', '外部知识', '业务知识']);
    if (externalImpact) {
      if (!isMeaningfulDetail(externalImpact.details)) {
        errors.push({
          code: 'alignment-knowledge-impact-invalid',
          slug,
          message: '外部 Knowledge Impact 必须提供有效原因或引用',
        });
      } else if (externalImpact.action !== 'none' && !/(?:https?:\/\/\S+|ref:\S+)/iu.test(externalImpact.details)) {
        errors.push({
          code: 'alignment-external-knowledge-unresolved',
          slug,
          message: '外部 Knowledge Impact 非 none 时，必须提供外部链接或 ref: 引用',
        });
      }
    }

    if (requireFinalCommit) {
      let parentRev = null;
      try {
        parentRev = runGitSync(repositoryRoot, ['rev-parse', `${sourceHead}^`]);
      } catch {
        errors.push({ code: 'alignment-head-invalid', slug, message: '无法读取最终对齐提交的父提交' });
      }
      if (parentRev) {
        const previousContent = tryReadGitFile(repositoryRoot, parentRev, specPath);
        const previousAlignment = parseAlignmentValue(previousContent);
        const headFiles = splitNonEmptyLines(
          runGitSync(repositoryRoot, ['diff-tree', '--no-commit-id', '--name-only', '-r', sourceHead]),
        );
        const invalidFiles = headFiles.filter((filePath) => !isFinalAlignmentAllowedPath(filePath, slug));
        if (
          previousAlignment !== 'pending' ||
          alignment !== 'complete' ||
          !headFiles.includes(specPath) ||
          invalidFiles.length > 0
        ) {
          errors.push({
            code: 'alignment-head-invalid',
            slug,
            invalidFiles,
            message: '最终对齐提交必须把 alignment 从 pending 改为 complete，且不得夹带行为代码或测试改动',
          });
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    command: 'specflow-alignment-check',
    status: errors.length === 0 ? 'pass' : 'fail',
    mode: 'alignment',
    target: repositoryRoot,
    baseRef,
    sourceRevision: sourceHead,
    changedFiles,
    spec: { slug, path: specPath },
    errors,
    warnings,
  };
}

function parseCliArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--help' || token === '-h') return { help: true };
    if (token === '--no-final-commit') {
      options.noFinalCommit = true;
      continue;
    }
    if (!token.startsWith('--')) throw new Error(`未知参数：${token}`);
    const key = token.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) throw new Error(`缺少 --${key} 参数值`);
    options[key] = next;
    index += 1;
  }
  return { help: false, options };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2));
    if (parsed.help) {
      process.stdout.write(
        '用法：node alignment-check.mjs [--target <project-root>] [--base <base-ref>] [--source <source-ref>] [--no-final-commit]\n',
      );
    } else {
      const target = parsed.options.target || process.cwd();
      const result = await checkSpecflowAlignment(target, {
        baseRef: parsed.options.base || 'HEAD~1',
        sourceRef: parsed.options.source || 'HEAD',
        requireFinalCommit: parsed.options.noFinalCommit !== true,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (!result.ok) process.exitCode = 1;
    }
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code: 'invalid-arguments', message: error.message } }, null, 2)}\n`);
    process.exitCode = 2;
  }
}
