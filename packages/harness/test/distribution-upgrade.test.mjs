import assert from 'node:assert/strict';
import {
  lstat,
  mkdir,
  readFile,
  readlink,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import {
  FoundationError,
  applyDistribution,
  applyUpgrade,
  checkKnowledgeGovernance,
  checkSkill,
  discoverSkills,
  doctorProject,
  initProject,
  installSkill,
  planDistribution,
  planSkill,
  planUpgrade,
  recommendSkills,
  resolveProjectContext,
  updateSkill,
  verifyDistribution,
} from '../src/harness.mjs';
import {
  digestRelativeFiles,
  makeFakeSkillRepo,
  makeTemporaryRoot,
  readdirNames,
  syntheticKnowledgeEntry,
} from './helpers/harness-test-helpers.mjs';

test('Skill 发现与检查从真实源目录派生', async () => {
  const skills = await discoverSkills();
  const expectedNames = (await readdir(path.resolve('skills'), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(
    skills.map((skill) => skill.name),
    expectedNames,
  );
  for (const skill of skills) {
    assert.match(skill.digest, /^sha256:[a-f0-9]{64}$/u);
    assert.equal((await checkSkill(skill.name)).ok, true);
  }
});

test('Skill Plan 是只读操作，Install 幂等并被 Doctor 复核', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);

  const plan = await planSkill({ target, name: 'web-performance-review' });
  assert.equal(plan.ok, true);
  assert.equal(plan.action, 'add');
  await assert.rejects(readFile(path.join(target, '.agent-foundation', 'installed-skills.json')), { code: 'ENOENT' });

  const installed = await installSkill({ target, name: 'web-performance-review' });
  assert.equal(installed.status, 'installed');
  const repeated = await installSkill({ target, name: 'web-performance-review' });
  assert.equal(repeated.status, 'unchanged');

  const doctor = await doctorProject(target);
  assert.equal(doctor.ok, true);
  assert.ok(doctor.checks.some((check) => check.code === 'installed-skill'));
});

test('Skill 推荐契约将新项目默认 core 与显式 full 分离，并持续维护已有可选 Skill', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  const optionalTarget = path.join(root, 'project-with-optional');
  await initProject(target);
  await initProject(optionalTarget);

  const recommendations = await recommendSkills();
  assert.equal(recommendations.defaultProfile, 'core');
  assert.deepEqual(
    recommendations.profiles.find(({ name }) => name === 'core').skills,
    ['specflow'],
  );
  assert.equal(
    recommendations.profiles.find(({ name }) => name === 'full').skills.length,
    (await discoverSkills()).length,
  );
  assert.equal(recommendations.firstApplyRequiresExplicitSelection, true);
  assert.deepEqual(recommendations.selectionOptions.map(({ id }) => id), [
    'core',
    'core-plus-optional',
    'full',
  ]);
  const specflowRecommendation = recommendations.skills.find(({ name }) => name === 'specflow');
  assert.equal(specflowRecommendation.defaultSelected, true);
  assert.match(specflowRecommendation.requiredWhen, /完整治理流程/u);
  assert.match(specflowRecommendation.reason, /不是无条件依赖/u);

  const corePlan = await planDistribution({ target });
  assert.equal(corePlan.profile, 'core');
  assert.equal(corePlan.profileSource, 'default');
  assert.equal(corePlan.firstApplyRequiresExplicitSelection, true);
  assert.deepEqual(corePlan.maintainedSkills, ['specflow']);
  assert.deepEqual(corePlan.items.map(({ name }) => name), ['specflow']);
  await assert.rejects(
    applyDistribution({ target }),
    (error) => error instanceof FoundationError && error.code === 'skill-selection-required',
  );
  assert.equal((await applyDistribution({ target, profile: 'core' })).profile, 'core');
  const coreState = JSON.parse(
    await readFile(path.join(target, '.agent-foundation', 'installed-skills.json'), 'utf8'),
  );
  assert.equal(coreState.distributionProfile, 'core');
  assert.deepEqual(Object.keys(coreState.records), ['specflow']);
  assert.equal((await verifyDistribution({ target })).status, 'pass');

  const fullPlan = await planDistribution({ target, profile: 'full' });
  assert.equal(fullPlan.profile, 'full');
  assert.equal(fullPlan.profileSource, 'explicit');
  assert.equal(fullPlan.items.length, recommendations.skills.length);
  assert.equal((await applyDistribution({ target, profile: 'full' })).profile, 'full');
  const fullStatePath = path.join(target, '.agent-foundation', 'installed-skills.json');
  const fullState = JSON.parse(await readFile(fullStatePath, 'utf8'));
  assert.equal(fullState.distributionProfile, 'full');
  assert.equal(Object.keys(fullState.records).length, recommendations.skills.length);

  delete fullState.distributionProfile;
  await writeFile(fullStatePath, `${JSON.stringify(fullState, null, 2)}\n`);
  const legacyPlan = await planDistribution({ target });
  assert.equal(legacyPlan.profile, 'full');
  assert.equal(legacyPlan.profileSource, 'legacy-full');
  assert.equal(legacyPlan.items.length, recommendations.skills.length);

  const narrowed = await applyDistribution({ target, profile: 'core' });
  assert.equal(narrowed.status, 'applied');
  const narrowedState = JSON.parse(await readFile(fullStatePath, 'utf8'));
  assert.equal(narrowedState.distributionProfile, 'core');
  assert.equal(Object.keys(narrowedState.records).length, recommendations.skills.length);
  const narrowedVerification = await verifyDistribution({ target });
  assert.equal(narrowedVerification.status, 'pass');
  assert.equal(narrowedVerification.profile, 'core');
  assert.equal(narrowedVerification.maintainedSkills.length, recommendations.skills.length);

  await installSkill({ target: optionalTarget, name: 'safe-change' });
  const optionalPlan = await planDistribution({ target: optionalTarget });
  assert.equal(optionalPlan.profile, 'core');
  assert.deepEqual(optionalPlan.maintainedSkills, ['safe-change', 'specflow']);
  assert.equal((await applyDistribution({ target: optionalTarget })).profile, 'core');
  const optionalState = JSON.parse(
    await readFile(path.join(optionalTarget, '.agent-foundation', 'installed-skills.json'), 'utf8'),
  );
  assert.deepEqual(Object.keys(optionalState.records).sort(), ['safe-change', 'specflow']);
  assert.equal((await verifyDistribution({ target: optionalTarget })).status, 'pass');
  const optionalUpgrade = await planUpgrade({ target: optionalTarget });
  assert.equal(optionalUpgrade.action, 'noop');
  assert.deepEqual(optionalUpgrade.distribution.maintainedSkills, ['safe-change', 'specflow']);
  const optionalUpgradeApplied = await applyUpgrade({ target: optionalTarget });
  assert.equal(optionalUpgradeApplied.status, 'unchanged');
  assert.deepEqual(optionalUpgradeApplied.verification.maintainedSkills, ['safe-change', 'specflow']);

  const combinedTarget = path.join(root, 'project-with-selection');
  await initProject(combinedTarget);
  const combinedPlan = await planDistribution({
    target: combinedTarget,
    profile: 'core',
    includeSkills: ['safe-change', 'design-to-code'],
  });
  assert.deepEqual(combinedPlan.includedSkills, ['design-to-code', 'safe-change']);
  assert.deepEqual(combinedPlan.maintainedSkills, ['design-to-code', 'safe-change', 'specflow']);
  const combinedApply = await applyDistribution({
    target: combinedTarget,
    profile: 'core',
    includeSkills: ['safe-change', 'design-to-code'],
  });
  assert.equal(combinedApply.status, 'applied');
  assert.deepEqual(combinedApply.includedSkills, ['design-to-code', 'safe-change']);
  const combinedVerify = await verifyDistribution({ target: combinedTarget });
  assert.equal(combinedVerify.status, 'pass');
  assert.deepEqual(combinedVerify.maintainedSkills, ['design-to-code', 'safe-change', 'specflow']);

  await assert.rejects(
    planDistribution({ target: optionalTarget, profile: 'missing' }),
    (error) => error instanceof FoundationError && error.code === 'unknown-distribution-profile',
  );
  for (const includeSkills of [
    ['missing'],
    ['safe-change', 'safe-change'],
    ['specflow'],
  ]) {
    await assert.rejects(
      planDistribution({ target: combinedTarget, profile: 'core', includeSkills }),
      (error) => error instanceof FoundationError && error.code === 'invalid-distribution-selection',
    );
  }
  await assert.rejects(
    planDistribution({ target: combinedTarget, profile: 'full', includeSkills: ['safe-change'] }),
    (error) => error instanceof FoundationError && error.code === 'invalid-distribution-selection',
  );
});

