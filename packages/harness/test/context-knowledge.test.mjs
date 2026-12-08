import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import {
  FoundationError,
  applyDistribution,
  applyKnowledgeProjection,
  checkKnowledgeGovernance,
  checkSpecflowGovernance,
  doctorProject,
  initProject,
  planKnowledgeProjection,
  resolveProjectContext,
  verifyDistribution,
  verifyKnowledgeProjection,
} from '../src/harness.mjs';
import { stringifyYamlSubset } from '../src/specflow/archive-receipt.mjs';
import {
  makeTemporaryRoot,
  runCli,
  sourceEvidence,
  syntheticKnowledgeEntry,
  writeSyntheticGateSpec,
} from './helpers/harness-test-helpers.mjs';

test('Context 按路径解析 Active Spec 与 Knowledge，并由来源摘要检查新鲜度', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  await mkdir(path.join(target, 'src', 'demo'), { recursive: true });
  await writeFile(path.join(target, 'knowledge', 'demo.md'), '# Demo Knowledge\n');
  const source = await readFile(path.join(target, 'AGENTS.md'));
  const sourceDigest = `sha256:${createHash('sha256').update(source).digest('hex')}`;
  await writeFile(
    path.join(target, 'knowledge', 'registry.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          id: 'demo-knowledge',
          title: '合成长期知识',
          path: './demo.md',
          status: 'current',
          scope: ['src/demo/'],
          topics: ['demo'],
          last_reviewed_at: '2026-08-05',
          authoritative_sources: ['AGENTS.md'],
          source_evidence: [{ path: 'AGENTS.md', digest: sourceDigest }],
          refresh_triggers: ['规则变化'],
          load_when: ['修改合成模块'],
        },
      ],
    }, null, 2)}\n`,
  );
  await writeFile(
    path.join(target, 'knowledge', 'code-entry-map.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          task_type: '修改合成模块',
          start_paths: ['src/demo/', 'AGENTS.md'],
          module_rules: ['AGENTS.md'],
          knowledge: ['demo-knowledge'],
          exclude_by_default: [],
        },
      ],
    }, null, 2)}\n`,
  );
  const specRoot = path.join(target, 'specs', 'demo-work');
  await mkdir(specRoot);
  await writeFile(path.join(specRoot, 'spec.md'), '# spec.md\n');
  await writeFile(
    path.join(specRoot, 'meta.json'),
    `${JSON.stringify({
      id: 'demo-work',
      status: 'in-progress',
      scope: ['src/demo/'],
      artifacts: { spec: './spec.md', plan: null, tasks: null },
      active_context: { summary: '继续合成工作', next_task_id: null },
    }, null, 2)}\n`,
  );

  const checked = await checkKnowledgeGovernance(target);
  assert.equal(checked.status, 'pass');
  const context = await resolveProjectContext(target, { taskType: '修改合成模块', paths: ['src/demo/index.mjs'] });
  assert.equal(context.status, 'resolved');
  assert.deepEqual(context.activeSpecs.map((entry) => entry.id), ['demo-work']);
  assert.deepEqual(context.knowledge.map((entry) => entry.id), ['demo-knowledge']);
  assert.equal(context.activeSpecs[0].loadMode, 'full');
  assert.equal(context.activeSpecs[0].loadReason, 'within-budget');
  assert.ok(context.activeSpecs[0].markdownBytes > 0);
  assert.equal(context.activeSpecs[0].contextIndex, null);
  assert.equal(context.contextBudget.fullTextSpecCount, 1);
  assert.equal(context.contextBudget.sectionedSpecCount, 0);
  assert.ok(context.loadPlan.includes('AGENTS.md'));
  assert.ok(context.loadPlan.includes('specs/demo-work/spec.md'));
  assert.ok(!context.loadPlan.includes('specs/demo-work/plan.md'));
  assert.ok(!context.loadPlan.includes('specs/demo-work/tasks.md'));
  assert.ok(context.loadPlan.includes('knowledge/demo.md'));

  const rootContext = await resolveProjectContext(target, { paths: ['.'] });
  assert.deepEqual(rootContext.activeSpecs.map((entry) => entry.id), ['demo-work']);
  assert.deepEqual(rootContext.knowledge.map((entry) => entry.id), ['demo-knowledge']);
  assert.ok(rootContext.loadPlan.includes('AGENTS.md'));

  const rootRuleContext = await resolveProjectContext(target, {
    taskType: '修改合成模块',
    paths: ['AGENTS.md'],
  });
  assert.deepEqual(rootRuleContext.knowledge.map((entry) => entry.id), ['demo-knowledge']);
  assert.ok(rootRuleContext.loadPlan.includes('AGENTS.md'));

  const fullSpecRoot = path.join(target, 'specs', 'full-work');
  await mkdir(fullSpecRoot);
  for (const file of ['spec.md', 'plan.md', 'tasks.md']) {
    await writeFile(path.join(fullSpecRoot, file), `# ${file}\n`);
  }
  await writeFile(
    path.join(fullSpecRoot, 'meta.json'),
    `${JSON.stringify({
      id: 'full-work',
      status: 'in-progress',
      scope: ['src/full/'],
      artifacts: { spec: './spec.md', plan: './plan.md', tasks: './tasks.md' },
      active_context: { summary: '完整合成事项', next_task_id: 'T-01' },
    }, null, 2)}\n`,
  );
  const fullContext = await resolveProjectContext(target, { paths: ['src/full/index.mjs'] });
  assert.deepEqual(context.activeSpecs[0].artifacts, ['specs/demo-work/spec.md']);
  assert.equal(fullContext.activeSpecs[0].artifacts.length, 3);
  assert.ok(context.activeSpecs[0].markdownBytes < fullContext.activeSpecs[0].markdownBytes);

  const metaPath = path.join(specRoot, 'meta.json');
  const unsafeMeta = JSON.parse(await readFile(metaPath, 'utf8'));
  unsafeMeta.artifacts.spec = '../outside.md';
  await writeFile(metaPath, `${JSON.stringify(unsafeMeta, null, 2)}\n`);
  await assert.rejects(
    resolveProjectContext(target, { paths: ['src/demo/index.mjs'] }),
    (error) => error instanceof FoundationError && error.code === 'unsafe-path',
  );
  unsafeMeta.artifacts.spec = './spec.md';
  await writeFile(metaPath, `${JSON.stringify(unsafeMeta, null, 2)}\n`);

  await writeFile(path.join(target, 'AGENTS.md'), '# Changed rules\n');
  const stale = await checkKnowledgeGovernance(target);
  assert.equal(stale.ok, false);
  assert.ok(stale.errors.some((error) => error.code === 'knowledge-source-digest-mismatch'));
  assert.equal((await doctorProject(target)).ok, false);
});

