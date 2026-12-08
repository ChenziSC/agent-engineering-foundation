import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { FoundationError, checkChangeGate, initProject, inspectSourceControlSnapshot } from '../src/harness.mjs';
import { finalizeArchiveReceipt, stringifyYamlSubset } from '../src/specflow/archive-receipt.mjs';
import {
  makeTemporaryRoot,
  runCli,
  runGit,
  syntheticReceiptCandidate,
  writeSyntheticGateSpec,
} from './helpers/harness-test-helpers.mjs';

test('本地 Git Provider 生成稳定 Merge Candidate 摘要并阻断纳入范围的未提交改动', async () => {
  const root = await makeTemporaryRoot();
  await mkdir(path.join(root, 'src', 'generated'), { recursive: true });
  await mkdir(path.join(root, 'docs'));
  runGit(root, ['init']);
  runGit(root, ['config', 'user.name', 'Synthetic Tester']);
  runGit(root, ['config', 'user.email', 'synthetic@example.invalid']);
  await writeFile(path.join(root, 'src', 'a.mjs'), 'export const value = 1;\n');
  await writeFile(path.join(root, 'src', 'b.mjs'), 'export const stable = true;\n');
  await writeFile(path.join(root, 'src', 'generated', 'auto.mjs'), 'export const generated = 1;\n');
  await writeFile(path.join(root, 'docs', 'guide.md'), '# Guide\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'baseline']);
  const baseRevision = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();

  await writeFile(path.join(root, 'src', 'a.mjs'), 'export const value = 2;\n');
  runGit(root, ['mv', 'src/b.mjs', 'src/c.mjs']);
  await writeFile(path.join(root, 'src', 'generated', 'auto.mjs'), 'export const generated = 2;\n');
  await writeFile(path.join(root, 'docs', 'guide.md'), '# Changed guide\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'feature']);
  const objectStateBefore = runGit(root, ['count-objects', '-v']).stdout;

  const first = await inspectSourceControlSnapshot(root, {
    baseRevision,
    includePaths: ['src/'],
    excludePaths: ['src/generated/'],
  });
  const second = await inspectSourceControlSnapshot(root, {
    baseRevision,
    includePaths: ['./src'],
    excludePaths: ['./src/generated'],
  });
  assert.equal(first.snapshot.scope, 'merge-candidate');
  assert.equal(first.snapshot.baseRevision, baseRevision);
  assert.match(first.snapshot.sourceRevision, /^[0-9a-f]{40,64}$/u);
  assert.match(first.snapshot.change.digest, /^sha256:[0-9a-f]{64}$/u);
  assert.equal(first.snapshot.change.digest, second.snapshot.change.digest);
  assert.deepEqual(first.snapshot.change.includes, ['src']);
  assert.deepEqual(first.snapshot.change.excludes, ['src/generated']);
  assert.deepEqual(
    first.snapshot.evidence.changes.flatMap((change) => change.paths.map((entry) => entry.path)),
    ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'],
  );
  const rename = first.snapshot.evidence.changes.find((change) => change.status.startsWith('R'));
  assert.equal(rename.paths[0].objectId, null);
  assert.match(rename.paths[1].objectId, /^[0-9a-f]{40,64}$/u);
  const cli = runCli([
    'source-control',
    'inspect',
    '--target',
    root,
    '--base',
    baseRevision,
    '--include',
    'src',
    '--exclude',
    'src/generated',
  ]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.json.snapshot.change.digest, first.snapshot.change.digest);
  assert.equal(runGit(root, ['count-objects', '-v']).stdout, objectStateBefore);

  await writeFile(path.join(root, 'src', 'generated', 'auto.mjs'), 'export const generated = 3;\n');
  assert.equal(
    (await inspectSourceControlSnapshot(root, { baseRevision, includePaths: ['src'], excludePaths: ['src/generated'] })).ok,
    true,
  );
  await writeFile(path.join(root, 'src', 'a.mjs'), 'export const value = 3;\n');
  await assert.rejects(
    inspectSourceControlSnapshot(root, { baseRevision, includePaths: ['src'], excludePaths: ['src/generated'] }),
    (error) =>
      error instanceof FoundationError &&
      error.code === 'source-control-scope-dirty' &&
      error.details.paths.includes('src/a.mjs') &&
      !error.details.paths.includes('src/generated/auto.mjs'),
  );
});

test('本地 Git Provider 对冲突候选和未知 Provider 明确失败', async () => {
  const root = await makeTemporaryRoot();
  runGit(root, ['init']);
  runGit(root, ['config', 'user.name', 'Synthetic Tester']);
  runGit(root, ['config', 'user.email', 'synthetic@example.invalid']);
  await writeFile(path.join(root, 'shared.txt'), 'baseline\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'baseline']);
  const baseline = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();

  runGit(root, ['switch', '-c', 'feature']);
  await writeFile(path.join(root, 'shared.txt'), 'feature\n');
  runGit(root, ['commit', '-am', 'feature change']);
  const feature = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();
  runGit(root, ['switch', '-c', 'target', baseline]);
  await writeFile(path.join(root, 'shared.txt'), 'target\n');
  runGit(root, ['commit', '-am', 'target change']);
  const target = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();

  await assert.rejects(
    inspectSourceControlSnapshot(root, { baseRevision: target, sourceRevision: feature }),
    (error) => error instanceof FoundationError && error.code === 'merge-candidate-conflict',
  );
  await assert.rejects(
    inspectSourceControlSnapshot(root, { baseRevision: target, provider: 'missing-provider' }),
    (error) => error instanceof FoundationError && error.code === 'source-control-provider-unavailable',
  );
});

test('Change Gate 允许候选显式关联一个范围匹配的 Active Spec', async () => {
  const root = await makeTemporaryRoot();
  await initProject(root);
  await mkdir(path.join(root, 'src', 'demo'), { recursive: true });
  await writeFile(path.join(root, 'src', 'demo', 'index.mjs'), 'export const value = 1;\n');
  runGit(root, ['init']);
  runGit(root, ['config', 'user.name', 'Synthetic Tester']);
  runGit(root, ['config', 'user.email', 'synthetic@example.invalid']);
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'baseline']);
  const baseRevision = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();

  const specId = 'synthetic-change-gate';
  const { specDirectory, meta } = await writeSyntheticGateSpec(root, { id: specId, scope: ['docs/'] });
  await writeFile(path.join(root, 'src', 'demo', 'index.mjs'), 'export const value = 2;\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'feature with active spec']);
  const wrongScope = await checkChangeGate(root, { baseRevision, specId });
  assert.equal(wrongScope.status, 'blocked');
  assert.ok(wrongScope.errors.some((error) => error.code === 'change-gate-spec-scope-mismatch'));

  meta.scope = ['src/demo/'];
  await writeFile(path.join(specDirectory, 'meta.yaml'), stringifyYamlSubset(meta));
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'align synthetic scope']);
  const passed = await checkChangeGate(root, { baseRevision, specId });
  assert.equal(passed.status, 'pass');
  assert.equal(passed.evidence.association.mode, 'spec');
  assert.deepEqual(passed.evidence.association.specIds, [specId]);
  assert.deepEqual(passed.evidence.association.implementationPaths, ['src/demo/index.mjs']);
  assert.match(passed.evidence.gateDigest, /^sha256:[a-f0-9]{64}$/u);
  const prematureDelivery = await checkChangeGate(root, { baseRevision, specId, phase: 'delivery' });
  assert.ok(prematureDelivery.errors.some((error) => error.code === 'change-gate-spec-not-archived'));

  const cli = runCli([
    'change',
    'gate',
    'check',
    '--target',
    root,
    '--base',
    baseRevision,
    '--spec-id',
    specId,
  ]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.json.evidence.gateDigest, passed.evidence.gateDigest);
});