test('Skill 推荐契约拒绝重复、遗漏和未发布 Skill', async () => {
  const root = await makeTemporaryRoot();
  const fakeRepo = path.join(root, 'foundation');
  await mkdir(path.join(fakeRepo, 'distribution'), { recursive: true });
  await mkdir(path.join(fakeRepo, 'skills', 'alpha'), { recursive: true });
  await writeFile(path.join(fakeRepo, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: 合成。\n---\n');
  const alpha = (await discoverSkills({ repoRoot: fakeRepo }))[0];
  await writeFile(
    path.join(fakeRepo, 'distribution', 'manifest.yaml'),
    [
      'version: 1',
      'skills:',
      '  - name: alpha',
      '    source: skills/alpha',
      '    version:',
      '      type: content-hash',
      `      value: ${alpha.digest}`,
      '    distributable: true',
      '    required_files:',
      '      - SKILL.md',
      '    optional_resources: []',
      '',
    ].join('\n'),
  );
  const recommendationsPath = path.join(fakeRepo, 'distribution', 'recommendations.json');
  const base = {
    version: 1,
    defaultProfile: 'core',
    profiles: [
      { name: 'core', description: '最小集合。', skills: ['alpha'] },
      { name: 'full', description: '完整集合。', skills: ['alpha'] },
    ],
    skills: [{
      name: 'alpha',
      tier: 'core',
      defaultSelected: true,
      requiredWhen: '采用合成治理时。',
      reason: '用于合成测试。',
      when: '合成场景。',
    }],
  };

  await writeFile(
    recommendationsPath,
    `${JSON.stringify({ ...base, profiles: [...base.profiles, base.profiles[0]] }, null, 2)}\n`,
  );
  await assert.rejects(
    recommendSkills({ repoRoot: fakeRepo }),
    (error) => error instanceof FoundationError && error.code === 'invalid-skill-recommendations',
  );

  await writeFile(
    recommendationsPath,
    `${JSON.stringify({
      ...base,
      skills: [{
        name: 'missing',
        tier: 'optional',
        defaultSelected: false,
        requiredWhen: '合成场景。',
        reason: '用于合成测试。',
        when: '合成场景。',
      }],
    }, null, 2)}\n`,
  );
  await assert.rejects(
    recommendSkills({ repoRoot: fakeRepo }),
    (error) => error instanceof FoundationError && error.code === 'invalid-skill-recommendations',
  );

  await writeFile(recommendationsPath, `${JSON.stringify({ ...base, skills: [] }, null, 2)}\n`);
  await assert.rejects(
    recommendSkills({ repoRoot: fakeRepo }),
    (error) => error instanceof FoundationError && error.code === 'invalid-skill-recommendations',
  );

  await writeFile(
    recommendationsPath,
    `${JSON.stringify({
      ...base,
      skills: [{ ...base.skills[0], defaultSelected: false }],
    }, null, 2)}\n`,
  );
  await assert.rejects(
    recommendSkills({ repoRoot: fakeRepo }),
    (error) => error instanceof FoundationError && error.code === 'invalid-skill-recommendations',
  );
});

test('存量项目显式 full Profile 串联 Starter、Knowledge、完整 Skill Distribution 与 Context', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  assert.match(await readFile(path.join(target, 'knowledge', 'README.md'), 'utf8'), /接入后的项目导航/u);
  assert.match(await readFile(path.join(target, 'AGENTS.md'), 'utf8'), /knowledge\/README\.md/u);

  const sourceContent = await readFile(path.join(target, 'AGENTS.md'), 'utf8');
  const knowledgeEntry = syntheticKnowledgeEntry({
    id: 'adoption-boundary',
    status: 'current',
    scope: ['src/app/'],
    sourceContent,
  });
  await mkdir(path.join(target, 'src', 'app'), { recursive: true });
  await writeFile(path.join(target, 'src', 'app', 'entry.js'), 'export const ready = true;\n');
  await writeFile(path.join(target, 'src', 'app', 'generated.js'), 'export const generated = true;\n');
  await writeFile(path.join(target, 'knowledge', 'adoption-boundary.md'), '# 合成采用边界\n');
  await writeFile(
    path.join(target, 'knowledge', 'registry.json'),
    `${JSON.stringify({ schemaVersion: 1, entries: [knowledgeEntry] }, null, 2)}\n`,
  );
  await writeFile(
    path.join(target, 'knowledge', 'code-entry-map.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          task_type: '修改合成应用入口',
          start_paths: ['src/app/entry.js'],
          module_rules: ['AGENTS.md'],
          knowledge: ['adoption-boundary'],
          exclude_by_default: ['src/app/generated.js'],
        },
      ],
    }, null, 2)}\n`,
  );

  const availableSkills = await discoverSkills();
  const distributionPlan = await planDistribution({ target, profile: 'full' });
  assert.equal(distributionPlan.ok, true);
  assert.deepEqual(
    distributionPlan.items.map(({ name }) => name),
    availableSkills.map(({ name }) => name),
  );
  assert.ok(distributionPlan.items.every(({ action }) => action === 'add'));
  assert.equal((await applyDistribution({ target, profile: 'full' })).status, 'applied');
  assert.equal((await verifyDistribution({ target, profile: 'full' })).status, 'pass');
  const state = JSON.parse(await readFile(path.join(target, '.agent-foundation', 'installed-skills.json'), 'utf8'));
  assert.equal(state.foundationVersion, JSON.parse(await readFile(path.resolve('package.json'), 'utf8')).version);
  assert.equal(state.distributionProfile, 'full');
  assert.deepEqual(Object.keys(state.records).sort(), availableSkills.map(({ name }) => name));
  const record = state.records['project-context-bootstrap'];
  assert.equal(record.host, 'open-agent');
  assert.equal(record.path, '.agents/skills/project-context-bootstrap');
  assert.match(record.digest, /^sha256:[a-f0-9]{64}$/u);
  assert.match(
    await readFile(path.join(target, record.path, 'SKILL.md'), 'utf8'),
    /name: project-context-bootstrap/u,
  );
  assert.match(
    await readFile(path.join(target, record.path, 'assets', 'context-bootstrap-report-template.md'), 'utf8'),
    /needs-project-config/u,
  );
  for (const installed of Object.values(state.records)) {
    await assert.rejects(readFile(path.join(target, installed.path, 'evals', 'rubric.md')), { code: 'ENOENT' });
    await assert.rejects(readFile(path.join(target, installed.path, 'tests', 'test.mjs')), { code: 'ENOENT' });
  }

  const doctor = await doctorProject(target);
  assert.equal(doctor.status, 'pass', JSON.stringify(doctor, null, 2));
  assert.deepEqual(
    doctor.checks.filter(({ code }) => code === 'installed-skill').map(({ name }) => name).sort(),
    availableSkills.map(({ name }) => name),
  );
  assert.equal((await checkKnowledgeGovernance(target)).status, 'pass');

  const context = await resolveProjectContext(target, {
    taskType: '修改合成应用入口',
    paths: ['src/app/entry.js'],
  });
  assert.deepEqual(context.activeSpecs, []);
  assert.deepEqual(context.knowledge.map(({ id }) => id), ['adoption-boundary']);
  assert.deepEqual(context.loadPlan, ['AGENTS.md', 'knowledge/adoption-boundary.md']);
  assert.deepEqual(context.excludeByDefault, ['src/app/generated.js']);
});

test('Install 不覆盖未纳管的同名目录', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  const destination = path.join(target, '.agents', 'skills', 'specflow');
  await mkdir(destination, { recursive: true });
  await writeFile(path.join(destination, 'KEEP.txt'), 'user-owned');

  await assert.rejects(
    installSkill({ target, name: 'specflow' }),
    (error) => error instanceof FoundationError && error.code === 'skill-conflict',
  );
  assert.equal(await readFile(path.join(destination, 'KEEP.txt'), 'utf8'), 'user-owned');
});

test('Update 检测用户修改并保持目标内容不变', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  await initProject(target);
  await installSkill({ target, name: 'specflow' });
  const skillFile = path.join(target, '.agents', 'skills', 'specflow', 'SKILL.md');
  await writeFile(skillFile, `${await readFile(skillFile, 'utf8')}\n用户本地修改\n`);
  const before = await readFile(skillFile, 'utf8');

  await assert.rejects(
    updateSkill({ target, name: 'specflow' }),
    (error) => error instanceof FoundationError && error.code === 'skill-conflict',
  );
  assert.equal(await readFile(skillFile, 'utf8'), before);
  assert.equal((await doctorProject(target)).ok, false);
});

test('Update 只更新已纳管且未被用户修改的 Skill', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  const fakeRepo = path.join(root, 'source');
  const sourceSkill = await makeFakeSkillRepo(fakeRepo, '# 第一版\n');
  await initProject(target);
  await installSkill({ target, name: 'demo-skill', repoRoot: fakeRepo });

  await writeFile(
    path.join(sourceSkill, 'SKILL.md'),
    '---\nname: demo-skill\ndescription: 在合成测试中执行一个通用演示任务。\n---\n\n# 第二版\n',
  );
  const plan = await planSkill({ target, name: 'demo-skill', operation: 'update', repoRoot: fakeRepo });
  assert.equal(plan.action, 'update');
  const updated = await updateSkill({ target, name: 'demo-skill', repoRoot: fakeRepo });
  assert.equal(updated.status, 'updated');
  assert.match(await readFile(path.join(target, '.agents', 'skills', 'demo-skill', 'SKILL.md'), 'utf8'), /第二版/u);
  assert.equal((await doctorProject(target)).ok, true);
});

test('Distribution Manifest 以内容摘要执行 Plan、Apply 和 Verify', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  const fakeRepo = path.join(root, 'source');
  await makeFakeSkillRepo(fakeRepo);
  const source = await checkSkill('demo-skill', { repoRoot: fakeRepo });
  await mkdir(path.join(fakeRepo, 'distribution'), { recursive: true });
  await writeFile(
    path.join(fakeRepo, 'distribution', 'manifest.yaml'),
    [
      'version: 1',
      'skills:',
      '  - name: demo-skill',
      '    source: skills/demo-skill',
      '    version:',
      '      type: content-hash',
      `      value: ${source.digest}`,
      '    distributable: true',
      '    required_files:',
      '      - SKILL.md',
      '    optional_resources: []',
      '',
    ].join('\n'),
  );
  await initProject(target);

  const plan = await planDistribution({ target, repoRoot: fakeRepo });
  assert.equal(plan.ok, true);
  assert.equal(plan.items[0].action, 'add');
  assert.equal(plan.updateGuard.action, 'add');
  const applied = await applyDistribution({ target, repoRoot: fakeRepo });
  assert.equal(applied.status, 'applied');
  assert.equal(applied.updateGuard.status, 'installed');
  const verification = await verifyDistribution({ target, repoRoot: fakeRepo });
  assert.equal(verification.status, 'pass');
  assert.ok(verification.checks.some(({ code, mode }) =>
    code === 'distribution-update-guard' && mode === 'consumer-copy'));
  const statePath = path.join(target, '.agent-foundation', 'installed-skills.json');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(state.foundationVersion, '9.9.9');
  assert.match(state.updateGuardDigest, /^sha256:[a-f0-9]{64}$/u);
  assert.match(
    await readFile(path.join(target, '.agent-foundation', 'update-guard.mjs'), 'utf8'),
    /runManagedSkillUpdate/u,
  );
  delete state.foundationVersion;
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`);
  const legacyVerification = await verifyDistribution({ target, repoRoot: fakeRepo });
  assert.ok(legacyVerification.errors.some(({ code }) => code === 'distribution-foundation-version-mismatch'));
  assert.equal((await applyDistribution({ target, repoRoot: fakeRepo })).status, 'applied');
  assert.equal((await verifyDistribution({ target, repoRoot: fakeRepo })).status, 'pass');

  const skillPath = path.join(fakeRepo, 'skills', 'demo-skill', 'SKILL.md');
  await writeFile(skillPath, `${await readFile(skillPath, 'utf8')}\nchanged\n`);
  await assert.rejects(
    planDistribution({ target, repoRoot: fakeRepo }),
    (error) => error instanceof FoundationError && error.code === 'distribution-source-mismatch',
  );
  assert.equal((await verifyDistribution({ target, repoRoot: fakeRepo })).ok, false);
});