test('Context Resolver 以路径优先选择 Route 并返回代码入口、匹配原因和诊断', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  const sourceContent = await readFile(path.join(target, 'AGENTS.md'), 'utf8');
  for (const name of ['alpha', 'beta']) {
    await mkdir(path.join(target, 'src', name, 'generated'), { recursive: true });
    await writeFile(path.join(target, 'src', name, 'entry.mjs'), `export const name = '${name}';\n`);
    await writeFile(path.join(target, 'src', name, 'AGENTS.md'), `# ${name} rules\n`);
    await writeFile(path.join(target, 'knowledge', `${name}-knowledge.md`), `# ${name} knowledge\n`);
  }
  await writeFile(
    path.join(target, 'knowledge', 'registry.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      entries: ['alpha', 'beta'].map((name) => syntheticKnowledgeEntry({
        id: `${name}-knowledge`,
        status: 'current',
        scope: [`src/${name}/`],
        sourceContent,
      })),
    }, null, 2)}\n`,
  );
  await writeFile(
    path.join(target, 'knowledge', 'code-entry-map.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      entries: ['alpha', 'beta'].map((name) => ({
        task_type: `修改 ${name}`,
        start_paths: [`src/${name}/entry.mjs`],
        module_rules: [`src/${name}/AGENTS.md`],
        knowledge: [`${name}-knowledge`],
        exclude_by_default: [`src/${name}/generated/`],
      })),
    }, null, 2)}\n`,
  );
  assert.equal((await checkKnowledgeGovernance(target)).ok, true);

  const taskOnly = await resolveProjectContext(target, { taskType: '修改 alpha' });
  assert.deepEqual(taskOnly.matchedRoutes, [
    { taskType: '修改 alpha', matchReasons: [{ selector: 'task-type', value: '修改 alpha' }] },
  ]);
  assert.deepEqual(taskOnly.startPaths, ['src/alpha/entry.mjs']);
  assert.deepEqual(taskOnly.warnings, []);

  const pathOnly = await resolveProjectContext(target, { paths: ['src/alpha/entry.mjs'] });
  assert.deepEqual(pathOnly.matchedRoutes, [
    { taskType: '修改 alpha', matchReasons: [{ selector: 'path', values: ['src/alpha/entry.mjs'] }] },
  ]);
  assert.equal(pathOnly.loadPlan.includes('src/alpha/entry.mjs'), false);

  const consistent = await resolveProjectContext(target, {
    taskType: '修改 alpha',
    paths: ['src/alpha/entry.mjs'],
  });
  assert.deepEqual(consistent.matchedRoutes[0].matchReasons, [
    { selector: 'task-type', value: '修改 alpha' },
    { selector: 'path', values: ['src/alpha/entry.mjs'] },
  ]);

  const unknownTask = await resolveProjectContext(target, {
    taskType: '自然语言近义描述',
    paths: ['src/alpha/entry.mjs'],
  });
  assert.deepEqual(unknownTask.matchedRoutes.map(({ taskType }) => taskType), ['修改 alpha']);
  assert.deepEqual(unknownTask.ruleFiles.map(({ path: rulePath }) => rulePath), ['AGENTS.md', 'src/alpha/AGENTS.md']);
  assert.deepEqual(unknownTask.knowledge.map(({ id }) => id), ['alpha-knowledge']);
  assert.deepEqual(unknownTask.excludeByDefault, ['src/alpha/generated']);
  assert.deepEqual(unknownTask.warnings, [{ code: 'unknown-task-type', taskType: '自然语言近义描述' }]);

  const conflict = await resolveProjectContext(target, {
    taskType: '修改 beta',
    paths: ['src/alpha/entry.mjs'],
  });
  assert.deepEqual(conflict.matchedRoutes.map(({ taskType }) => taskType), ['修改 alpha']);
  assert.deepEqual(conflict.startPaths, ['src/alpha/entry.mjs']);
  assert.deepEqual(conflict.warnings, [{
    code: 'context-selector-conflict',
    taskType: '修改 beta',
    taskTypeRoutes: ['修改 beta'],
    pathRoutes: ['修改 alpha'],
  }]);

  const unmatchedPath = await resolveProjectContext(target, { paths: ['src/unmapped/file.mjs'] });
  assert.deepEqual(unmatchedPath.matchedRoutes, []);
  assert.deepEqual(unmatchedPath.startPaths, []);
  assert.deepEqual(unmatchedPath.warnings, [{ code: 'path-route-not-found', paths: ['src/unmapped/file.mjs'] }]);
});

