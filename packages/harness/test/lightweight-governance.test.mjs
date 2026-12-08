import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  checkChangeGate,
  checkKnowledgeGovernance,
  checkSpecflowAlignment,
  doctorProject,
  initProject,
  resolveProjectContext,
} from '../src/harness.mjs';

const CLI = path.resolve('packages/harness/bin/agent-foundation.mjs');

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function createGitRepo(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-foundation-light-gov-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'test@example.invalid']);
  git(root, ['config', 'user.name', 'Test Maintainer']);
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'synthetic-app', version: '1.0.0', scripts: { build: 'echo build', lint: 'echo lint' } }, null, 2) + '\n',
  );
  await writeFile(path.join(root, 'AGENTS.md'), '# 项目规则\n');
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'src', 'index.mjs'), 'export const value = 1;\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'chore: initial commit']);
  return { root, baseSha: git(root, ['rev-parse', 'HEAD']) };
}

function buildValidLightSpec({ alignment = 'pending', verifyLine = '  - Verify: node --test src/index.test.mjs 通过', localImpact = '- Local: none — 局部实现修复，不改变长期架构。', externalImpact = '' } = {}) {
  return [
    '---',
    `alignment: ${alignment}`,
    '---',
    '',
    '# 合成示例需求',
    '',
    '## Intent',
    '',
    '调整示例计算函数输出，验证轻量对齐门禁。',
    '',
    '## Behavior',
    '',
    '- value 返回 2。',
    '',
    '## Boundaries',
    '',
    '- 仅改动 src/index.mjs，不改变外部接口签名。',
    '',
    '## Acceptance',
    '',
    '- AC-001: value 导出值为 2。',
    verifyLine,
    '',
    '## Knowledge Impact',
    '',
    localImpact,
    externalImpact,
    '',
  ].filter((line) => line !== undefined).join('\n');
}

test('轻量对齐门禁放行确定性非行为改动与非构建 package.json scripts，阻断控制文档与构建脚本', async (t) => {
  const { root, baseSha } = await createGitRepo(t);

  // 1. 普通文档 + 测试 + 样式 + 非构建 scripts
  await mkdir(path.join(root, 'docs'), { recursive: true });
  await writeFile(path.join(root, 'docs', 'notes.md'), '# Notes\n');
  await writeFile(path.join(root, 'src', 'index.test.mjs'), 'export const ok = true;\n');
  await writeFile(path.join(root, 'src', 'styles.css'), 'body { margin: 0; }\n');
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'synthetic-app', version: '1.0.0', scripts: { build: 'echo build', lint: 'echo lint-v2', format: 'echo fmt' } }, null, 2) + '\n',
  );
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'chore: non-behavior updates']);

  const okResult = await checkSpecflowAlignment(root, { baseRef: baseSha });
  assert.equal(okResult.ok, true);
  assert.equal(okResult.mode, 'deterministic-non-behavior');

  // 2. 修改构建脚本（build）不豁免
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'synthetic-app', version: '1.0.0', scripts: { build: 'echo build-v2', lint: 'echo lint-v2', format: 'echo fmt' } }, null, 2) + '\n',
  );
  git(root, ['add', 'package.json']);
  git(root, ['commit', '-m', 'chore: change build script']);
  const buildBlocked = await checkSpecflowAlignment(root, { baseRef: baseSha });
  assert.equal(buildBlocked.ok, false);
  assert.ok(buildBlocked.errors.some((e) => e.code === 'alignment-spec-missing'));

  // 3. 修改 AGENTS.md（控制类 Markdown）不豁免
  const cleanBase = git(root, ['rev-parse', 'HEAD']);
  await writeFile(path.join(root, 'AGENTS.md'), '# 项目规则\n\n- 新增规则\n');
  git(root, ['add', 'AGENTS.md']);
  git(root, ['commit', '-m', 'docs: update agents']);
  const agentsBlocked = await checkSpecflowAlignment(root, { baseRef: cleanBase });
  assert.equal(agentsBlocked.ok, false);
  assert.ok(agentsBlocked.errors.some((e) => e.code === 'alignment-spec-missing'));
});