test('Upgrade 复用 Distribution 完成版本迁移、升级、幂等与降级阻断', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  const freshTarget = path.join(root, 'fresh-project');
  const fakeRepo = path.join(root, 'source');
  const sourceSkill = await makeFakeSkillRepo(fakeRepo, '# 第一版\n');
  const manifestPath = path.join(fakeRepo, 'distribution', 'manifest.yaml');
  await mkdir(path.dirname(manifestPath), { recursive: true });
  const setVersion = (version) => writeFile(
    path.join(fakeRepo, 'package.json'),
    `${JSON.stringify({ name: 'synthetic-foundation', version, private: true })}\n`,
  );
  const refreshManifest = async () => writeFile(
    manifestPath,
    [
      'version: 1',
      'skills:',
      '  - name: demo-skill',
      '    source: skills/demo-skill',
      '    version:',
      '      type: content-hash',
      `      value: ${await digestRelativeFiles(sourceSkill, ['SKILL.md'])}`,
      '    distributable: true',
      '    required_files:',
      '      - SKILL.md',
      '    optional_resources: []',
      '',
    ].join('\n'),
  );

  await setVersion('1.0.0');
  await refreshManifest();
  await initProject(target);
  await initProject(freshTarget);
  assert.equal((await planUpgrade({ target: freshTarget, repoRoot: fakeRepo })).action, 'blocked');
  await assert.rejects(
    applyUpgrade({ target: freshTarget, repoRoot: fakeRepo }),
    (error) => error instanceof FoundationError && error.code === 'upgrade-conflict',
  );

  await applyDistribution({ target, repoRoot: fakeRepo });
  assert.equal((await planUpgrade({ target, repoRoot: fakeRepo })).action, 'noop');
  assert.equal((await applyUpgrade({ target, repoRoot: fakeRepo })).status, 'unchanged');

  const statePath = path.join(target, '.agent-foundation', 'installed-skills.json');
  const legacyState = JSON.parse(await readFile(statePath, 'utf8'));
  delete legacyState.foundationVersion;
  await writeFile(statePath, `${JSON.stringify(legacyState, null, 2)}\n`);
  assert.equal((await planUpgrade({ target, repoRoot: fakeRepo })).action, 'migrate');
  assert.equal((await applyUpgrade({ target, repoRoot: fakeRepo })).status, 'migrated');

  await setVersion('2.0.0');
  await writeFile(
    path.join(sourceSkill, 'SKILL.md'),
    '---\nname: demo-skill\ndescription: 在合成测试中执行一个通用演示任务。\n---\n\n# 第二版\n',
  );
  await refreshManifest();
  const upgradePlan = await planUpgrade({ target, repoRoot: fakeRepo });
  assert.equal(upgradePlan.action, 'upgrade');
  assert.equal(upgradePlan.installedFoundationVersion, '1.0.0');
  assert.equal(upgradePlan.foundationVersion, '2.0.0');
  assert.equal(upgradePlan.distribution.items[0].action, 'update');
  const upgraded = await applyUpgrade({ target, repoRoot: fakeRepo });
  assert.equal(upgraded.status, 'upgraded');
  assert.equal(upgraded.verification.status, 'pass');
  assert.match(await readFile(path.join(target, '.agents', 'skills', 'demo-skill', 'SKILL.md'), 'utf8'), /第二版/u);
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).foundationVersion, '2.0.0');

  const prereleaseState = JSON.parse(await readFile(statePath, 'utf8'));
  prereleaseState.foundationVersion = '2.1.0-beta.2';
  await writeFile(statePath, `${JSON.stringify(prereleaseState, null, 2)}\n`);
  await setVersion('2.1.0-beta.10');
  assert.equal((await planUpgrade({ target, repoRoot: fakeRepo })).action, 'upgrade');
  await setVersion('2.1.0');
  assert.equal((await planUpgrade({ target, repoRoot: fakeRepo })).action, 'upgrade');

  prereleaseState.foundationVersion = 'legacy-version';
  await writeFile(statePath, `${JSON.stringify(prereleaseState, null, 2)}\n`);
  const invalidVersion = await planUpgrade({ target, repoRoot: fakeRepo });
  assert.ok(invalidVersion.conflicts.some(({ type }) => type === 'invalid-installed-foundation-version'));

  prereleaseState.foundationVersion = '2.0.0';
  await writeFile(statePath, `${JSON.stringify(prereleaseState, null, 2)}\n`);

  await setVersion('1.5.0');
  const downgrade = await planUpgrade({ target, repoRoot: fakeRepo });
  assert.equal(downgrade.action, 'blocked');
  assert.ok(downgrade.conflicts.some(({ type }) => type === 'foundation-downgrade-not-supported'));
  await assert.rejects(
    applyUpgrade({ target, repoRoot: fakeRepo }),
    (error) => error instanceof FoundationError && error.code === 'upgrade-conflict',
  );
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).foundationVersion, '2.0.0');
});