test('Change Gate 使用多个 Active Spec 的 Scope 并集覆盖完整候选', async () => {
  const root = await makeTemporaryRoot();
  await initProject(root);
  await mkdir(path.join(root, 'src', 'product'), { recursive: true });
  await mkdir(path.join(root, 'src', 'platform'), { recursive: true });
  await writeFile(path.join(root, 'src', 'product', 'index.mjs'), 'export const product = 1;\n');
  await writeFile(path.join(root, 'src', 'platform', 'index.mjs'), 'export const platform = 1;\n');
  runGit(root, ['init']);
  runGit(root, ['config', 'user.name', 'Synthetic Tester']);
  runGit(root, ['config', 'user.email', 'synthetic@example.invalid']);
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'baseline']);
  const baseRevision = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();

  await writeSyntheticGateSpec(root, { id: 'product-change', scope: ['src/product/', 'src/shared/'] });
  await writeSyntheticGateSpec(root, { id: 'platform-change', scope: ['src/platform/', 'src/shared/'] });
  await writeFile(path.join(root, 'src', 'product', 'index.mjs'), 'export const product = 2;\n');
  await writeFile(path.join(root, 'src', 'platform', 'index.mjs'), 'export const platform = 2;\n');
  await mkdir(path.join(root, 'src', 'shared'), { recursive: true });
  await writeFile(path.join(root, 'src', 'shared', 'index.mjs'), 'export const shared = true;\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'coupled product and platform changes']);

  const incomplete = await checkChangeGate(root, { baseRevision, specIds: ['product-change'] });
  assert.equal(incomplete.status, 'blocked');
  const uncoveredPaths = incomplete.errors.find(
    (error) => error.code === 'change-gate-spec-scope-mismatch',
  ).paths;
  assert.ok(uncoveredPaths.includes('specs/platform-change/meta.yaml'));
  assert.ok(uncoveredPaths.includes('src/platform/index.mjs'));

  const passed = await checkChangeGate(root, {
    baseRevision,
    specIds: ['product-change', 'platform-change'],
  });
  assert.equal(passed.status, 'pass', JSON.stringify(passed));
  assert.deepEqual(passed.evidence.association.specIds, ['platform-change', 'product-change']);
  assert.deepEqual(passed.evidence.association.specs, [
    { specId: 'platform-change', status: 'in-progress' },
    { specId: 'product-change', status: 'in-progress' },
  ]);
  assert.deepEqual(passed.evidence.association.implementationPaths, [
    'src/platform/index.mjs',
    'src/product/index.mjs',
    'src/shared/index.mjs',
  ]);

  const cli = runCli([
    'change',
    'gate',
    'check',
    '--target',
    root,
    '--base',
    baseRevision,
    '--spec-id',
    'product-change',
    '--spec-id',
    'platform-change',
  ]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.json.evidence.gateDigest, passed.evidence.gateDigest);
});

