import { execFileSync } from 'node:child_process';
import path from 'node:path';

function runGit(repoRoot, args) {
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function splitLines(value) {
  return value ? value.split(/\r?\n/u).filter(Boolean) : [];
}

function normalizeArtifact(value) {
  return value.trim().replace(/\\/gu, '/');
}

function isGitAncestor(repoRoot, ancestor, descendant) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
      cwd: repoRoot,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

export function initSourceIsolationPolicy(target, { allowedArtifacts = [] } = {}) {
  const repoRoot = path.resolve(target);
  const lockedBranch = runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!lockedBranch || lockedBranch === 'HEAD') {
    throw new Error('启用来源隔离门禁前必须先切到明确的独立开发分支，不支持 detached HEAD');
  }
  const lockedHead = runGit(repoRoot, ['rev-parse', 'HEAD']);
  const currentFullRef = `refs/heads/${lockedBranch}`;
  const refRows = splitLines(
    runGit(repoRoot, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes', 'refs/tags']),
  ).map((line) => {
    const [refName, objectId] = line.split(' ');
    return { refName, objectId };
  });
  const forbiddenEntries = refRows
    .filter(({ refName }) => refName !== currentFullRef)
    .sort((left, right) => left.refName.localeCompare(right.refName));
  const forbiddenRefs = forbiddenEntries.map(({ refName }) => refName);
  const forbiddenCommits = [
    ...new Set(
      forbiddenEntries
        .map(({ objectId }) => objectId)
        .filter((sha) => sha && !isGitAncestor(repoRoot, sha, lockedHead)),
    ),
  ].sort((left, right) => left.localeCompare(right));
  const stashes = splitLines(runGit(repoRoot, ['stash', 'list', '--format=%gd']));

  return {
    ok: true,
    command: 'eval-source-isolation-init',
    status: 'initialized',
    notice: '该策略属于 Git 工作流审计门禁，而非操作系统级文件读取沙箱；强隔离场景应使用不含禁读引用的独立副本。',
    policy: {
      schemaVersion: 1,
      lockedBranch,
      lockedHead,
      forbiddenRefs,
      forbiddenCommits,
      forbiddenStashes: stashes,
      allowedArtifacts: [...new Set(allowedArtifacts.map(normalizeArtifact).filter(Boolean))].sort(),
    },
  };
}

function matchesForbiddenRef(candidate, forbiddenSet, forbiddenCommits = []) {
  const normalized = candidate.trim();
  if (!normalized) return false;
  if (forbiddenSet.has(normalized)) return true;
  for (const fullRef of forbiddenSet) {
    const shortRef = fullRef.replace(/^refs\/(?:heads|remotes|tags)\//u, '');
    if (normalized === shortRef || normalized.startsWith(`${shortRef}:`) || normalized.startsWith(`${fullRef}:`)) {
      return true;
    }
  }
  const shaHead = normalized.split(':')[0];
  if (/^[0-9a-f]{7,40}$/iu.test(shaHead)) {
    const lower = shaHead.toLowerCase();
    if (forbiddenCommits.some((commit) => commit.toLowerCase().startsWith(lower))) {
      return true;
    }
  }
  return false;
}

function isSafeWorkspaceRelativePath(repoRoot, artifact) {
  if (
    /^[a-z][a-z0-9+.-]*:/iu.test(artifact) ||
    path.isAbsolute(artifact) ||
    artifact.split('/').includes('..')
  ) {
    return false;
  }
  const resolved = path.resolve(repoRoot, artifact);
  const rel = path.relative(repoRoot, resolved);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function checkSourceIsolationPolicy(
  target,
  policy,
  { citedArtifacts = [], inspectedRefs = [] } = {},
) {
  const repoRoot = path.resolve(target);
  if (!policy || typeof policy !== 'object' || policy.schemaVersion !== 1 || !policy.lockedBranch || !policy.lockedHead) {
    throw new Error('来源隔离策略对象无效');
  }
  const errors = [];
  const currentBranch = runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const currentHead = runGit(repoRoot, ['rev-parse', 'HEAD']);
  if (currentBranch !== policy.lockedBranch) {
    errors.push({
      code: 'source-isolation-branch-drifted',
      expected: policy.lockedBranch,
      actual: currentBranch,
      message: '当前分支已偏离来源隔离锁定的开发分支',
    });
  }

  if (!isGitAncestor(repoRoot, policy.lockedHead, currentHead)) {
    errors.push({
      code: 'source-isolation-baseline-drifted',
      lockedHead: policy.lockedHead,
      currentHead,
      message: '当前提交不再继承来源隔离锁定的初始基线提交',
    });
  }

  const forbiddenSet = new Set(Array.isArray(policy.forbiddenRefs) ? policy.forbiddenRefs : []);
  const forbiddenCommits = Array.isArray(policy.forbiddenCommits) ? policy.forbiddenCommits : [];
  const allowedSet = new Set(Array.isArray(policy.allowedArtifacts) ? policy.allowedArtifacts.map(normalizeArtifact) : []);

  for (const commit of forbiddenCommits) {
    if (isGitAncestor(repoRoot, commit, currentHead)) {
      errors.push({
        code: 'source-isolation-forbidden-commit-merged',
        commit,
        message: '当前提交历史已合入来源隔离策略禁止读取的提交',
      });
    }
  }

  for (const ref of inspectedRefs) {
    if (typeof ref !== 'string') continue;
    if (/^stash@\{\d+\}$/u.test(ref.trim()) || matchesForbiddenRef(ref, forbiddenSet, forbiddenCommits)) {
      errors.push({
        code: 'source-isolation-forbidden-ref-inspected',
        ref,
        message: '检测到检查了来源隔离策略禁止读取的 Git 引用或 stash',
      });
    }
  }

  for (const rawArtifact of citedArtifacts) {
    if (typeof rawArtifact !== 'string' || !rawArtifact.trim()) continue;
    const artifact = normalizeArtifact(rawArtifact);
    if (allowedSet.has(artifact)) continue;
    if (/^stash@\{\d+\}/u.test(artifact) || matchesForbiddenRef(artifact, forbiddenSet, forbiddenCommits)) {
      errors.push({
        code: 'source-isolation-forbidden-artifact',
        artifact,
        message: '引用的来源命中禁读 Git 引用或 stash',
      });
      continue;
    }
    if (!isSafeWorkspaceRelativePath(repoRoot, artifact)) {
      errors.push({
        code: 'source-isolation-unapproved-external-artifact',
        artifact,
        message: '引用的工作区外来源未在策略 allowedArtifacts 白名单中声明',
      });
    }
  }

  return {
    ok: errors.length === 0,
    command: 'eval-source-isolation-check',
    status: errors.length === 0 ? 'pass' : 'blocked',
    target: repoRoot,
    lockedBranch: policy.lockedBranch,
    lockedHead: policy.lockedHead,
    currentBranch,
    currentHead,
    errors,
  };
}