test('Upgrade 保留用户修改并透传 Distribution 冲突', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  const fakeRepo = path.join(root, 'source');
  const sourceSkill = await makeFakeSkillRepo(fakeRepo, '# 第一版\n');
  const manifestPath = path.join(fakeRepo, 'distribution', 'manifest.yaml');
  await mkdir(path.dirname(manifestPath), { recursive: true });
  const writeManifest = async (version) => {
    await writeFile(path.join(fakeRepo, 'package.json'), `{"name":"synthetic-foundation","version":"${version}"}\n`);
    await writeFile(
      manifestPath,
      [
        'version: 1',
        'skills:',
        '  - name: demo-skill',
        '    source: skills/demo-skill',
        '    version:',
        '      type: content-hash',
        `      value: ${await digestRelativeFiles(sourceSkill, ['SKILL.md'])}`,
        '    distributable: true',
        '    required_files:',
        '      - SKILL.md',
        '    optional_resources: []',
        '',
      ].join('\n'),
    );
  };
  await writeManifest('1.0.0');
  await initProject(target);
  await applyDistribution({ target, repoRoot: fakeRepo });
  const installedSkill = path.join(target, '.agents', 'skills', 'demo-skill', 'SKILL.md');
  await writeFile(installedSkill, `${await readFile(installedSkill, 'utf8')}\n用户修改\n`);
  const before = await readFile(installedSkill, 'utf8');
  await writeFile(path.join(sourceSkill, 'SKILL.md'), `${await readFile(path.join(sourceSkill, 'SKILL.md'), 'utf8')}\n第二版\n`);
  await writeManifest('2.0.0');

  const plan = await planUpgrade({ target, repoRoot: fakeRepo });
  assert.equal(plan.action, 'blocked');
  assert.ok(plan.conflicts.some(({ type }) => type === 'user-modified-skill'));
  await assert.rejects(
    applyUpgrade({ target, repoRoot: fakeRepo }),
    (error) => error instanceof FoundationError && error.code === 'upgrade-conflict',
  );
  assert.equal(await readFile(installedSkill, 'utf8'), before);
});