test('Specflow Check 校验完整 Meta、产物与本地关系互反', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  const parent = await writeSyntheticGateSpec(target, { id: 'parent-spec', scope: ['src/parent/'] });
  const child = await writeSyntheticGateSpec(target, { id: 'child-spec', scope: ['src/child/'] });
  await writeSyntheticGateSpec(target, { id: 'minimal-spec', scope: ['src/minimal/'], minimal: true });
  parent.meta.relations.children = ['child-spec'];
  child.meta.relations.parent = 'parent-spec';
  await writeFile(path.join(parent.specDirectory, 'meta.yaml'), stringifyYamlSubset(parent.meta));
  await writeFile(path.join(child.specDirectory, 'meta.yaml'), stringifyYamlSubset(child.meta));

  assert.equal((await checkSpecflowGovernance(target)).status, 'pass');
  child.meta.relations.parent = null;
  await writeFile(path.join(child.specDirectory, 'meta.yaml'), stringifyYamlSubset(child.meta));
  assert.ok(
    (await checkSpecflowGovernance(target)).errors.some((error) => error.code === 'spec-relation-not-reciprocal'),
  );
  await rm(path.join(parent.specDirectory, 'spec.md'));
  assert.ok(
    (await checkSpecflowGovernance(target)).errors.some((error) => error.code === 'spec-artifact-missing'),
  );
});