test('轻量对齐门禁完整验证 pending->complete 最终对齐提交、Knowledge Impact、三文档上限与 CLI', async (t) => {
  const { root, baseSha } = await createGitRepo(t);
  const specDir = path.join(root, 'specs', '2026-12-03-demo');
  await mkdir(specDir, { recursive: true });
  await mkdir(path.join(root, 'knowledge'), { recursive: true });

  // 行为提交：代码 + pending Spec
  await writeFile(path.join(root, 'src', 'index.mjs'), 'export const value = 2;\n');
  await writeFile(
    path.join(specDir, 'spec.md'),
    buildValidLightSpec({
      alignment: 'pending',
      localImpact: '- Local: create — 补充 `knowledge/calc.md` 记录稳定边界。',
      externalImpact: '- External: update — 同步外部知识 ref:kb-42。',
    }),
  );
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'feat: update value']);

  // 仍为 pending 时失败
  const pendingResult = await checkSpecflowAlignment(root, { baseRef: baseSha });
  assert.equal(pendingResult.ok, false);
  assert.ok(pendingResult.errors.some((e) => e.code === 'alignment-pending'));
  assert.ok(pendingResult.errors.some((e) => e.code === 'alignment-local-knowledge-unresolved'));

  // 最终纯文档对齐提交：改 complete + 补齐 knowledge/calc.md（同时验证 CRLF 兼容）
  await writeFile(path.join(root, 'knowledge', 'calc.md'), '# Calc\n\n稳定约束。\n');
  await writeFile(
    path.join(specDir, 'spec.md'),
    buildValidLightSpec({
      alignment: 'complete',
      localImpact: '- Local: create — 补充 `knowledge/calc.md` 记录稳定边界。',
      externalImpact: '- External: update — 同步外部知识 ref:kb-42。',
    }).replace(/\n/gu, '\r\n'),
  );
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'docs: finalize alignment']);

  const passed = await checkSpecflowAlignment(root, { baseRef: baseSha });
  assert.equal(passed.ok, true);
  assert.equal(passed.mode, 'alignment');
  assert.equal(passed.spec.slug, '2026-12-03-demo');

  // CLI 入口也通过
  const cliRun = spawnSync(process.execPath, [CLI, 'specflow', 'alignment', 'check', '--target', root, '--base', baseSha], {
    encoding: 'utf8',
  });
  assert.equal(cliRun.status, 0);
  assert.equal(JSON.parse(cliRun.stdout).ok, true);

  // 违例 1：多出第 4 份直接流程 Markdown + 缺少 Verify + 夹带代码在最终提交
  await writeFile(path.join(specDir, 'extra-notes.md'), '# extra\n');
  await writeFile(path.join(root, 'src', 'index.mjs'), 'export const value = 3;\n');
  await writeFile(
    path.join(specDir, 'spec.md'),
    buildValidLightSpec({
      alignment: 'complete',
      verifyLine: '',
      localImpact: '- Local: none — 无变更。',
      externalImpact: '- External: update — 缺少链接或引用',
    }),
  );
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'chore: bad final commit']);
  const failed = await checkSpecflowAlignment(root, { baseRef: baseSha });
  assert.equal(failed.ok, false);
  const codes = new Set(failed.errors.map((e) => e.code));
  assert.ok(codes.has('alignment-markdown-limit-exceeded'));
  assert.ok(codes.has('alignment-acceptance-verify-missing'));
  assert.ok(codes.has('alignment-external-knowledge-unresolved'));
  assert.ok(codes.has('alignment-head-invalid'));
});

test('Change Gate 收紧 docs-only 排除控制类 Markdown 并支持 scripts-only 语义豁免', async (t) => {
  const { root } = await createGitRepo(t);
  const baseSha = git(root, ['rev-parse', 'HEAD']);

  // 修改 AGENTS.md 不能通过 docs-only
  await writeFile(path.join(root, 'AGENTS.md'), '# 项目规则\n\n- 变更\n');
  git(root, ['add', 'AGENTS.md']);
  git(root, ['commit', '-m', 'docs: edit agents']);
  const agentsGate = await checkChangeGate(root, {
    baseRevision: baseSha,
    sourceRevision: 'HEAD',
    exemption: 'docs-only',
    phase: 'work',
  });
  assert.equal(agentsGate.ok, false);
  assert.ok(agentsGate.errors.some((e) => e.code === 'change-gate-exemption-scope-mismatch'));

  // 仅修改非构建 scripts 通过 scripts-only
  const base2 = git(root, ['rev-parse', 'HEAD']);
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'synthetic-app', version: '1.0.0', scripts: { build: 'echo build', lint: 'echo lint-next' } }, null, 2) + '\n',
  );
  git(root, ['add', 'package.json']);
  git(root, ['commit', '-m', 'chore: lint script']);
  const scriptsOk = await checkChangeGate(root, {
    baseRevision: base2,
    sourceRevision: 'HEAD',
    exemption: 'scripts-only',
    phase: 'work',
  });
  assert.equal(scriptsOk.ok, true);

  // 修改 dependencies 阻断 scripts-only
  const base3 = git(root, ['rev-parse', 'HEAD']);
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'synthetic-app', version: '1.0.0', scripts: { build: 'echo build', lint: 'echo lint-next' }, dependencies: { demo: '1.0.0' } }, null, 2) + '\n',
  );
  git(root, ['add', 'package.json']);
  git(root, ['commit', '-m', 'chore: add dep']);
  const scriptsBlocked = await checkChangeGate(root, {
    baseRevision: base3,
    sourceRevision: 'HEAD',
    exemption: 'scripts-only',
    phase: 'work',
  });
  assert.equal(scriptsBlocked.ok, false);
  assert.ok(scriptsBlocked.errors.some((e) => e.code === 'change-gate-exemption-scope-mismatch'));
});

