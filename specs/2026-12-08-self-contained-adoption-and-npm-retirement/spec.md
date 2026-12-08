# Spec：转向零外部依赖的本地化接入模式并下线 npm 发布与受管分发体系

## 基本信息

- 事项 ID：`2026-12-08-self-contained-adoption-and-npm-retirement`
- 创建日期：`2026-12-08`
- 事项状态、关系和影响范围以事项目录内的 `meta.yaml` 为唯一事实来源。

## 背景与准入

1. **目标问题**：
   - 真实外部项目采用本仓的方式是“阶段 1 让 Coding Agent 参考本仓完成诊断、分档裁剪与本地化改造，改完后资产归属目标仓库自身并彻底脱离本仓”，并不会在日常研发或 CI 中长期依赖外部 `agent-engineering-foundation` npm 包；
   - 现有仓库为“外部长期安装 npm CLI + 受管 Skill 副本锁死升级 + 24 小时连 npmjs.org 自动自更新 Guard”背负了约 3,200 行代码/测试（占 Harness 源码约四分之一），并迫使全部 9 个 `skills/*/SKILL.md` 内嵌 `foundation-managed-auto-update:v1` 样板声明，与本仓“Skill 安装更新由宿主负责、不建设平行运行时”的原则冲突；
   - `Install.md` 仍以 6 步 `npm exec` 装包为主线，`skills/project-component-governance/scripts/validate-registry.mjs` 硬依赖外部包名，轻量 Spec 对齐检查脚本也尚未提供可单文件拷入外部仓的自持入口。
2. **主流 Harness Agent 已有基线**：主流 Coding Agent（Codex / Claude Code / Cursor 等）已原生支持阅读 GitHub 仓库、按指南改造项目及发现本地/仓内 Skill，不需要本仓额外提供 npm 包管理器和自动更新运行时。
3. **增量缺口**：减法重构与接入闭环对齐——彻底清理 npm 发行、自动更新与消费端受管副本升级体系，重写给 Coding Agent 看的分档改造入口，并补齐外部项目“拷走即可零依赖独立运行”的关键单文件脚本。
4. **直接消费者**：参考本仓对自身项目进行一次性 Agent 改造的外部开发者与 Coding Agent、直接复用本仓 Skill/模板/单文件脚本的团队，以及维护本仓自检与演进的维护者。
5. **验证方式**：全仓单元测试（`npm test`）、规模回归（`npm run test:scale`）、`repository check`、`doctor`、`knowledge check`、`specflow check`、`git diff --check`，以及“将独立脚本复制到脱离本仓的临时目录直接执行”的自持验证。
6. **删除条件**：本事项完成后，本仓不再保留 npm 发布流水线、自动更新 Guard 与消费端受管副本升级状态机；若未来确有强诉求恢复外部 CLI 发行版，需新立 Spec 评估。

## 目标

1. **彻底下线 npm 发布、自动更新 Guard 与受管分发体系**：
   - 删除 `.github/workflows/release.yml`、`.github/scripts/publish-npm-release.mjs`、`packages/harness/src/release-package.mjs`、`packages/harness/bin/build-release-package.mjs`、`packages/harness/test/release-package.test.mjs`、`docs/不可变包交付.md`；
   - `package.json` 改为 `"private": true`，移除 `bin`、`files`、`publishConfig` 与 `release:pack` 脚本；
   - 删除 `packages/harness/src/runtime/update-guard.mjs`、`packages/harness/test/update-guard.test.mjs`，清理全部 9 个 `skills/*/SKILL.md` 顶部的 `foundation-managed-auto-update:v1` 声明及 `repository check` 对该声明的校验；
   - 删除 `distribution/`（`manifest.yaml`、`recommendations.json`、`README.md`）、`.agent-foundation/installed-skills.json`、`packages/harness/src/distribution/*`、`packages/harness/test/distribution-upgrade.test.mjs`、`templates/skill-runtime/`、`blueprints/skill-runtime/`；
   - 在 `packages/harness/src/skills/index.mjs` 提供精简的只读 Skill 发现、Frontmatter 校验与本仓 `.agents/skills -> ../skills` Source Link 检查，由 `repository check` 与 `doctor` 复用；CLI 移除 `distribution`、`upgrade` 与 `skill install/update/plan/check/recommend` 命令（仅保留只读 `skill list` 辅助列出仓内 Skill）；`.github/workflows/quality.yml` 移除 `distribution verify` 步骤。