test('Specflow Check 阻断关系循环和不完整 Meta', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  const left = await writeSyntheticGateSpec(target, { id: 'left-spec', scope: ['src/left/'] });
  const right = await writeSyntheticGateSpec(target, { id: 'right-spec', scope: ['src/right/'] });
  left.meta.relations.parent = 'right-spec';
  left.meta.relations.children = ['right-spec'];
  right.meta.relations.parent = 'left-spec';
  right.meta.relations.children = ['left-spec'];
  await writeFile(path.join(left.specDirectory, 'meta.yaml'), stringifyYamlSubset(left.meta));
  await writeFile(path.join(right.specDirectory, 'meta.yaml'), stringifyYamlSubset(right.meta));
  assert.ok((await checkSpecflowGovernance(target)).errors.some((error) => error.code === 'spec-relation-cycle'));

  delete left.meta.authorization;
  await writeFile(path.join(left.specDirectory, 'meta.yaml'), stringifyYamlSubset(left.meta));
  assert.ok((await checkSpecflowGovernance(target)).errors.some((error) => error.specId === 'left-spec'));
});

test('Context 按可配置预算确定性降级为真实 Markdown Section Index', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  const manifestPath = path.join(target, 'agent-foundation.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.context = {
    perSpecFullTextBytes: 700,
    totalFullTextBytes: 700,
    maxIndexEntriesPerArtifact: 16,
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  async function writeActiveSpec(id, padding) {
    const specRoot = path.join(target, 'specs', id);
    await mkdir(specRoot);
    const body = `# ${id}\n\n## 目标\n\nAC-101：${'x'.repeat(padding)}\n\n### 验证\n\n- [x] 已完成结构检查\n- [ ] 完成合成检查\n`;
    for (const file of ['spec.md', 'plan.md', 'tasks.md']) await writeFile(path.join(specRoot, file), body);
    await writeFile(
      path.join(specRoot, 'meta.json'),
      `${JSON.stringify({
        id,
        status: 'in-progress',
        scope: [`src/${id}/`],
        artifacts: { spec: './spec.md', plan: './plan.md', tasks: './tasks.md' },
      }, null, 2)}\n`,
    );
  }
  await writeActiveSpec('small-work', 40);
  await writeActiveSpec('large-work', 110);

  const globallyLimited = await resolveProjectContext(target);
  const small = globallyLimited.activeSpecs.find((entry) => entry.id === 'small-work');
  const large = globallyLimited.activeSpecs.find((entry) => entry.id === 'large-work');
  assert.equal(small.loadMode, 'full');
  assert.equal(large.loadMode, 'sectioned');
  assert.equal(large.loadReason, 'total-budget-exceeded');
  assert.equal(globallyLimited.contextBudget.fullTextSpecCount, 1);
  assert.equal(globallyLimited.contextBudget.sectionedSpecCount, 1);
  assert.ok(globallyLimited.loadPlan.includes('specs/small-work/spec.md'));
  assert.equal(globallyLimited.loadPlan.includes('specs/large-work/spec.md'), false);
  const specIndex = large.contextIndex.artifacts.find((artifact) => artifact.path.endsWith('/spec.md'));
  assert.deepEqual(
    specIndex.headings.map(({ level, title, startLine }) => ({ level, title, startLine })),
    [
      { level: 1, title: 'large-work', startLine: 1 },
      { level: 2, title: '目标', startLine: 3 },
      { level: 3, title: '验证', startLine: 7 },
    ],
  );
  assert.ok(specIndex.headings.every((heading) => heading.endLine >= heading.startLine && heading.bytes > 0));
  assert.deepEqual(specIndex.checklist, {
    total: 2,
    completed: 1,
    pending: 1,
    pendingLines: [10],
    pendingLinesTruncated: false,
  });
  assert.deepEqual(large.contextIndex.ruleLocations, [
    { id: 'AC-101', path: 'specs/large-work/spec.md', line: 5 },
  ]);

  manifest.context.perSpecFullTextBytes = 400;
  manifest.context.totalFullTextBytes = 900;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const individuallyLimited = await resolveProjectContext(target);
  assert.equal(
    individuallyLimited.activeSpecs.find((entry) => entry.id === 'large-work').loadReason,
    'per-spec-budget-exceeded',
  );
});

