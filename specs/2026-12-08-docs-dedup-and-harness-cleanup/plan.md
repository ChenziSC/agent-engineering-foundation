# Plan：全仓文档事实收敛、权威去重与 Harness 局部整理

## 实施步骤

1. **Harness 内部只读 Git 工具收口**：新增 `packages/harness/src/shared/git.mjs`，提供 `runGitAsync`、`runGitSync`、`tryReadGitFileSync`、`isGitIgnoredAndTrackedSync`，在 `repository/check.mjs`、`specflow/alignment.mjs`、`doctor/index.mjs` 复用，并纳入 `shared-modules.test.mjs` 向下依赖校验。
2. **拆分 `packages/harness/src/distribution/index.mjs`**：
   - `guard.mjs`：`planManagedUpdateGuard`、`applyManagedUpdateGuard`；
   - `manifest.mjs`：`readSkillRecommendations`、`readDistributionManifest`、`selectDistributionProfile`、`recommendSkills`；
   - `index.mjs`：`planDistribution`、`applyDistribution`、`verifyDistribution`、`distributionHasManagedState`、`distributionNeedsApply`；
   - `upgrade.mjs`：`planUpgrade`、`applyUpgrade`；
   - `harness.mjs` 继续导出全部公开符号，保证调用方零改动。
3. **按领域拆分 `packages/harness/test/harness.test.mjs`**：抽取 `packages/harness/test/helpers/harness-test-helpers.mjs`，拆出 `init-doctor.test.mjs`、`context-knowledge.test.mjs`、`change-gate.test.mjs`、`distribution-upgrade.test.mjs`、`repository-cli.test.mjs`，核对测试用例总数与断言 100% 无遗漏。
4. **文档事实同步与权威信源去重**：
   - 同步 `README.md`、`docs/能力地图.md`、`docs/交付形态与成熟度.md`、`docs/能力问题图谱.md`、`blueprints/specflow/README.md`、`knowledge/code-entry-map.yaml`、`packages/harness/README.md`；
   - 收口 `knowledge/repository-positioning.md`、`knowledge/deterministic-core-boundary.md`、`knowledge/self-hosted-governance.md` 中重复描述的 Skill 发布/Guard 与 GitHub Actions Check 细节，并在 `knowledge/registry.yaml` 同步权威来源摘要。