test('Change Gate 的无 Spec 豁免只接受受控类型和可由路径证明的完整候选', async () => {
  const root = await makeTemporaryRoot();
  await initProject(root);
  await mkdir(path.join(root, 'docs'));
  await writeFile(path.join(root, 'docs', 'guide.md'), '# Initial\n');
  runGit(root, ['init']);
  runGit(root, ['config', 'user.name', 'Synthetic Tester']);
  runGit(root, ['config', 'user.email', 'synthetic@example.invalid']);
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'baseline']);
  const baseRevision = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();

  await writeFile(path.join(root, 'docs', 'guide.md'), '# Updated\n');
  runGit(root, ['commit', '-am', 'docs change']);
  const passed = await checkChangeGate(root, { baseRevision, exemption: 'docs-only', phase: 'delivery' });
  assert.equal(passed.status, 'pass');
  assert.deepEqual(passed.evidence.changedPaths, ['docs/guide.md']);

  const ambiguous = await checkChangeGate(root, {
    baseRevision,
    specId: 'synthetic-spec',
    exemption: 'docs-only',
  });
  assert.ok(ambiguous.errors.some((error) => error.code === 'change-gate-association-required'));
  const unknown = await checkChangeGate(root, { baseRevision, exemption: 'copy-only' });
  assert.ok(unknown.errors.some((error) => error.code === 'invalid-change-gate-exemption'));

  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'index.mjs'), 'export const changed = true;\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'behavior change']);
  const mixed = await checkChangeGate(root, { baseRevision, exemption: 'docs-only' });
  assert.equal(mixed.status, 'blocked');
  assert.deepEqual(
    mixed.errors.find((error) => error.code === 'change-gate-exemption-scope-mismatch').paths,
    ['src/index.mjs'],
  );
});