test('成熟项目夹具端到端覆盖嵌套规则、多 Active Spec、Section Index 和选择器降级', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'mature-project');
  await initProject(target);
  await mkdir(path.join(target, 'src', 'mature', 'nested'), { recursive: true });
  await mkdir(path.join(target, 'src', 'mature', 'generated'), { recursive: true });
  await writeFile(path.join(target, 'src', 'mature', 'nested', 'entry.mjs'), 'export const mature = true;\n');
  await writeFile(path.join(target, 'src', 'mature', 'AGENTS.md'), '# Mature module rules\n');
  await writeFile(path.join(target, 'knowledge', 'mature-contract.md'), '# Mature contract\n');
  const sourceContent = await readFile(path.join(target, 'AGENTS.md'), 'utf8');
  const reviewRequiredKnowledge = syntheticKnowledgeEntry({
    id: 'mature-contract',
    status: 'review-required',
    scope: ['src/mature/'],
    sourceContent,
  });
  reviewRequiredKnowledge.source_evidence = sourceEvidence('AGENTS.md', sourceContent);
  await writeFile(
    path.join(target, 'knowledge', 'registry.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      entries: [reviewRequiredKnowledge],
    }, null, 2)}\n`,
  );
  await writeFile(
    path.join(target, 'knowledge', 'code-entry-map.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      entries: [{
        task_type: '修改成熟模块',
        start_paths: ['src/mature/nested/entry.mjs'],
        module_rules: ['src/mature/AGENTS.md'],
        knowledge: ['mature-contract'],
        exclude_by_default: ['src/mature/generated/'],
      }],
    }, null, 2)}\n`,
  );
  const small = await writeSyntheticGateSpec(target, { id: 'small-work', scope: ['src/mature/'] });
  const large = await writeSyntheticGateSpec(target, { id: 'large-work', scope: ['src/mature/'] });
  await writeFile(
    path.join(large.specDirectory, 'spec.md'),
    `# Large Spec\n\n## AC-201 大型事项\n\n${'x'.repeat(700)}\n`,
  );
  assert.ok(small.specDirectory);
  const manifestPath = path.join(target, 'agent-foundation.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.context.perSpecFullTextBytes = 300;
  manifest.context.totalFullTextBytes = 600;
  manifest.context.maxIndexEntriesPerArtifact = 16;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  assert.equal((await checkSpecflowGovernance(target)).status, 'pass');
  assert.equal((await applyDistribution({ target, profile: 'core' })).status, 'applied');
  assert.equal((await verifyDistribution({ target })).status, 'pass');

  const context = await resolveProjectContext(target, {
    taskType: '未登记的自然语言描述',
    paths: ['src/mature/nested/entry.mjs'],
  });
  assert.equal(context.status, 'review-required');
  assert.deepEqual(context.activeSpecs.map(({ id }) => id), ['large-work', 'small-work']);
  assert.equal(context.activeSpecs.find(({ id }) => id === 'large-work').loadMode, 'sectioned');
  assert.ok(
    context.activeSpecs
      .find(({ id }) => id === 'large-work')
      .contextIndex.artifacts.some(({ headings }) => headings.length > 0),
  );
  assert.equal(context.activeSpecs.find(({ id }) => id === 'small-work').loadMode, 'full');
  assert.deepEqual(context.ruleFiles.map(({ path: rulePath }) => rulePath), ['AGENTS.md', 'src/mature/AGENTS.md']);
  assert.deepEqual(context.knowledge.map(({ id }) => id), ['mature-contract']);
  assert.deepEqual(context.matchedRoutes.map(({ taskType }) => taskType), ['修改成熟模块']);
  assert.deepEqual(context.startPaths, ['src/mature/nested/entry.mjs']);
  assert.deepEqual(context.excludeByDefault, ['src/mature/generated']);
  assert.deepEqual(context.warnings, [{ code: 'unknown-task-type', taskType: '未登记的自然语言描述' }]);
  assert.equal(context.loadPlan.includes('src/mature/nested/entry.mjs'), false);
});

