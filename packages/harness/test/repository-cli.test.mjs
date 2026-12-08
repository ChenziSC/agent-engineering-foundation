import assert from 'node:assert/strict';
import {
  lstat,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { checkRepository } from '../src/harness.mjs';
import { sealCheckpoint } from '../../../frameworks/checkpoint/scripts/checkpoint.mjs';
import {
  CLI,
  makeCheckableRepository,
  makeTemporaryRoot,
  runCli,
  runCommand,
  runGit,
  runPackedCli,
} from './helpers/harness-test-helpers.mjs';

test('CLI 暴露初始化、Doctor、Skill 列表和参数错误退出码', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');

  const packageVersion = JSON.parse(await readFile(path.resolve('package.json'), 'utf8')).version;
  const help = runCommand(process.execPath, [CLI, '--help']);
  assert.match(help.stdout, /^用法：init/u);
  const version = runCommand(process.execPath, [CLI, '--version']);
  assert.equal(version.stdout.trim(), `agent-foundation ${packageVersion}`);

  const initialized = runCli(['init', '--target', target]);
  assert.equal(initialized.status, 0, initialized.stderr);
  assert.equal(initialized.json.status, 'initialized');

  const initPlan = runCli(['init', 'plan', '--target', target]);
  assert.equal(initPlan.status, 0, initPlan.stderr);
  assert.equal(initPlan.json.action, 'none');

  const doctor = runCli(['doctor', '--target', target]);
  assert.equal(doctor.status, 0, doctor.stderr);
  assert.equal(doctor.json.status, 'pass');

  const knowledge = runCli(['knowledge', 'check', '--target', target]);
  assert.equal(knowledge.status, 0, knowledge.stderr);
  assert.equal(knowledge.json.status, 'pass');

  const context = runCli(['context', 'resolve', '--target', target]);
  assert.equal(context.status, 0, context.stderr);
  assert.equal(context.json.status, 'resolved');

  const listed = runCli(['skill', 'list']);
  assert.equal(listed.status, 0, listed.stderr);
  assert.ok(listed.json.skills.some((skill) => skill.name === 'specflow'));

  const recommended = runCli(['skill', 'recommend']);
  assert.equal(recommended.status, 0, recommended.stderr);
  assert.equal(recommended.json.defaultProfile, 'core');

  const fullPlan = runCli(['distribution', 'plan', '--profile', 'full', '--target', target]);
  assert.equal(fullPlan.status, 0, fullPlan.stderr);
  assert.equal(fullPlan.json.profile, 'full');
  assert.equal(fullPlan.json.profileSource, 'explicit');

  const unknownProfile = runCli(['distribution', 'plan', '--profile', 'missing', '--target', target]);
  assert.equal(unknownProfile.status, 1);
  assert.equal(unknownProfile.json.error.code, 'unknown-distribution-profile');

  const firstApplyWithoutSelection = runCli(['distribution', 'apply', '--target', target]);
  assert.equal(firstApplyWithoutSelection.status, 1);
  assert.equal(firstApplyWithoutSelection.json.error.code, 'skill-selection-required');

  const combinedPlan = runCli([
    'distribution',
    'plan',
    '--profile',
    'core',
    '--include-skill',
    'safe-change',
    '--include-skill',
    'design-to-code',
    '--target',
    target,
  ]);
  assert.equal(combinedPlan.status, 0, combinedPlan.stderr);
  assert.deepEqual(combinedPlan.json.includedSkills, ['design-to-code', 'safe-change']);

  const repository = runCli(['repository', 'check']);
  assert.equal(repository.status, 0, repository.stderr);
  assert.equal(repository.json.status, 'pass');

  const upgradeBeforeInstall = runCli(['upgrade', 'plan', '--target', target]);
  assert.equal(upgradeBeforeInstall.status, 1);
  assert.ok(upgradeBeforeInstall.json.conflicts.some(({ type }) => type === 'foundation-not-installed'));

  const distributed = runCli([
    'distribution',
    'apply',
    '--profile',
    'core',
    '--include-skill',
    'safe-change',
    '--include-skill',
    'design-to-code',
    '--target',
    target,
  ]);
  assert.equal(distributed.status, 0, distributed.stderr);
  assert.deepEqual(distributed.json.includedSkills, ['design-to-code', 'safe-change']);
  const statePath = path.join(target, '.agent-foundation', 'installed-skills.json');
  const oldState = JSON.parse(await readFile(statePath, 'utf8'));
  oldState.foundationVersion = '0.0.1';
  await writeFile(statePath, `${JSON.stringify(oldState, null, 2)}\n`);
  const upgradePlan = runCli(['upgrade', 'plan', '--target', target]);
  assert.equal(upgradePlan.status, 0, upgradePlan.stderr);
  assert.equal(upgradePlan.json.action, 'upgrade');
  const upgradeApply = runCli(['upgrade', 'apply', '--target', target]);
  assert.equal(upgradeApply.status, 0, upgradeApply.stderr);
  assert.equal(upgradeApply.json.status, 'upgraded');

  const invalid = runCli(['skill', 'install', '--target', target]);
  assert.equal(invalid.status, 2);
  assert.equal(invalid.json.error.code, 'invalid-arguments');

  const missingDenyFile = runCli(['repository', 'check', '--deny-file']);
  assert.equal(missingDenyFile.status, 2);
  assert.equal(missingDenyFile.json.error.code, 'invalid-arguments');
});