test('Delivery Change Gate 复核 Archived Receipt 与最终 Merge Candidate 摘要', async () => {
  const root = await makeTemporaryRoot();
  await initProject(root);
  await mkdir(path.join(root, 'src', 'delivery'), { recursive: true });
  await writeFile(path.join(root, 'src', 'delivery', 'index.mjs'), 'export const value = 1;\n');
  runGit(root, ['init']);
  runGit(root, ['config', 'user.name', 'Synthetic Tester']);
  runGit(root, ['config', 'user.email', 'synthetic@example.invalid']);
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'baseline']);
  const baseRevision = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();

  const specId = 'synthetic-delivery-gate';
  const { specDirectory } = await writeSyntheticGateSpec(root, { id: specId, scope: ['src/delivery/'] });
  await writeFile(path.join(root, 'src', 'delivery', 'index.mjs'), 'export const value = 2;\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'feature implementation']);
  const exclusion = `specs/${specId}`;
  const receiptSnapshot = (
    await inspectSourceControlSnapshot(root, { baseRevision, excludePaths: [exclusion] })
  ).snapshot;
  await writeFile(
    path.join(specDirectory, 'archive-receipt.candidate.yaml'),
    stringifyYamlSubset(syntheticReceiptCandidate({ specId, snapshot: receiptSnapshot })),
  );
  await finalizeArchiveReceipt(specDirectory, './archive-receipt.candidate.yaml');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'finalize delivery evidence']);

  const delivered = await checkChangeGate(root, {
    baseRevision,
    specId,
    phase: 'delivery',
    excludePaths: [exclusion],
  });
  assert.equal(delivered.status, 'pass', JSON.stringify(delivered));
  assert.equal(delivered.evidence.delivery[0].currentState, 'archived');
  assert.equal(delivered.evidence.delivery[0].receiptScopeDigest, receiptSnapshot.change.digest);

  await writeFile(path.join(root, 'src', 'delivery', 'index.mjs'), 'export const value = 3;\n');
  runGit(root, ['commit', '-am', 'stale implementation after receipt']);
  const stale = await checkChangeGate(root, {
    baseRevision,
    specId,
    phase: 'delivery',
    excludePaths: [exclusion],
  });
  assert.equal(stale.status, 'blocked');
  assert.ok(stale.errors.some((error) => error.code === 'change-gate-receipt-snapshot-mismatch'));
});

test('Delivery Change Gate 逐项复核多个 Archived Spec 对应同一候选', async () => {
  const root = await makeTemporaryRoot();
  await initProject(root);
  await mkdir(path.join(root, 'src', 'product'), { recursive: true });
  await mkdir(path.join(root, 'src', 'platform'), { recursive: true });
  await writeFile(path.join(root, 'src', 'product', 'index.mjs'), 'export const product = 1;\n');
  await writeFile(path.join(root, 'src', 'platform', 'index.mjs'), 'export const platform = 1;\n');
  runGit(root, ['init']);
  runGit(root, ['config', 'user.name', 'Synthetic Tester']);
  runGit(root, ['config', 'user.email', 'synthetic@example.invalid']);
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'baseline']);
  const baseRevision = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();

  const items = [
    { specId: 'product-delivery', scope: ['src/product/'] },
    { specId: 'platform-delivery', scope: ['src/platform/'] },
  ];
  for (const item of items) {
    const { specDirectory } = await writeSyntheticGateSpec(root, { id: item.specId, scope: item.scope });
    item.specDirectory = specDirectory;
  }
  await writeFile(path.join(root, 'src', 'product', 'index.mjs'), 'export const product = 2;\n');
  await writeFile(path.join(root, 'src', 'platform', 'index.mjs'), 'export const platform = 2;\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'joint implementation']);

  const excludePaths = items.map(({ specId }) => `specs/${specId}`);
  const receiptSnapshot = (
    await inspectSourceControlSnapshot(root, { baseRevision, excludePaths })
  ).snapshot;
  for (const { specId, specDirectory } of items) {
    await writeFile(
      path.join(specDirectory, 'archive-receipt.candidate.yaml'),
      stringifyYamlSubset(syntheticReceiptCandidate({ specId, snapshot: receiptSnapshot })),
    );
    await finalizeArchiveReceipt(specDirectory, './archive-receipt.candidate.yaml');
  }
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'finalize both delivery receipts']);

  const delivered = await checkChangeGate(root, {
    baseRevision,
    specIds: items.map(({ specId }) => specId),
    phase: 'delivery',
    excludePaths,
  });
  assert.equal(delivered.status, 'pass', JSON.stringify(delivered));
  assert.deepEqual(
    delivered.evidence.delivery.map(({ specId }) => specId),
    ['platform-delivery', 'product-delivery'],
  );
  assert.ok(
    delivered.evidence.delivery.every(
      ({ receiptScopeDigest }) => receiptScopeDigest === receiptSnapshot.change.digest,
    ),
  );
});