test('Repository Doctor 检查继承规则精确重复并按请求路径加载祖先规则', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  await mkdir(path.join(target, 'src', 'module', 'nested'), { recursive: true });
  await writeFile(path.join(target, 'AGENTS.md'), '# Root Rules\n\n- 不覆盖未知文件或用户修改。\n');
  await writeFile(
    path.join(target, 'src', 'module', 'AGENTS.md'),
    '# Module Rules\n\n- 不覆盖未知文件或用户修改。\n- 修改模块后运行对应测试。\n',
  );
  await writeFile(
    path.join(target, 'knowledge', 'code-entry-map.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          task_type: '修改合成模块',
          start_paths: ['src/module'],
          module_rules: ['AGENTS.md', 'src/module/AGENTS.md'],
          knowledge: [],
          exclude_by_default: [],
        },
      ],
    }, null, 2)}\n`,
  );

  const checked = await checkKnowledgeGovernance(target);
  assert.equal(checked.ok, true);
  assert.equal(checked.status, 'warn');
  const duplicate = checked.warnings.find((warning) => warning.code === 'duplicate-inherited-rule');
  assert.equal(duplicate.parent, 'AGENTS.md');
  assert.equal(duplicate.child, 'src/module/AGENTS.md');
  assert.match(duplicate.fingerprint, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(JSON.stringify(duplicate).includes('不覆盖未知文件'), false);
  assert.equal((await doctorProject(target)).status, 'warn');

  const mapPath = path.join(target, 'knowledge', 'code-entry-map.json');
  const navigationMap = JSON.parse(await readFile(mapPath, 'utf8'));
  navigationMap.entries[0].module_rules = ['AGENTS.md'];
  await writeFile(mapPath, `${JSON.stringify(navigationMap, null, 2)}\n`);

  const context = await resolveProjectContext(target, {
    taskType: '修改合成模块',
    paths: ['src/module/nested/new-file.mjs'],
  });
  assert.deepEqual(context.ruleFiles.map((rule) => rule.path), ['AGENTS.md', 'src/module/AGENTS.md']);
  assert.ok(context.loadPlan.includes('AGENTS.md'));
  assert.ok(context.loadPlan.includes('src/module/AGENTS.md'));
  assert.equal((await doctorProject(target)).status, 'pass');
});

test('Repository Doctor 阻断路由结构矛盾、失效入口和超预算规则', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  await mkdir(path.join(target, 'src', 'module'), { recursive: true });
  const mapPath = path.join(target, 'knowledge', 'code-entry-map.json');
  const mapping = {
    schemaVersion: 1,
    entries: [
      {
        task_type: '修改合成模块',
        start_paths: ['src/module'],
        module_rules: ['AGENTS.md'],
        knowledge: [],
        exclude_by_default: ['src/module'],
      },
    ],
  };
  await writeFile(mapPath, `${JSON.stringify(mapping, null, 2)}\n`);
  let checked = await checkKnowledgeGovernance(target);
  assert.ok(checked.errors.some((error) => error.code === 'code-entry-path-conflict'));

  mapping.entries[0].exclude_by_default = [];
  mapping.entries[0].start_paths = ['src/missing'];
  await writeFile(mapPath, `${JSON.stringify(mapping, null, 2)}\n`);
  checked = await checkKnowledgeGovernance(target);
  assert.ok(checked.errors.some((error) => error.code === 'start-path-missing'));

  mapping.entries[0].start_paths = ['src/module'];
  mapping.entries[0].module_rules = ['AGENTS.md', 'AGENTS.md'];
  await writeFile(mapPath, `${JSON.stringify(mapping, null, 2)}\n`);
  checked = await checkKnowledgeGovernance(target);
  assert.ok(checked.errors.some((error) => error.code === 'duplicate-code-entry-value'));

  mapping.entries[0].module_rules = ['AGENTS.md'];
  await writeFile(mapPath, `${JSON.stringify(mapping, null, 2)}\n`);
  const manifestPath = path.join(target, 'agent-foundation.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.context.maxRuleFileBytes = 256;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(path.join(target, 'AGENTS.md'), `# Root Rules\n\n- ${'x'.repeat(300)}\n`);
  checked = await checkKnowledgeGovernance(target);
  assert.ok(checked.errors.some((error) => error.code === 'rule-file-budget-exceeded'));
  assert.equal((await doctorProject(target)).ok, false);
});

