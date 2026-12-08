import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateChangeValidation } from '../scripts/change-validation.mjs';

function matrix() {
  return {
    version: 1, change_id: 'synthetic-change', changed_paths: ['src/page.ts'],
    rules: [{ id: 'page', path_prefixes: ['src/'], required_checks: ['unit'], required_browser_scenarios: ['normal', 'empty', 'error'], required_manual_gates: [] }],
    checks: [{ id: 'unit', command: 'npm test', status: 'passed', evidence_ref: 'local:test-output' }],
    browser_scenarios: ['normal', 'empty', 'error'].map((id) => ({ id, page: '/synthetic', version: 'candidate-1', preconditions: [], actions: ['打开页面'], expected: ['状态正确'], status: 'passed', evidence_ref: `browser:${id}` })),
    manual_gates: [],
  };
}

test('增量覆盖矩阵在路径与全部关键场景通过时通过', () => {
  const result = evaluateChangeValidation(matrix());
  assert.equal(result.ok, true);
  assert.deepEqual(result.uncovered_paths, []);
});

test('未覆盖路径和失败浏览器场景阻断通过', () => {
  const uncovered = matrix();
  uncovered.changed_paths.push('config/unknown.yaml');
  assert.equal(evaluateChangeValidation(uncovered).status, 'uncovered');
  const failed = matrix();
  failed.browser_scenarios[1].status = 'failed';
  failed.browser_scenarios[1].evidence_ref = 'browser:empty-failed';
  assert.equal(evaluateChangeValidation(failed).status, 'incomplete');
});

test('passed 结果没有 Evidence 时拒绝接受', () => {
  const value = matrix();
  value.checks[0].evidence_ref = null;
  assert.throws(() => evaluateChangeValidation(value), /必须引用 Evidence/u);
});

test('双形态回归 Case 强制校验 verified 生命周期与写入型非生产/清理闸门', () => {
  const safeWrite = {
    ...matrix(),
    regression_cases: [
      {
        id: 'order-create-preview',
        mode: 'write',
        lifecycle: 'verified',
        spec_path: 'cases/orders/create-basic.md',
        script_path: 'cases/orders/create-basic.spec.ts',
        allow_final_write: true,
        target_environment: 'preprod',
        cleanup_plan: '测试后调用删除接口清理合成订单并核对余额恢复',
        status: 'passed',
        evidence_ref: 'regression:staging-run-1',
      },
    ],
  };
  assert.equal(evaluateChangeValidation(safeWrite).ok, true);

  const unsafeCases = {
    ...matrix(),
    regression_cases: [
      {
        id: 'draft-case',
        mode: 'read-only',
        lifecycle: 'draft',
        spec_path: 'cases/orders/draft.md',
        script_path: null,
        allow_final_write: false,
        target_environment: 'staging',
        cleanup_plan: null,
        status: 'passed',
        evidence_ref: 'regression:draft-run',
      },
      {
        id: 'prod-write-no-cleanup',
        mode: 'write',
        lifecycle: 'verified',
        spec_path: 'cases/orders/write.md',
        script_path: 'cases/orders/write.spec.ts',
        allow_final_write: true,
        target_environment: 'prod-us',
        cleanup_plan: null,
        status: 'passed',
        evidence_ref: 'regression:bad-write',
      },
    ],
  };
  const blocked = evaluateChangeValidation(unsafeCases);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 'blocked');
  const codes = new Set(blocked.regression_violations.map((item) => item.code));
  assert.ok(codes.has('draft-regression-case-not-verified'));
  assert.ok(codes.has('write-case-targets-production'));
  assert.ok(codes.has('write-case-missing-cleanup-plan'));

  const traversal = {
    ...matrix(),
    regression_cases: [
      {
        id: 'bad-path',
        mode: 'read-only',
        lifecycle: 'verified',
        spec_path: '../outside/case.md',
        script_path: null,
        allow_final_write: false,
        target_environment: 'staging',
        cleanup_plan: null,
        status: 'passed',
        evidence_ref: 'regression:bad-path',
      },
    ],
  };
  assert.throws(() => evaluateChangeValidation(traversal), /安全的相对路径/u);
});
