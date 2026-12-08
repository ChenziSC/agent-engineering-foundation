import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { parsePullRequestAssociation } from '../../../.github/scripts/run-delivery-gate.mjs';

test('GitHub PR 严格选择 Spec 集合或既有 Exemption', () => {
  assert.deepEqual(
    parsePullRequestAssociation('说明\nSpec-IDs: beta-spec,alpha-spec\n更多说明'),
    { mode: 'spec', specIds: ['alpha-spec', 'beta-spec'] },
  );
  assert.deepEqual(
    parsePullRequestAssociation('说明\nSpec-Exemption: docs-only'),
    { mode: 'exemption', exemption: 'docs-only' },
  );
  assert.throws(() => parsePullRequestAssociation('没有事项声明'), /必须且只能声明一行/u);
  assert.throws(() => parsePullRequestAssociation('Spec-IDs: one\nSpec-IDs: two'), /必须且只能声明一行/u);
  assert.throws(() => parsePullRequestAssociation('Spec-IDs: one\nSpec-Exemption: docs-only'), /必须且只能声明一行/u);
  assert.throws(() => parsePullRequestAssociation('Spec-IDs: one,two,three,four'), /1～3/u);
  assert.throws(() => parsePullRequestAssociation('Spec-IDs: valid,../invalid'), /无效事项标识/u);
});

test('本仓真实 Workflow 串联 Continuous 与同 SHA Delivery Gate', async () => {
  const workflow = await readFile(path.resolve('.github/workflows/quality.yml'), 'utf8');
  for (const command of [
    'npm test',
    'npm run test:scale',
    'npm run check',
    'agent-foundation.mjs doctor --target .',
    'agent-foundation.mjs knowledge check --target .',
    'agent-foundation.mjs specflow check --target .',
    'node .github/scripts/run-delivery-gate.mjs',
  ]) assert.ok(workflow.includes(command), command);
  assert.doesNotMatch(workflow, /distribution verify/u);
  assert.match(workflow, /delivery:\s*\n\s+if: github\.event_name == 'pull_request'\s*\n\s+needs: verify/u);
  assert.match(workflow, /push:\s*\n\s+branches:\s*\n\s+- main/u);
  assert.match(workflow, /name: 确认门禁没有改写项目\s*\n\s+if: always\(\)/u);
  assert.match(workflow, /checks: read/u);
  assert.match(workflow, /actions: read/u);
  assert.match(workflow, /SOURCE_SHA: "\$\{\{ github\.event\.pull_request\.head\.sha \}\}"/u);
  assert.match(workflow, /REQUIRED_CHECK: "github-actions\/verify@\.github\/workflows\/quality\.yml"/u);
  assert.doesNotMatch(workflow, /--delivery-provider|--repository/u);
});

test('本仓保持纯 GitHub 源仓库定位，无 npm 发布链且改造指南零外部依赖', async () => {
  const packageJson = JSON.parse(await readFile(path.resolve('package.json'), 'utf8'));
  const install = await readFile(path.resolve('Install.md'), 'utf8');
  const readme = await readFile(path.resolve('README.md'), 'utf8');
  assert.equal(packageJson.private, true);
  assert.equal(packageJson.license, 'Apache-2.0');
  assert.equal(packageJson.publishConfig, undefined);
  assert.equal(packageJson.bin, undefined);
  assert.equal(existsSync(path.resolve('.github/workflows/release.yml')), false);
  assert.equal(existsSync(path.resolve('packages/harness/src/runtime/update-guard.mjs')), false);
  assert.equal(existsSync(path.resolve('distribution/manifest.yaml')), false);
  for (const content of [install, readme]) {
    assert.doesNotMatch(content, /npm exec --yes --package=agent-engineering-foundation/u);
    assert.doesNotMatch(content, /update-guard\.mjs/u);
  }
  assert.match(install, /L1 轻量档/u);
  assert.match(install, /L2 标准档/u);
  assert.match(install, /L3 严格治理档/u);
  assert.match(install, /不自动执行 Commit、Push、Tag、PR\/MR、部署或发布/u);
});