test('npm pack 产物可在源码仓外独立完成治理命令闭环', async () => {
  const root = await makeTemporaryRoot();
  const packRoot = path.join(root, 'pack');
  const toolRoot = path.join(root, 'tool');
  const target = path.join(root, 'adopted-project');
  const unrelatedCwd = path.join(root, 'unrelated-working-directory');
  await mkdir(packRoot);
  await mkdir(toolRoot);
  await mkdir(unrelatedCwd);
  await writeFile(path.join(toolRoot, 'package.json'), '{"private":true}\n');

  const packed = runCommand(
    'npm',
    ['pack', '--json', '--pack-destination', packRoot],
    { cwd: path.resolve('.') },
  );
  const packResult = JSON.parse(packed.stdout);
  assert.equal(packResult.length, 1);
  assert.equal(packResult[0].files.some(({ path: packedPath }) => /\/evals\//u.test(packedPath)), false);
  assert.equal(packResult[0].files.some(({ path: packedPath }) => /\/tests\//u.test(packedPath)), false);
  assert.ok(packResult[0].files.some(({ path: packedPath }) => packedPath === 'skills/specflow/scripts/archive-receipt.mjs'));
  assert.ok(packResult[0].files.some(({ path: packedPath }) => packedPath === 'distribution/recommendations.json'));
  const tarball = path.join(packRoot, packResult[0].filename);
  runCommand(
    'npm',
    ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball],
    { cwd: toolRoot },
  );

  const cliPath = path.join(toolRoot, 'node_modules', '.bin', 'agent-foundation');
  assert.equal((await lstat(cliPath)).isSymbolicLink(), true);
  const run = (args) => runPackedCli(cliPath, args, unrelatedCwd);

  const packageVersion = JSON.parse(await readFile(path.resolve('package.json'), 'utf8')).version;
  const packedHelp = runCommand(cliPath, ['--help'], { cwd: unrelatedCwd });
  assert.match(packedHelp.stdout, /^用法：init/u);
  const packedVersion = runCommand(cliPath, ['--version'], { cwd: unrelatedCwd });
  assert.equal(packedVersion.stdout.trim(), `agent-foundation ${packageVersion}`);

  const initialized = run(['init', '--target', target]);
  assert.equal(initialized.status, 0, initialized.stderr);
  assert.equal(initialized.json.status, 'initialized');

  const recommended = run(['skill', 'recommend']);
  assert.equal(recommended.status, 0, recommended.stderr);
  assert.equal(recommended.json.defaultProfile, 'core');
  assert.deepEqual(
    recommended.json.profiles.find(({ name }) => name === 'core').skills,
    ['specflow'],
  );
  assert.equal(recommended.json.firstApplyRequiresExplicitSelection, true);
  assert.match(
    recommended.json.skills.find(({ name }) => name === 'specflow').reason,
    /不是无条件依赖/u,
  );

  const fullPlan = run(['distribution', 'plan', '--profile', 'full', '--target', target]);
  assert.equal(fullPlan.status, 0, fullPlan.stderr);
  assert.equal(fullPlan.json.profile, 'full');
  assert.equal(fullPlan.json.items.length, recommended.json.skills.length);

  const rejected = run(['distribution', 'apply', '--target', target]);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.json.error.code, 'skill-selection-required');

  const distributed = run(['distribution', 'apply', '--profile', 'core', '--target', target]);
  assert.equal(distributed.status, 0, distributed.stderr);
  assert.equal(distributed.json.status, 'applied');
  assert.equal(distributed.json.profile, 'core');
  assert.equal(distributed.json.results.length, 1);
  assert.equal(distributed.json.foundationVersion, packageVersion);
  const installedState = JSON.parse(
    await readFile(path.join(target, '.agent-foundation', 'installed-skills.json'), 'utf8'),
  );
  assert.equal(installedState.foundationVersion, packageVersion);
  assert.equal(installedState.distributionProfile, 'core');
  assert.deepEqual(Object.keys(installedState.records), ['specflow']);

  const upgradePlan = run(['upgrade', 'plan', '--target', target]);
  assert.equal(upgradePlan.status, 0, upgradePlan.stderr);
  assert.equal(upgradePlan.json.action, 'noop');
  const upgradeApply = run(['upgrade', 'apply', '--target', target]);
  assert.equal(upgradeApply.status, 0, upgradeApply.stderr);
  assert.equal(upgradeApply.json.status, 'unchanged');

  for (const args of [
    ['doctor', '--target', target],
    ['knowledge', 'check', '--target', target],
    ['specflow', 'check', '--target', target],
    ['distribution', 'verify', '--target', target],
    ['context', 'resolve', '--target', target, '--paths', '.'],
  ]) {
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.ok, true);
  }
});

test('采用项目 Continuous CI 模板只调用固定版本 CLI 的只读治理命令', async () => {
  const template = await readFile(
    path.resolve('templates/ai-friendly-repository/ci/github-actions.yml'),
    'utf8',
  );
  assert.match(template, /AGENT_FOUNDATION_PACKAGE: "REPLACE_WITH_EXACT_PACKAGE_SPEC"/u);
  for (const command of [
    'agent-foundation doctor',
    'agent-foundation knowledge check',
    'agent-foundation specflow check',
    'agent-foundation distribution verify',
    'git diff --exit-code',
  ]) {
    assert.ok(template.includes(command), command);
  }
  assert.doesNotMatch(template, /agent-foundation (?:init|distribution apply|skill install|skill update)/u);
  assert.doesNotMatch(template, /\b(?:git commit|git push|npm publish|gh pr)\b/u);
});

test('采用项目 Delivery CI 模板只接受不可变 Git 候选并调用只读交付门禁', async () => {
  const template = await readFile(
    path.resolve('templates/ai-friendly-repository/ci/github-actions-delivery.yml'),
    'utf8',
  );
  assert.match(template, /AGENT_FOUNDATION_PACKAGE: "REPLACE_WITH_EXACT_PACKAGE_SPEC"/u);
  assert.match(template, /base_sha:/u);
  assert.match(template, /source_sha:/u);
  assert.match(template, /spec_id:/u);
  assert.match(template, /exemption:/u);
  assert.match(template, /required_check:/u);
  assert.match(template, /checks: read/u);
  assert.match(template, /test "\$\{#BASE_SHA\}" -eq 40/u);
  assert.match(template, /test "\$\{#SOURCE_SHA\}" -eq 40/u);
  assert.match(template, /association_args=\(--spec-id "\$SPEC_ID"\)/u);
  assert.match(template, /association_args=\(--exemption "\$EXEMPTION"\)/u);
  assert.match(template, /"\$\{association_args\[@\]\}" --phase delivery --required-check "\$REQUIRED_CHECK"/u);
  assert.doesNotMatch(template, /--delivery-provider|--repository/u);
  for (const command of [
    'agent-foundation doctor',
    'agent-foundation knowledge check',
    'agent-foundation specflow check',
    'agent-foundation distribution verify',
    'git diff --exit-code',
  ]) {
    assert.ok(template.includes(command), command);
  }
  assert.doesNotMatch(template, /agent-foundation (?:init|distribution apply|skill install|skill update)/u);
  assert.doesNotMatch(template, /\b(?:git commit|git push|npm publish|gh pr)\b/u);
});

test('CLI 暴露 Checkpoint、增量验证、Web、Design 与埋点确定性契约', async () => {
  const root = await makeTemporaryRoot();
  const digest = (character) => `sha256:${character.repeat(64)}`;
  const checkpointPath = path.join(root, 'checkpoint.json');
  await writeFile(checkpointPath, `${JSON.stringify(sealCheckpoint({
    schema_version: 1,
    run: { id: 'cli-run', task_type: 'synthetic', status: 'paused', current_stage_id: 'verify', updated_at: '2026-08-05T00:00:00Z' },
    stages: [{ id: 'verify', status: 'paused', replay_policy: 'idempotent', input_digest: digest('1'), exit_gate: { status: 'unknown', reasons: [] } }],
    events: [], decisions: [], external_refs: [],
  }), null, 2)}\n`);
  assert.equal(runCli(['checkpoint', 'check', '--file', checkpointPath]).status, 0);
  assert.equal(runCli(['checkpoint', 'resume', '--file', checkpointPath, '--input-digest', digest('1')]).json.action, 'continue');

  const matrixPath = path.join(root, 'change-validation.json');
  await writeFile(matrixPath, `${JSON.stringify({
    version: 1, change_id: 'cli-change', changed_paths: ['src/page.ts'],
    rules: [{ id: 'page', path_prefixes: ['src/'], required_checks: ['unit'], required_browser_scenarios: [], required_manual_gates: [] }],
    checks: [{ id: 'unit', command: 'npm test', status: 'passed', evidence_ref: 'local:test' }], browser_scenarios: [], manual_gates: [],
  }, null, 2)}\n`);
  assert.equal(runCli(['change-validation', 'check', '--file', matrixPath]).status, 0);

  const webPath = path.join(root, 'web.json');
  await writeFile(webPath, '{"version":1,"page_version":"synthetic-1","har":{"log":{"entries":[]}},"trace":null}\n');
  assert.equal(runCli(['web-evidence', 'summarize', '--file', webPath]).status, 0);
  assert.equal(runCli(['prefetch', 'check', '--file', path.resolve('frameworks/web-prefetch/prefetch-candidate.template.json')]).status, 0);
  assert.equal(runCli(['design', 'check', '--file', path.resolve('frameworks/design-to-code/design-contract.template.json')]).status, 0);
  assert.equal(runCli(['tracking', 'check', '--file', path.resolve('frameworks/tracking-governance/event-catalog.template.json')]).status, 0);
});

test('仓库检查支持私有词表且不在结果中回显词条', async () => {
  const passed = await checkRepository();
  assert.equal(passed.ok, true);

  const privateTerm = 'Agent 工程治理骨架';
  const blocked = await checkRepository({ denyTerms: [privateTerm] });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.errors.some((error) => error.code === 'denied-sensitive-term'));
  assert.equal(JSON.stringify(blocked).includes(privateTerm), false);
});