test('Knowledge Projection 对已准备知识执行可计划、幂等应用和独立验证', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  const agentsContent = await readFile(path.join(target, 'AGENTS.md'), 'utf8');
  const registryPath = path.join(target, 'knowledge', 'registry.json');
  const projectionPath = path.join(target, 'specs', 'demo-projection.json');
  await mkdir(path.join(target, 'src', 'demo'), { recursive: true });
  await writeFile(path.join(target, 'knowledge', 'demo.md'), '# Demo Knowledge\n');
  await writeFile(
    registryPath,
    `${JSON.stringify({
      schemaVersion: 1,
      entries: [
        syntheticKnowledgeEntry({
          id: 'demo-knowledge',
          status: 'review-required',
          scope: ['src/demo/'],
          sourceContent: agentsContent,
          pathName: 'demo.md',
        }),
      ],
    }, null, 2)}\n`,
  );
  await writeFile(
    projectionPath,
    `${JSON.stringify({
      impact: 'reviewed',
      decisions: [
        {
          action: 'create',
          knowledge_id: 'demo-knowledge',
          target_knowledge_id: null,
          reason: '将已复核的通用结论纳入长期知识',
          evidence_refs: ['spec.md#AC-001'],
        },
      ],
    }, null, 2)}\n`,
  );
  const options = {
    projectionPath: 'specs/demo-projection.json',
    specId: 'demo-spec',
    reviewedAt: '2026-08-05',
    changedPaths: ['src/demo/index.mjs'],
  };

  const plan = await planKnowledgeProjection(target, options);
  assert.equal(plan.status, 'planned', JSON.stringify(plan));
  assert.equal(plan.registryChanged, true);
  assert.deepEqual(plan.coverage.matchedKnowledgeIds, ['demo-knowledge']);
  const beforeApply = await readFile(registryPath, 'utf8');
  assert.equal(JSON.parse(beforeApply).entries[0].status, 'review-required');

  const applied = await applyKnowledgeProjection(target, options);
  assert.equal(applied.status, 'applied');
  const projected = JSON.parse(await readFile(registryPath, 'utf8')).entries[0];
  assert.equal(projected.status, 'current');
  assert.equal(projected.last_projection.spec_id, 'demo-spec');
  assert.match(projected.last_projection.decision_digest, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(projected.source_evidence.length, 1);
  assert.equal((await checkKnowledgeGovernance(target)).ok, true);
  assert.equal((await verifyKnowledgeProjection(target, options)).status, 'verified');
  assert.equal((await applyKnowledgeProjection(target, options)).status, 'unchanged');

  const cli = runCli([
    'knowledge',
    'projection',
    'verify',
    '--target',
    target,
    '--projection',
    'specs/demo-projection.json',
    '--spec-id',
    'demo-spec',
    '--reviewed-at',
    '2026-08-05',
    '--paths',
    'src/demo/index.mjs',
  ]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.json.status, 'verified');

  const inconsistentRegistry = JSON.parse(await readFile(registryPath, 'utf8'));
  inconsistentRegistry.entries[0].last_projection.action = 'retire';
  await writeFile(registryPath, `${JSON.stringify(inconsistentRegistry, null, 2)}\n`);
  assert.ok(
    (await checkKnowledgeGovernance(target)).errors.some(
      (error) => error.code === 'knowledge-projection-status-mismatch',
    ),
  );
});

