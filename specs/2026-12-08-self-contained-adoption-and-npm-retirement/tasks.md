# Tasks：转向零外部依赖的本地化接入模式并下线 npm 发布与受管分发体系

- [x] **T-001** 删除 npm 发布链（`.github/workflows/release.yml`、`.github/scripts/publish-npm-release.mjs`、`release-package.mjs`、`build-release-package.mjs`、`docs/不可变包交付.md`）、`update-guard.mjs`、`distribution/`、`.agent-foundation/`、`blueprints/skill-runtime/`、`templates/skill-runtime/` 及对应测试，并将 `package.json` 标记为 `"private": true`。
- [x] **T-002** 新建精简 `packages/harness/src/skills/index.mjs`，改造 `packages/harness/src/doctor/index.mjs`、`repository/check.mjs`、`harness.mjs`、`bin/agent-foundation.mjs`、`shared/constants.mjs` 和 `.github/workflows/quality.yml`。
- [x] **T-003** 使 `packages/harness/src/component/validate-registry.mjs` 与 `packages/harness/src/specflow/alignment.mjs` 成为零跨模块依赖且支持直接 CLI 运行的单文件实现，同步至 `skills/project-component-governance/scripts/validate-registry.mjs` 与 `skills/specflow/scripts/alignment-check.mjs` 并纳入 `skill-script-sync` 校验；清除全部 9 个 `skills/*/SKILL.md` 中的 `foundation-managed-auto-update:v1` 声明。
- [x] **T-004** 重写 `Install.md` 为面向 Coding Agent 的 L1/L2/L3 分档本地化改造指南，同步更新 `AGENTS.md`、`README.md`、`starter/`、`templates/`、`docs/`、`knowledge/`、`packages/harness/README.md` 与 `adapters/README.md`。
- [x] **T-005** 清理过时单测、新增单文件脚本脱离本仓独立执行与精简 Skill 检查测试，运行全量验证（`npm test`、`npm run test:scale`、`npm run check`、`doctor`、`knowledge check`、`specflow check`、`git diff --check`）。
