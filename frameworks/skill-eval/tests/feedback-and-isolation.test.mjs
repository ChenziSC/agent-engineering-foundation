import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { triageFeedbackRecords } from '../scripts/feedback-triage.mjs';
import { checkSourceIsolationPolicy, initSourceIsolationPolicy } from '../scripts/source-isolation.mjs';

const CLI = path.resolve('packages/harness/bin/agent-foundation.mjs');

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

test('Feedback Triage 按三路根因确定性分流，归一化空白并以最小聚簇数与人工正解门禁 actionable（含 CLI）', async (t) => {
  const payload = {
    version: 1,
    min_cluster_count: 2,
    records: [
      {
        id: 'fb-01',
        category: ' unverified-conclusion ',
        target: ' safe-change ',
        verified_correction: '结论前必须附带实际命令执行观察。',
      },
      {
        id: 'fb-02',
        category: 'unverified-conclusion',
        target: 'safe-change',
        verified_correction: null,
      },
      {
        id: 'fb-03',
        category: 'missing-knowledge',
        target: 'knowledge/payments.md',
        verified_correction: null,
      },
      {
        id: 'fb-04',
        category: 'missing-knowledge',
        target: 'knowledge/payments.md',
        verified_correction: null,
      },
      {
        id: 'fb-05',
        category: 'tool-failure',
        target: 'cli/network',
        verified_correction: '修复重试逻辑。',
      },
    ],
  };
  const report = triageFeedbackRecords(payload);

  assert.equal(report.ok, true);
  assert.equal(report.status, 'actionable');
  assert.equal(report.summary.skill, 2);
  assert.equal(report.summary.knowledge, 2);
  assert.equal(report.summary.engineering, 1);
  assert.equal(report.summary.actionableClusters, 1);

  const skillCluster = report.clusters.find((c) => c.route === 'skill');
  assert.equal(skillCluster.actionable, true);
  assert.equal(skillCluster.recommended_action, 'update-skill-and-add-eval-case');

  const knowledgeCluster = report.clusters.find((c) => c.route === 'knowledge');
  assert.equal(knowledgeCluster.eligible, true);
  assert.equal(knowledgeCluster.actionable, false);
  assert.equal(knowledgeCluster.blocked_reason, 'missing-verified-correction');

  const engCluster = report.clusters.find((c) => c.route === 'engineering');
  assert.equal(engCluster.actionable, false);
  assert.equal(engCluster.blocked_reason, 'below-min-cluster-count');

  const tmpDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-foundation-triage-cli-')));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const feedbackFile = path.join(tmpDir, 'feedback.json');
  await writeFile(feedbackFile, JSON.stringify(payload, null, 2));
  const cliRun = spawnSync(process.execPath, [CLI, 'eval', 'triage', '--file', feedbackFile], { encoding: 'utf8' });
  assert.equal(cliRun.status, 0);
  assert.equal(JSON.parse(cliRun.stdout).summary.actionableClusters, 1);
});

test('Source Isolation 锁定开发分支与基线提交，阻断切换分支、禁读引用与未批准外部来源', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-foundation-source-iso-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'test@example.invalid']);
  git(root, ['config', 'user.name', 'Test Maintainer']);
  await writeFile(path.join(root, 'README.md'), '# Demo\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'chore: init']);

  git(root, ['checkout', '-b', 'reference-solution']);
  await writeFile(path.join(root, 'solution.txt'), 'secret answer\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'feat: reference']);
  git(root, ['checkout', 'main']);
  git(root, ['checkout', '-b', 'eval/candidate-run']);
  await writeFile(path.join(root, '.eval-seed'), 'seed\n');
  git(root, ['add', '.eval-seed']);
  git(root, ['commit', '-m', 'chore: eval seed']);

  const initResult = initSourceIsolationPolicy(root, { allowedArtifacts: ['https://example.invalid/prd/1'] });
  assert.equal(initResult.ok, true);
  assert.equal(initResult.policy.lockedBranch, 'eval/candidate-run');
  assert.ok(initResult.policy.forbiddenRefs.includes('refs/heads/reference-solution'));
  const referenceSha = git(root, ['rev-parse', 'reference-solution']);
  assert.ok(initResult.policy.forbiddenCommits.includes(referenceSha));

  await writeFile(path.join(root, 'impl.txt'), 'clean room\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'feat: clean room']);
  const passResult = checkSourceIsolationPolicy(root, initResult.policy, {
    citedArtifacts: ['README.md', 'src/range..spec.mjs', 'https://example.invalid/prd/1'],
    inspectedRefs: ['eval/candidate-run'],
  });
  assert.equal(passResult.ok, true);
  assert.equal(passResult.status, 'pass');

  const blockedResult = checkSourceIsolationPolicy(root, initResult.policy, {
    citedArtifacts: [`${referenceSha.slice(0, 8)}:solution.txt`, 'https://example.invalid/unapproved'],
    inspectedRefs: [referenceSha.slice(0, 10), 'stash@{0}'],
  });
  assert.equal(blockedResult.ok, false);
  assert.equal(blockedResult.status, 'blocked');
  const codes = new Set(blockedResult.errors.map((e) => e.code));
  assert.ok(codes.has('source-isolation-forbidden-ref-inspected'));
  assert.ok(codes.has('source-isolation-forbidden-artifact'));
  assert.ok(codes.has('source-isolation-unapproved-external-artifact'));

  git(root, ['checkout', 'reference-solution']);
  const drifted = checkSourceIsolationPolicy(root, initResult.policy);
  assert.equal(drifted.ok, false);
  assert.ok(drifted.errors.some((e) => e.code === 'source-isolation-branch-drifted'));
  assert.ok(drifted.errors.some((e) => e.code === 'source-isolation-baseline-drifted'));

  // CLI 入口闭环验证与禁读分支 merge 拦截
  git(root, ['checkout', 'eval/candidate-run']);
  const policyPath = path.join(root, '.tmp-policy.json');
  const cliInit = spawnSync(process.execPath, [CLI, 'eval', 'source-isolation', 'init', '--target', root], { encoding: 'utf8' });
  assert.equal(cliInit.status, 0);
  await writeFile(policyPath, cliInit.stdout);
  const cliCheck = spawnSync(
    process.execPath,
    [CLI, 'eval', 'source-isolation', 'check', '--target', root, '--policy', policyPath, '--artifact', 'README.md'],
    { encoding: 'utf8' },
  );
  assert.equal(cliCheck.status, 0);
  assert.equal(JSON.parse(cliCheck.stdout).ok, true);

  git(root, ['merge', '--no-ff', 'reference-solution', '-m', 'merge: forbidden ref']);
  const mergedBlocked = checkSourceIsolationPolicy(root, initResult.policy);
  assert.equal(mergedBlocked.ok, false);
  assert.ok(mergedBlocked.errors.some((e) => e.code === 'source-isolation-forbidden-commit-merged'));
});