test('Knowledge Projection 阻断遗漏影响和仍被路由的退役知识，并校验取代关系', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  const agentsContent = await readFile(path.join(target, 'AGENTS.md'), 'utf8');
  const registryPath = path.join(target, 'knowledge', 'registry.json');
  const mapPath = path.join(target, 'knowledge', 'code-entry-map.json');
  const projectionPath = path.join(target, 'specs', 'replacement-projection.json');
  const noImpactPath = path.join(target, 'specs', 'no-impact-projection.json');
  await mkdir(path.join(target, 'src', 'legacy'), { recursive: true });
  await mkdir(path.join(target, 'src', 'next'), { recursive: true });
  await writeFile(path.join(target, 'knowledge', 'legacy-knowledge.md'), '# Legacy\n');
  await writeFile(path.join(target, 'knowledge', 'next-knowledge.md'), '# Next\n');
  await writeFile(
    registryPath,
    `${JSON.stringify({
      schemaVersion: 1,
      entries: [
        syntheticKnowledgeEntry({
          id: 'legacy-knowledge',
          status: 'current',
          scope: ['src/legacy/'],
          sourceContent: agentsContent,
        }),
        syntheticKnowledgeEntry({
          id: 'next-knowledge',
          status: 'review-required',
          scope: ['src/next/'],
          sourceContent: agentsContent,
        }),
      ],
    }, null, 2)}\n`,
  );
  await writeFile(noImpactPath, `${JSON.stringify({ impact: 'none', reason: '已人工检查', decisions: [] }, null, 2)}\n`);
  const noImpact = await planKnowledgeProjection(target, {
    projectionPath: 'specs/no-impact-projection.json',
    specId: 'replacement-spec',
    reviewedAt: '2026-08-05',
    changedPaths: ['src/legacy/index.mjs'],
  });
  assert.equal(noImpact.status, 'blocked');
  assert.ok(noImpact.errors.some((error) => error.code === 'knowledge-impact-unaddressed'));

  const decisions = {
    impact: 'reviewed',
    decisions: [
      {
        action: 'supersede',
        knowledge_id: 'legacy-knowledge',
        target_knowledge_id: 'next-knowledge',
        reason: '旧结论已由新的通用结论取代',
        evidence_refs: ['spec.md#AC-002'],
      },
      {
        action: 'create',
        knowledge_id: 'next-knowledge',
        target_knowledge_id: null,
        reason: '新结论已经完成语义复核',
        evidence_refs: ['spec.md#AC-003'],
      },
    ],
  };
  await writeFile(projectionPath, `${JSON.stringify(decisions, null, 2)}\n`);
  const mapping = (knowledge) => ({
    schemaVersion: 1,
    entries: [
      {
        task_type: 'synthetic-change',
        start_paths: ['src/'],
        module_rules: [],
        knowledge,
        exclude_by_default: [],
      },
    ],
  });
  await writeFile(mapPath, `${JSON.stringify(mapping(['legacy-knowledge']), null, 2)}\n`);
  const options = {
    projectionPath: 'specs/replacement-projection.json',
    specId: 'replacement-spec',
    reviewedAt: '2026-08-05',
    changedPaths: ['src/legacy/index.mjs', 'src/next/index.mjs'],
  };
  const routed = await planKnowledgeProjection(target, options);
  assert.equal(routed.status, 'blocked');
  assert.ok(routed.errors.some((error) => error.code === 'retired-knowledge-still-routed'));

  await writeFile(mapPath, `${JSON.stringify(mapping(['next-knowledge']), null, 2)}\n`);
  assert.equal((await applyKnowledgeProjection(target, options)).status, 'applied');
  const entries = JSON.parse(await readFile(registryPath, 'utf8')).entries;
  assert.equal(entries.find((entry) => entry.id === 'legacy-knowledge').status, 'retired');
  assert.equal(entries.find((entry) => entry.id === 'legacy-knowledge').superseded_by, 'next-knowledge');
  assert.equal(entries.find((entry) => entry.id === 'next-knowledge').status, 'current');
  assert.equal((await checkKnowledgeGovernance(target)).ok, true);
});
