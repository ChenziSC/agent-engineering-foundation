# Tasks：Harness 领域模块化与依赖方向门禁

- [x] **T-01**（AC-001, AC-002）：迁移 `archive-receipt.mjs` 与 `validate-registry.mjs` 权威实现到 `packages/harness/src/`，把两个 Skill 脚本收敛为薄入口并更新包内测试导入。
- [x] **T-02**（AC-003）：按领域拆分 `packages/harness/src/harness.mjs`，保留 `harness.mjs` 兼容聚合导出，确保无循环依赖与路径基准偏差。
- [x] **T-03**（AC-004）：在 `repository check` 中增加 `dependency-direction` 静态依赖方向检查，并补充正反向单元测试。
- [x] **T-04**（AC-005）：同步更新 `distribution/manifest.yaml` 摘要、`packages/harness/README.md` 与相关 Knowledge，并执行全量测试、规模测试和治理检查。
