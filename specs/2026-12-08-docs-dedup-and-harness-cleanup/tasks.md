# Tasks：全仓文档事实收敛、权威去重与 Harness 局部整理

- [x] **T-01**（AC-001）：新增 `packages/harness/src/shared/git.mjs` 并在 `repository/check.mjs`、`specflow/alignment.mjs`、`doctor/index.mjs` 复用，更新 `shared-modules.test.mjs`。
- [x] **T-02**（AC-002）：拆分 `packages/harness/src/distribution/index.mjs` 为 `guard.mjs`、`manifest.mjs`、`upgrade.mjs`、`index.mjs`，验证无循环导入与公开导出等价。
- [x] **T-03**（AC-003）：按领域拆分 `packages/harness/test/harness.test.mjs`，保持 140/140 测试全量通过。
- [x] **T-04**（AC-004, AC-005）：同步 `README.md`、`docs/`、`blueprints/specflow/README.md`、`knowledge/` 并去重权威正文，刷新来源摘要并运行全量门禁。
