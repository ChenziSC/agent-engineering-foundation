# Plan：转向零外部依赖的本地化接入模式并下线 npm 发布与受管分发体系

## 架构与取舍

1. **定位收口为纯 GitHub 源仓库 + 可拷贝自持积木库**
   - 外部项目接入方式：开发者让 Coding Agent 参考本仓（`Install.md` + `skills/project-context-bootstrap/SKILL.md`），先诊断目标项目、按 L1/L2/L3 分档确认范围，再拷贝并本地化改写规则、Skill 和所需的零依赖单文件脚本，完成后目标项目 0 外部依赖。
   - 本仓 `packages/harness/` 定位收窄为：本仓自身工程门禁（`repository check`、`doctor`、`specflow`、`knowledge`、`context`、`change gate`）+ 可供参考/复用的确定性实现。
2. **Skill 权威脚本自包含同步模式（沿用既有 `skill-script-sync` 门禁）**
   - 保持 `packages/harness/src/` 为权威实现，同时确保以下三个高频确定性脚本在 `skills/*/scripts/` 下均为零跨文件依赖、可直接拷贝到任意外部项目运行的单文件副本，并由 `repository check` 的 `skill-script-sync` 强制字节一致校验：
     - `packages/harness/src/specflow/archive-receipt.mjs` ↔ `skills/specflow/scripts/archive-receipt.mjs`（已有）
     - `packages/harness/src/specflow/alignment.mjs` ↔ `skills/specflow/scripts/alignment-check.mjs`（新增单文件自持 CLI 能力）
     - `packages/harness/src/component/validate-registry.mjs` ↔ `skills/project-component-governance/scripts/validate-registry.mjs`（去除外部包名依赖，内联轻量 YAML 子集解析并支持直接 CLI 调用）
3. **精简 `packages/harness/src/skills/index.mjs`**
   - 仅保留：Skill 目录发现与 Frontmatter 校验、`open-agent` 生产者 Source Link（`.agents/skills -> ../skills`）检查、以及消费仓 `.agents/skills` 的 Git tracked-but-ignored 护栏检查；
   - 移除 `distribution/` 目录下 5 个文件（1,631 行）与 `runtime/update-guard.mjs`（252 行）、`release-package.mjs`（88 行）及 3 份废弃单测文件（1,112 行）。

## 风险与回滚点

- **风险 1**：既有测试（`repository-cli.test.mjs`、`init-doctor.test.mjs`、`self-hosted-workflow.test.mjs`、`shared-modules.test.mjs`）引用了 `distribution`/`upgrade`/`release`/`update-guard`。需逐一清理过期用例并补充“独立单文件脚本脱离本仓执行”和“Source Link 校验”测试。
- **风险 2**：删除 `distribution/`、`docs/不可变包交付.md`、`blueprints/skill-runtime/`、`templates/skill-runtime/` 后可能出现文档断链。依赖 `repository check`（全仓 Markdown 断链扫描 + YAML/JSON 校验 + 依赖方向 + 脚本同步）兜底闭环。
- **回滚点**：所有改动通过独立特性分支与 PR 推进，主干 `0bf2c72` 完整保留历史提交。