test('Foundation 生产者 Source Link 即时读取源码且不改变采用方复制契约', async () => {
  const root = await makeTemporaryRoot();
  const sourceRepo = path.join(root, 'source');
  await initProject(sourceRepo);
  const sourceSkill = await makeFakeSkillRepo(sourceRepo, '# 第一版\n');
  const manifestPath = path.join(sourceRepo, 'distribution', 'manifest.yaml');
  await mkdir(path.dirname(manifestPath), { recursive: true });
  const writeManifest = async (digest) => writeFile(
    manifestPath,
    [
      'version: 1',
      'skills:',
      '  - name: demo-skill',
      '    source: skills/demo-skill',
      '    version:',
      '      type: content-hash',
      `      value: ${digest}`,
      '    distributable: true',
      '    required_files:',
      '      - SKILL.md',
      '    optional_resources: []',
      '',
    ].join('\n'),
  );
  const projectManifestPath = path.join(sourceRepo, 'agent-foundation.json');
  const projectManifest = JSON.parse(await readFile(projectManifestPath, 'utf8'));
  projectManifest.integrations[0].configRef = 'foundation-source://skills';
  await writeFile(projectManifestPath, `${JSON.stringify(projectManifest, null, 2)}\n`);
  const firstDigest = await digestRelativeFiles(sourceSkill, ['SKILL.md']);
  await writeManifest(firstDigest);

  const initialPlan = await planDistribution({ target: sourceRepo, repoRoot: sourceRepo });
  assert.equal(initialPlan.runtimeMode, 'source-link');
  assert.equal(initialPlan.profile, 'full');
  assert.equal(initialPlan.profileSource, 'source-runtime');
  assert.equal(initialPlan.sourceLinkAction, 'add');
  await assert.rejects(
    planDistribution({ target: sourceRepo, repoRoot: sourceRepo, profile: 'core' }),
    (error) => error instanceof FoundationError && error.code === 'source-runtime-profile-not-supported',
  );
  assert.equal((await applyDistribution({ target: sourceRepo, repoRoot: sourceRepo })).status, 'applied');
  const sourceState = JSON.parse(
    await readFile(path.join(sourceRepo, '.agent-foundation', 'installed-skills.json'), 'utf8'),
  );
  assert.equal(sourceState.distributionProfile, 'full');
  const runtimeRoot = path.join(sourceRepo, '.agents', 'skills');
  assert.equal((await lstat(runtimeRoot)).isSymbolicLink(), true);
  assert.equal(await readlink(runtimeRoot), '../skills');
  assert.match(await readFile(path.join(runtimeRoot, 'demo-skill', 'SKILL.md'), 'utf8'), /第一版/u);
  assert.equal((await verifyDistribution({ target: sourceRepo, repoRoot: sourceRepo })).status, 'pass');

  await writeFile(
    path.join(sourceSkill, 'SKILL.md'),
    '---\nname: demo-skill\ndescription: 在合成测试中执行一个通用演示任务。\n---\n\n# 第二版\n',
  );
  assert.match(await readFile(path.join(runtimeRoot, 'demo-skill', 'SKILL.md'), 'utf8'), /第二版/u);
  assert.ok((await verifyDistribution({ target: sourceRepo, repoRoot: sourceRepo })).errors.some(
    ({ code }) => code === 'distribution-source-mismatch',
  ));
  const secondDigest = await digestRelativeFiles(sourceSkill, ['SKILL.md']);
  await writeManifest(secondDigest);
  const updated = await verifyDistribution({ target: sourceRepo, repoRoot: sourceRepo });
  assert.equal(updated.status, 'pass', JSON.stringify(updated));
  assert.equal((await planDistribution({ target: sourceRepo, repoRoot: sourceRepo })).sourceLinkAction, 'noop');

  await rm(runtimeRoot, { force: true });
  await symlink('../knowledge', runtimeRoot, 'dir');
  const blocked = await planDistribution({ target: sourceRepo, repoRoot: sourceRepo });
  assert.equal(blocked.status, 'blocked');
  assert.ok(blocked.conflicts.some(({ type }) => type === 'source-link-target-mismatch'));

  const adopter = path.join(root, 'adopter');
  await initProject(adopter);
  const adopterManifestPath = path.join(adopter, 'agent-foundation.json');
  const adopterManifest = JSON.parse(await readFile(adopterManifestPath, 'utf8'));
  adopterManifest.integrations[0].configRef = 'foundation-source://skills';
  await writeFile(adopterManifestPath, `${JSON.stringify(adopterManifest, null, 2)}\n`);
  await assert.rejects(
    planDistribution({ target: adopter, repoRoot: sourceRepo }),
    (error) => error instanceof FoundationError && error.code === 'source-runtime-requires-repository-root',
  );
});

