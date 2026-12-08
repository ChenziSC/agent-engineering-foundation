import assert from 'node:assert/strict';
import {
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import {
  FoundationError,
  discoverSkills,
  doctorProject,
  initProject,
  planProjectInit,
  resolveProjectContext,
} from '../src/harness.mjs';
import { createAdapterRegistry } from '../../../adapters/registry.mjs';
import { stringifyYamlSubset } from '../src/specflow/archive-receipt.mjs';
import { makeTemporaryRoot } from './helpers/harness-test-helpers.mjs';

test('init 创建最小 Starter，重复执行保持幂等，Doctor 通过', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  const first = await initProject(target);
  assert.equal(first.status, 'initialized');
  assert.ok(first.added.includes('AGENTS.md'));
  const starterInstructions = await readFile(path.join(target, 'AGENTS.md'), 'utf8');
  assert.match(starterInstructions, /只有命中 `specflow` 规则的创建条件时才补建/u);
  assert.doesNotMatch(starterInstructions, /执行状态和验证更新 Tasks/u);

  const second = await initProject(target);
  assert.equal(second.status, 'unchanged');
  assert.deepEqual(second.added, []);

  const doctor = await doctorProject(target);
  assert.equal(doctor.ok, true);
  assert.equal(doctor.status, 'pass');
  assert.equal(doctor.errors.length, 0);

  const context = await resolveProjectContext(target);
  assert.equal(context.status, 'resolved');
  assert.deepEqual(context.activeSpecs, []);
  assert.deepEqual(context.knowledge, []);
});

test('Repository Doctor 复用治理核心支持的 YAML Knowledge 索引', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  for (const basename of ['registry', 'code-entry-map']) {
    const jsonPath = path.join(target, 'knowledge', `${basename}.json`);
    const value = JSON.parse(await readFile(jsonPath, 'utf8'));
    await writeFile(path.join(target, 'knowledge', `${basename}.yaml`), stringifyYamlSubset(value));
    await rm(jsonPath);
  }

  const doctor = await doctorProject(target);
  assert.equal(doctor.status, 'pass', JSON.stringify(doctor));
  assert.ok(!doctor.errors.some(({ code }) => code === 'missing-required-file'));
});

test('Foundation 源码仓通过 Doctor、Skill 发现与严格 Source Link 契约', async () => {
  const target = path.resolve('.');
  const doctor = await doctorProject(target);
  assert.equal(doctor.status, 'pass', JSON.stringify(doctor));
  assert.ok(doctor.checks.some(({ code }) => code === 'host-source-link'));

  const skills = await discoverSkills({ repoRoot: target });
  assert.equal(skills.length, 9);
  assert.ok(skills.every((skill) => skill.ok));
});

test('init 遇到既有不同内容时整体阻断，不写入其他 Starter 文件', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await mkdir(target);
  await writeFile(path.join(target, 'AGENTS.md'), '# 用户已有规则\n');

  const plan = await planProjectInit(target);
  assert.equal(plan.ok, false);
  assert.equal(plan.status, 'blocked');
  assert.deepEqual(plan.conflicts, [{ path: 'AGENTS.md', reason: 'different-content' }]);

  await assert.rejects(
    initProject(target),
    (error) => error instanceof FoundationError && error.code === 'init-conflict',
  );
  assert.equal(await readFile(path.join(target, 'AGENTS.md'), 'utf8'), '# 用户已有规则\n');
  await assert.rejects(readFile(path.join(target, 'agent-foundation.json')), { code: 'ENOENT' });
});