test('Knowledge 支持去中心化 frontmatter globs 轻路由并阻断越界模式', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-foundation-frontmatter-kb-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'AGENTS.md'), '# 项目规则\n');
  await mkdir(path.join(root, 'knowledge'), { recursive: true });
  await mkdir(path.join(root, 'src', 'payments'), { recursive: true });
  await mkdir(path.join(root, 'src', 'orders'), { recursive: true });
  await writeFile(
    path.join(root, 'knowledge', 'payments.md'),
    [
      '---',
      'owner: "payments-team"',
      'globs:',
      '  - "src/payments/**"',
      '---',
      '',
      '# 支付域约束',
      '',
      '金额统一使用最小货币单位整数。',
      '',
    ].join('\n'),
  );

  const check = await checkKnowledgeGovernance(root);
  assert.equal(check.ok, true);
  assert.equal(check.mode, 'frontmatter-globs');

  const resolved = await resolveProjectContext(root, { paths: ['src/payments/refund.mjs'] });
  assert.equal(resolved.ok, true);
  assert.deepEqual(
    resolved.knowledge.map((item) => item.path),
    ['knowledge/payments.md'],
  );
  assert.ok(resolved.loadPlan.includes('knowledge/payments.md'));

  const unrelated = await resolveProjectContext(root, { paths: ['src/orders/create.mjs'] });
  assert.equal(unrelated.ok, true);
  assert.deepEqual(unrelated.knowledge, []);

  // 非法越界 glob 失败关闭
  await writeFile(
    path.join(root, 'knowledge', 'bad.md'),
    '---\nowner: "team"\nglobs:\n  - "../outside/**"\n---\n\n# Bad\n',
  );
  const badCheck = await checkKnowledgeGovernance(root);
  assert.equal(badCheck.ok, false);
  assert.ok(badCheck.errors.some((e) => e.code === 'invalid-knowledge-frontmatter-globs'));
});

test('Doctor 检查规则体量 85% 预警、废弃引用扫描与 .gitignore 忽略但仍跟踪的受管副本', async (t) => {
  const { root } = await createGitRepo(t);
  await rm(path.join(root, 'AGENTS.md'));
  await initProject(root);

  // 配置小规则预算（1000B）与 deprecatedReferences
  const manifestPath = path.join(root, 'agent-foundation.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.context = {
    perSpecFullTextBytes: 32768,
    totalFullTextBytes: 65536,
    maxIndexEntriesPerArtifact: 256,
    maxRuleFileBytes: 1000,
    deprecatedReferences: ['.legacy-rules/', 'docs/REMOVED.md'],
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  // AGENTS.md 接近 1000B（约 900B）且包含废弃引用
  const paddedAgents = `# 项目规则\n\n请勿参考 .legacy-rules/ 旧目录。\n\n${'a'.repeat(850)}\n`;
  await writeFile(path.join(root, 'AGENTS.md'), paddedAgents);

  // 在外部项目 .agents/skills/ 放置本地 Skill 副本，同时写入 .gitignore + 强制 git add -f 模拟误跟踪
  await mkdir(path.join(root, '.agents', 'skills', 'specflow'), { recursive: true });
  await writeFile(path.join(root, '.agents', 'skills', 'specflow', 'SKILL.md'), '---\nname: specflow\ndescription: demo\n---\n');
  await writeFile(path.join(root, '.gitignore'), '.agents/skills/\n');
  git(root, ['add', '-f', '.agents/skills/specflow/SKILL.md']);

  const report = await doctorProject(root);
  assert.equal(report.ok, true);
  assert.equal(report.status, 'warn');
  const warningCodes = new Set(report.warnings.map((w) => w.code));
  assert.ok(warningCodes.has('rule-file-approaching-budget'));
  assert.ok(warningCodes.has('stale-governance-reference'));
  assert.ok(warningCodes.has('tracked-ignored-skill-copy'));
});