test('Repository Check 对缺少统一自动更新声明的新 Skill 失败关闭', async () => {
  const root = await makeTemporaryRoot();
  await makeCheckableRepository(root);
  const result = await checkRepository({ repoRoot: root });
  assert.ok(result.errors.some(({ code, name }) =>
    code === 'skill-managed-update-marker-missing' && name === 'demo-skill'));
});

test('敏感扫描覆盖无扩展名文件、路径、暂存区和 Git 历史且不回显命中内容', async () => {
  const root = await makeTemporaryRoot();
  await makeCheckableRepository(root);
  const syntheticSecret = `ghp_${'A'.repeat(36)}`;

  await writeFile(path.join(root, '.env'), `TOKEN=${syntheticSecret}\n`);
  const worktreeBlocked = await checkRepository({ repoRoot: root });
  assert.ok(worktreeBlocked.errors.some((error) => error.code === 'high-confidence-secret' && error.path === '.env'));
  assert.equal(JSON.stringify(worktreeBlocked).includes(syntheticSecret), false);
  await rm(path.join(root, '.env'));

  const privateTerm = 'synthetic-private-system';
  await writeFile(path.join(root, `${privateTerm}-notes`), `${privateTerm}\n`);
  const pathBlocked = await checkRepository({ repoRoot: root, denyTerms: [privateTerm] });
  assert.ok(pathBlocked.errors.some((error) => error.code === 'denied-sensitive-term-in-path'));
  assert.equal(JSON.stringify(pathBlocked).includes(privateTerm), false);
  await rm(path.join(root, `${privateTerm}-notes`));

  runGit(root, ['init']);
  runGit(root, ['config', 'user.name', 'Synthetic Tester']);
  runGit(root, ['config', 'user.email', 'synthetic@example.invalid']);
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'baseline']);

  await writeFile(path.join(root, 'history-note'), `${syntheticSecret}\n`);
  runGit(root, ['add', 'history-note']);
  const stagedBlocked = await checkRepository({ repoRoot: root, gitScope: 'staged' });
  assert.ok(stagedBlocked.errors.some((error) => error.code === 'high-confidence-secret' && error.gitScope));
  runGit(root, ['commit', '-m', 'add synthetic history evidence']);
  await rm(path.join(root, 'history-note'));
  runGit(root, ['add', '-u']);
  runGit(root, ['commit', '-m', 'remove synthetic history evidence']);

  const historyBlocked = await checkRepository({ repoRoot: root, gitScope: 'reachable' });
  assert.ok(historyBlocked.errors.some((error) => error.code === 'high-confidence-secret' && error.gitScope));
  assert.equal(JSON.stringify(historyBlocked).includes(syntheticSecret), false);
});