2. **补齐外部项目“阶段 1 拷走即自持”的关键缺口**：
   - 将 `packages/harness/src/component/validate-registry.mjs` 改为零内部跨模块依赖的自包含单文件，并将 `skills/project-component-governance/scripts/validate-registry.mjs` 改为与其字节一致的自包含副本（由 `skill-script-sync` 防漂移），彻底消除对 `agent-engineering-foundation` npm 包名的硬依赖；
   - 提供零依赖单文件轻量 Spec 对齐检查脚本 `skills/specflow/scripts/alignment-check.mjs`（与 `packages/harness/src/specflow/alignment.mjs` 权威实现字节一致并由 `skill-script-sync` 校验），外部项目拷入单个文件即可在本地或自家 CI 独立运行；
   - 清理 `skills/specflow/SKILL.md`、`starter/minimal/AGENTS.md`、`templates/ai-friendly-repository/ci/*.yml` 中对外部 `agent-foundation` npm 包的依赖，改为“纯规则 + 可选拷贝单文件脚本进目标仓 `scripts/`”模式。
3. **重写给 Coding Agent 看的分档本地化改造指南与全仓文档**：
   - 将 `Install.md` 重写为面向 Coding Agent 的《目标项目 Agent 工程改造指南》（只读诊断 → L1 轻量 / L2 标准 / L3 严格分档选型 → 人类确认 → 拷贝并本地化改写 → 目标仓零外部依赖自验收）；
   - 同步更新 `AGENTS.md`、`README.md`、`docs/`、`knowledge/`、`packages/harness/README.md`、`adapters/README.md`，消除所有关于 npm 发行、自动更新 Guard 与受管副本分发的过时描述。

## 非目标

- 不自动执行 npmjs.org 上的 `npm unpublish` 或 `npm deprecate`（属于外部已发布 Registry 操作，由维护者单独决定或授权执行）；
- 不删除本仓自检与参考实现核心能力（`init`、`doctor`、`specflow check/alignment`、`knowledge check/projection`、`context resolve`、`change gate`、`repository check`、`eval` 及 `frameworks/*/scripts/*.mjs` 继续保留）；
- 不修改历史已归档 `specs/` 目录内容。

## 完成条件

- [x] **AC-001** npm 发布链、自动更新 Guard、消费端受管副本分发/升级代码与全部 9 个 `skills/*/SKILL.md` 中的 `foundation-managed-auto-update:v1` 声明已彻底移除，`package.json` 已标记为 `"private": true`。
- [x] **AC-002** `packages/harness/src/skills/index.mjs` 已接管只读 Skill 发现与本仓 `.agents/skills -> ../skills` Source Link 检查，`repository check`、`doctor` 与 `.github/workflows/quality.yml` 均不再依赖 `distribution/` 或 `.agent-foundation/installed-skills.json`。
- [x] **AC-003** `skills/project-component-governance/scripts/validate-registry.mjs` 与 `skills/specflow/scripts/alignment-check.mjs` 均为与 `packages/harness/src/` 权威实现字节一致的零依赖单文件脚本（受 `skill-script-sync` 门禁保护），在脱离本仓的独立临时目录可直接执行并通过测试。
- [x] **AC-004** `Install.md` 已重写为面向 Coding Agent 的 L1/L2/L3 分档本地化改造指南，`AGENTS.md`、`README.md`、`docs/`、`knowledge/`、`starter/`、`templates/`、`skills/`、`packages/harness/README.md` 已全部完成口径对齐且无死链或残留外部 npm CLI 强依赖。
- [x] **AC-005** `npm test`、`npm run test:scale`、`npm run check`、`doctor`、`knowledge check`、`specflow check` 与 `git diff --check` 全部通过。