test('生产者 Source Link 只迁移摘要一致的既有受管副本', async () => {
  const root = await makeTemporaryRoot();
  const prepare = async (name) => {
    const sourceRepo = path.join(root, name);
    await initProject(sourceRepo);
    const sourceSkill = await makeFakeSkillRepo(sourceRepo);
    const digest = await digestRelativeFiles(sourceSkill, ['SKILL.md']);
    await mkdir(path.join(sourceRepo, 'distribution'), { recursive: true });
    await writeFile(
      path.join(sourceRepo, 'distribution', 'manifest.yaml'),
      [
        'version: 1',
        'skills:',
        '  - name: demo-skill',
        '    source: skills/demo-skill',
        '    version:',
        '      type: content-hash',
        `      value: ${digest}`,
        '    distributable: true',
        '    required_files:',
        '      - SKILL.md',
        '    optional_resources: []',
        '',
      ].join('\n'),
    );
    assert.equal((await applyDistribution({ target: sourceRepo, repoRoot: sourceRepo })).runtimeMode, 'copy');
    const projectManifestPath = path.join(sourceRepo, 'agent-foundation.json');
    const projectManifest = JSON.parse(await readFile(projectManifestPath, 'utf8'));
    projectManifest.integrations[0].configRef = 'foundation-source://skills';
    await writeFile(projectManifestPath, `${JSON.stringify(projectManifest, null, 2)}\n`);
    return sourceRepo;
  };

  const clean = await prepare('clean');
  const cleanPlan = await planDistribution({ target: clean, repoRoot: clean });
  assert.equal(cleanPlan.sourceLinkAction, 'replace-managed-copy');
  assert.equal(cleanPlan.updateGuard.action, 'remove-managed');
  assert.equal((await applyDistribution({ target: clean, repoRoot: clean })).status, 'applied');
  assert.equal((await lstat(path.join(clean, '.agents', 'skills'))).isSymbolicLink(), true);
  await assert.rejects(readFile(path.join(clean, '.agent-foundation', 'update-guard.mjs')), { code: 'ENOENT' });
  const cleanState = JSON.parse(
    await readFile(path.join(clean, '.agent-foundation', 'installed-skills.json'), 'utf8'),
  );
  assert.equal(cleanState.updateGuardDigest, undefined);
  const cleanVerification = await verifyDistribution({ target: clean, repoRoot: clean });
  assert.ok(cleanVerification.checks.some(({ code, mode }) =>
    code === 'distribution-update-guard' && mode === 'producer-skip'));

  const modified = await prepare('modified');
  await writeFile(
    path.join(modified, '.agents', 'skills', 'demo-skill', 'SKILL.md'),
    `${await readFile(path.join(modified, '.agents', 'skills', 'demo-skill', 'SKILL.md'), 'utf8')}\n用户修改\n`,
  );
  const blocked = await planDistribution({ target: modified, repoRoot: modified });
  assert.equal(blocked.status, 'blocked');
  assert.ok(blocked.conflicts.some(({ type }) => type === 'source-runtime-target-conflict'));
  assert.equal((await lstat(path.join(modified, '.agents', 'skills'))).isDirectory(), true);
});