test('init plan 为已有项目提供只读接入计划，并拒绝父路径 Symlink', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'existing-project');
  await mkdir(target);
  await writeFile(path.join(target, 'README.md'), '# 既有项目\n');

  const before = (await readdir(target)).sort();
  const plan = await planProjectInit(target);
  assert.equal(plan.ok, true);
  assert.equal(plan.action, 'add');
  assert.ok(plan.added.includes('AGENTS.md'));
  assert.deepEqual((await readdir(target)).sort(), before);

  const realParent = path.join(root, 'real-parent');
  const linkedParent = path.join(root, 'linked-parent');
  await mkdir(realParent);
  await symlink(realParent, linkedParent);
  await assert.rejects(
    planProjectInit(path.join(linkedParent, 'project')),
    (error) => error instanceof FoundationError && error.code === 'unsafe-symlink',
  );
  await assert.rejects(readFile(path.join(realParent, 'project', 'agent-foundation.json')), { code: 'ENOENT' });
});

test('采用方可以注入合成 Host Adapter，无需修改 Harness 核心', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  const manifestPath = path.join(target, 'agent-foundation.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.integrations = [
    {
      capability: 'host',
      adapterId: 'synthetic-host',
      configRef: 'env://SYNTHETIC_HOST_CONFIG',
    },
  ];
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await mkdir(path.join(target, '.synthetic-agent', 'skills', 'specflow'), { recursive: true });
  await writeFile(path.join(target, '.synthetic-agent', 'skills', 'specflow', 'SKILL.md'), '# synthetic\n');

  const syntheticHost = {
    capability: 'host',
    id: 'synthetic-host',
    displayName: 'Synthetic Host',
    scope: 'project',
    supportsSymlinks: false,
    resolveProjectSkillsDir(projectRoot) {
      return path.join(projectRoot, '.synthetic-agent', 'skills');
    },
  };
  const adapterRegistry = createAdapterRegistry([syntheticHost]);

  const passed = await doctorProject(target, { adapterRegistry });
  assert.equal(passed.status, 'pass', JSON.stringify(passed));
  assert.ok(passed.checks.some(({ code, name }) => code === 'project-skill' && name === 'specflow'));
  assert.equal((await doctorProject(target)).ok, false);
});

test('Integration Manifest 对重复、未知和越界 Adapter 保持明确边界', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  const manifestPath = path.join(target, 'agent-foundation.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));

  manifest.integrations.push({
    capability: 'work-item',
    adapterId: 'synthetic-tracker',
    configRef: 'env://SYNTHETIC_TRACKER_CONFIG',
  });
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const warningDoctor = await doctorProject(target);
  assert.equal(warningDoctor.ok, true);
  assert.equal(warningDoctor.status, 'warn');
  assert.ok(warningDoctor.warnings.some((warning) => warning.code === 'adapter-unavailable'));

  manifest.integrations.push({ ...manifest.integrations[0] });
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  assert.ok((await doctorProject(target)).errors.some((error) => error.code === 'duplicate-integration'));

  manifest.integrations = [manifest.integrations[0]];
  manifest.integrations[0].configRef = 'inline-secret-like-value';
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  assert.ok((await doctorProject(target)).errors.some((error) => error.code === 'invalid-integration'));

  manifest.integrations[0].configRef = null;
  manifest.context.totalFullTextBytes = 100;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  assert.ok((await doctorProject(target)).errors.some((error) => error.code === 'invalid-manifest-context'));

  manifest.context.totalFullTextBytes = 65536;
  manifest.safety.followSymlinks = true;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  assert.ok((await doctorProject(target)).errors.some((error) => error.code === 'invalid-manifest-safety'));

  manifest.safety.followSymlinks = false;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const escapingRegistry = createAdapterRegistry([
    {
      capability: 'host',
      id: 'open-agent',
      scope: 'project',
      resolveProjectSkillsDir(projectRoot) {
        return path.resolve(projectRoot, '..', 'outside-skills');
      },
    },
  ]);
  assert.ok(
    (await doctorProject(target, { adapterRegistry: escapingRegistry })).errors.some(
      (error) => error.code === 'unsafe-path',
    ),
  );
  assert.throws(
    () => createAdapterRegistry([{ capability: 'host', id: 'same' }, { capability: 'host', id: 'same' }]),
    /重复注册/u,
  );
});
