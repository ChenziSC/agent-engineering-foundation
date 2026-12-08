import assert from 'node:assert/strict';
import {
  copyFile,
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
} from './helpers/harness-test-helpers.mjs';

test('CLI 暴露初始化、Doctor、Skill 列表和参数错误退出码', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');

  const packageVersion = JSON.parse(await readFile(path.resolve('package.json'), 'utf8')).version;
  const help = runCommand(process.execPath, [CLI, '--help']);
  assert.match(help.stdout, /^用法：init/u);
  assert.doesNotMatch(help.stdout, /\b(?:distribution|upgrade)\b/u);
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

  const checkedSkill = runCli(['skill', 'check', '--name', 'specflow']);
  assert.equal(checkedSkill.status, 0, checkedSkill.stderr);
  assert.equal(checkedSkill.json.name, 'specflow');

  const repository = runCli(['repository', 'check']);
  assert.equal(repository.status, 0, repository.stderr);
  assert.equal(repository.json.status, 'pass');

  const invalid = runCli(['distribution', 'plan', '--target', target]);
  assert.equal(invalid.status, 2);
  assert.equal(invalid.json.error.code, 'invalid-arguments');

  const missingDenyFile = runCli(['repository', 'check', '--deny-file']);
  assert.equal(missingDenyFile.status, 2);
  assert.equal(missingDenyFile.json.error.code, 'invalid-arguments');
});

test('外部项目拷入零依赖单文件脚本后可在源码仓外独立执行校验', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'standalone-external-repo');
  await mkdir(path.join(target, 'scripts'), { recursive: true });
  const alignmentScript = path.join(target, 'scripts', 'alignment-check.mjs');
  const componentScript = path.join(target, 'scripts', 'validate-registry.mjs');
  await copyFile(path.resolve('skills/specflow/scripts/alignment-check.mjs'), alignmentScript);
  await copyFile(path.resolve('skills/project-component-governance/scripts/validate-registry.mjs'), componentScript);

  runGit(target, ['init']);
  runGit(target, ['config', 'user.name', 'Synthetic Tester']);
  runGit(target, ['config', 'user.email', 'synthetic@example.invalid']);
  await writeFile(path.join(target, 'README.md'), '# External Project\n');
  runGit(target, ['add', '.']);
  runGit(target, ['commit', '-m', 'init']);
  const baseSha = runGit(target, ['rev-parse', 'HEAD']).stdout.trim();

  await writeFile(path.join(target, 'README.md'), '# External Project Updated\n');
  runGit(target, ['add', 'README.md']);
  runGit(target, ['commit', '-m', 'docs: update readme']);
  const alignOut = runCommand(process.execPath, [alignmentScript, '--target', target, '--base', baseSha]);
  assert.equal(JSON.parse(alignOut.stdout).ok, true);

  const helpOut = runCommand(process.execPath, [componentScript, '--help']);
  assert.match(helpOut.stdout, /validate-registry\.mjs/u);
});

test('采用项目 Continuous CI 模板只调用目标仓自持脚本且零外部包安装', async () => {
  const template = await readFile(
    path.resolve('templates/ai-friendly-repository/ci/github-actions.yml'),
    'utf8',
  );
  assert.ok(template.includes('node scripts/alignment-check.mjs'));
  assert.ok(template.includes('git diff --exit-code'));
  assert.doesNotMatch(template, /npm install|npm exec|agent-engineering-foundation|distribution verify/u);
  assert.doesNotMatch(template, /\b(?:git commit|git push|npm publish|gh pr)\b/u);
});

test('采用项目 Delivery CI 模板只接受不可变 Git 候选且零外部包安装', async () => {
  const template = await readFile(
    path.resolve('templates/ai-friendly-repository/ci/github-actions-delivery.yml'),
    'utf8',
  );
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
  assert.ok(template.includes('git diff --exit-code'));
  assert.doesNotMatch(template, /--delivery-provider|--repository/u);
  assert.doesNotMatch(template, /npm install|npm exec|agent-engineering-foundation|distribution verify/u);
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

test('Repository Check 接受不带专有自动更新声明的开放格式 Skill，并拦截无效 Frontmatter', async () => {
  const root = await makeTemporaryRoot();
  await makeCheckableRepository(root);
  const cleanResult = await checkRepository({ repoRoot: root });
  assert.equal(
    cleanResult.errors.some(({ code }) => code === 'invalid-skill' || code === 'skill-managed-update-marker-missing'),
    false,
    JSON.stringify(cleanResult.errors),
  );
  assert.ok(cleanResult.checks.some(({ code, name, status }) => code === 'skill' && name === 'demo-skill' && status === 'pass'));

  await writeFile(path.join(root, 'skills', 'demo-skill', 'SKILL.md'), '# Missing frontmatter\n');
  const invalidResult = await checkRepository({ repoRoot: root });
  assert.equal(invalidResult.ok, false);
  assert.ok(invalidResult.errors.some(({ code }) => code === 'invalid-skill'));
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