test('Distribution Update 只清理摘要一致的旧受管文件并阻断用户修改和未知文件', async () => {
  const root = await makeTemporaryRoot();
  const fakeRepo = path.join(root, 'source');
  const sourceSkill = await makeFakeSkillRepo(fakeRepo, '[运行时说明](references/runtime.md)\n');
  await mkdir(path.join(sourceSkill, 'references'));
  await mkdir(path.join(sourceSkill, 'evals'));
  await mkdir(path.join(sourceSkill, 'tests'));
  await writeFile(path.join(sourceSkill, 'references', 'runtime.md'), '# Runtime\n');
  await writeFile(path.join(sourceSkill, 'evals', 'case.md'), '# Author eval\n');
  await writeFile(path.join(sourceSkill, 'tests', 'test.mjs'), 'export const authorTest = true;\n');
  const manifestPath = path.join(fakeRepo, 'distribution', 'manifest.yaml');
  await mkdir(path.dirname(manifestPath), { recursive: true });
  const writeManifest = async (digest, resources) => writeFile(
    manifestPath,
    [
      'version: 1',
      'skills:',
      '  - name: demo-skill',
      '    source: skills/demo-skill',
      '    version:',
      '      type: content-hash',
      `      value: ${digest}`,
      '    distributable: true',
      '    required_files:',
      '      - SKILL.md',
      ...(resources.length ? ['    optional_resources:', ...resources.map((resource) => `      - ${resource}`)] : ['    optional_resources: []']),
      '',
    ].join('\n'),
  );

  const fullSource = await checkSkill('demo-skill', { repoRoot: fakeRepo });
  await writeManifest(fullSource.digest, ['references', 'evals', 'tests']);
  const targets = ['clean', 'modified', 'unknown'].map((name) => path.join(root, name));
  for (const target of targets) {
    await initProject(target);
    assert.equal((await applyDistribution({ target, repoRoot: fakeRepo })).status, 'applied');
  }
  const destination = (target) => path.join(target, '.agents', 'skills', 'demo-skill');
  await writeFile(
    path.join(destination(targets[1]), 'SKILL.md'),
    `${await readFile(path.join(destination(targets[1]), 'SKILL.md'), 'utf8')}\n用户修改\n`,
  );
  await writeFile(path.join(destination(targets[2]), 'KEEP.txt'), 'unknown file\n');

  const runtimeFiles = ['SKILL.md', path.join('references', 'runtime.md')];
  await writeManifest(await digestRelativeFiles(sourceSkill, runtimeFiles), ['references']);
  assert.equal((await applyDistribution({ target: targets[0], repoRoot: fakeRepo })).status, 'applied');
  await assert.rejects(readFile(path.join(destination(targets[0]), 'evals', 'case.md')), { code: 'ENOENT' });
  await assert.rejects(readFile(path.join(destination(targets[0]), 'tests', 'test.mjs')), { code: 'ENOENT' });
  assert.equal((await verifyDistribution({ target: targets[0], repoRoot: fakeRepo })).status, 'pass');

  for (const target of targets.slice(1)) {
    const plan = await planDistribution({ target, repoRoot: fakeRepo });
    assert.equal(plan.status, 'blocked');
    assert.ok(plan.conflicts.some(({ type }) => type === 'user-modified-skill'));
  }
  assert.match(await readFile(path.join(destination(targets[1]), 'SKILL.md'), 'utf8'), /用户修改/u);
  assert.equal(await readFile(path.join(destination(targets[2]), 'KEEP.txt'), 'utf8'), 'unknown file\n');
});

test('未知 Skill 和 Symlink 目标均在写入前阻断', async () => {
  const root = await makeTemporaryRoot();
  const target = path.join(root, 'project');
  const outside = path.join(root, 'outside');
  await initProject(target);
  await mkdir(outside);

  await assert.rejects(
    installSkill({ target, name: 'missing-skill' }),
    (error) => error instanceof FoundationError && error.code === 'skill-not-found',
  );
  await mkdir(path.join(target, '.agents'));
  await symlink(outside, path.join(target, '.agents', 'skills'));
  await assert.rejects(
    installSkill({ target, name: 'specflow' }),
    (error) => error instanceof FoundationError && error.code === 'unsafe-symlink',
  );
  assert.deepEqual(await readdirNames(outside), []);
});
