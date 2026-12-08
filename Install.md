# 目标项目 Agent 工程改造指南

本文件面向 Coding Agent 与项目维护者：当你收到“参考 `agent-engineering-foundation` 改造目标项目”的指令时，按本指南完成**一次性诊断、分档裁剪与本地化落地**。

**核心原则**：改造完成后，所有规则、Skill、模板与自持脚本均归属目标仓库自身并由目标项目独立维护，**不安装任何外部 npm 包，也不在日常开发或 CI 中依赖本仓库或外部 CLI**。

## 适用边界与红线

- 先只读诊断目标项目现状，在维护者明确确认档位与改动清单前，**不写入或覆盖目标项目任何文件**；
- 禁止把本仓全部目录“一锅端”照搬进中小项目，禁止残留空占位符或本仓专属的 `agent-foundation` 外部命令；
- 禁止自动覆盖目标项目已有的 `AGENTS.md`、规范文档、CI 流水线或业务代码；存在同名冲突时先汇报合并方案；
- 禁止读取或输出 `.env`、Token、凭证、生产数据；
- 不自动执行 Commit、Push、Tag、PR/MR、部署或发布。

## 改造四步法

### 1. 只读诊断目标项目

按照 [`skills/project-context-bootstrap/SKILL.md`](skills/project-context-bootstrap/SKILL.md) 扫描目标仓库的真实事实：

- 技术栈、锁定的运行时/包管理器版本、**真实可执行的构建/测试/Lint 命令**；
- 顶层目录地图、已有规则文档（`AGENTS.md`、`CLAUDE.md`、`CONTRIBUTING.md` 等）、已有 CI 与 Skill；
- 团队规模、迭代节奏与最主要的工程痛点（例如上下文漂移、缺 Spec 对齐、高频误改、组件重复造轮子、埋点口径混乱等）。

### 2. 按项目规模推荐分档方案（等待人类确认）

向维护者展示诊断结论，并推荐以下三档之一（不要跳过确认直接落地）：

| 档位 | 适用项目 | 建议落地到目标仓的资产 | 后续外部依赖 |
| --- | --- | --- | --- |
| **L1 轻量档** | 个人项目、小仓库、高频原型迭代 | 1 份精简根 `AGENTS.md`（基于目标仓真实命令与红线）+ 轻量 `specs/`（采用 `skills/specflow/assets/spec-light.md`）+ 1～2 个最常用 Skill（如 `specflow`、`safe-change`） | **0 外部依赖、0 脚本依赖** |
| **L2 标准档**（默认推荐） | 多人协作、中大型业务仓库 | 根 `AGENTS.md` + 少数高频模块局部 `AGENTS.md` + 去中心化 `knowledge/*.md`（顶部用 `globs` frontmatter 声明适用路径，不强求中心化索引）+ 轻量 `specs/` + 按需挑选的 Skill + 按需复制的零依赖单文件校验脚本到目标仓 `scripts/` 并接入项目已有 CI | **0 外部依赖**（脚本归目标仓自持，可自由裁剪） |
| **L3 严格治理档** | 高风险核心仓库、强审计与多阶段发布 | L2 全部内容 + 完整 `specs/*/meta.yaml` 与 `skills/specflow/scripts/archive-receipt.mjs` 归档链 + 中心化 `knowledge/registry.yaml` 与 `code-entry-map.yaml` + 按需参考 `packages/harness/` 裁剪进目标仓的门禁脚本与 CI | **0 外部依赖**（全部资产归目标仓自持） |

### 3. 按需挑选可带走的积木清单

所有选中的资产均**直接拷贝并按目标项目本地化改写**（允许目标项目自由修改，不设任何防修改锁或自动联网更新）：

1. **规则与模板**（参考 [`templates/ai-friendly-repository/`](templates/ai-friendly-repository/README.md) 与 [`starter/minimal/`](starter/minimal/)）：
   - 根 `AGENTS.md`：只写全仓不变量、真实验证命令、破坏性操作边界和最短目录地图（控制在 32KB 以内，且不写入代码可直接自描述的细节）；
   - 模块 `AGENTS.md`：仅在改动高频且规则密集的目录按需设置；
   - 代码架构规范：需要时参考 [`templates/ai-friendly-repository/code-architecture-checklist.md`](templates/ai-friendly-repository/code-architecture-checklist.md) 裁剪写入目标仓 `knowledge/`；
   - 长期知识：只记录跨任务稳定的架构、契约、决策原因与踩坑模式。
2. **领域 Skill**（从 [`skills/`](skills/) 按需挑选，放入目标仓 `.agents/skills/` 或使用 Agent Host 原生 Skill 机制安装）：
   - 研发流程：`specflow`（支持轻量三文档对齐模式与完整归档模式）、`safe-change`（安全变更与回滚复核）；
   - 前端/UI 专项：`design-to-code`、`project-component-governance`、`tracking-governance`、`web-performance-review`、`web-first-screen-prefetch`；
   - 规范整理：`refactor-natural-language-content`（规范/Skill/Prompt 大规模整理去重）；
   - 首次接入专用：`project-context-bootstrap`（用于首次诊断或架构大改后重建候选，日常开发不重复运行）。
3. **可选的零依赖单文件校验脚本**（需要 CI 确定性门禁时，直接拷贝进目标仓 `scripts/` 或保留在对应 Skill 目录运行；若目标仓是非 Node 技术栈，Agent 可直接参考脚本逻辑用目标仓主语言重写 50～150 行等价检查）：
   - [`skills/specflow/scripts/alignment-check.mjs`](skills/specflow/scripts/alignment-check.mjs)：轻量 Spec 对齐检查（三文档上限、`alignment: pending|complete`、`AC-NNN + Verify`、`Knowledge Impact`、非行为变更豁免）；
   - [`skills/specflow/scripts/archive-receipt.mjs`](skills/specflow/scripts/archive-receipt.mjs)：完整生命周期归档 Receipt 封存与校验（L3 按需）；
   - [`skills/project-component-governance/scripts/validate-registry.mjs`](skills/project-component-governance/scripts/validate-registry.mjs)：组件清单、禁止深路径导入与静态导出校验；
   - [`frameworks/change-validation/scripts/change-validation.mjs`](frameworks/change-validation/scripts/change-validation.mjs)：增量验证矩阵、回归 Case 与非生产写入安全闸门；
   - [`frameworks/skill-eval/scripts/`](frameworks/skill-eval/README.md)：`eval-runner.mjs`、`feedback-triage.mjs`、`source-isolation.mjs`（如目标仓自建 Skill 评测）；
   - 其他窄领域校验脚本：`frameworks/tracking-governance/scripts/event-catalog.mjs`、`frameworks/design-to-code/scripts/design-contract.mjs`、`frameworks/web-evidence/scripts/web-evidence.mjs`、`frameworks/web-prefetch/scripts/prefetch-candidate.mjs`。
   - CI 接入样例见 [`templates/ai-friendly-repository/ci/github-actions.yml`](templates/ai-friendly-repository/ci/github-actions.yml)。

### 4. 本地化落地与目标仓自验收

获得维护者批准后执行写入，并完成以下自检再交付报告：

1. **零外部依赖检查**：确认目标仓的 `AGENTS.md`、CI 配置和 Skill 中没有任何指向外部 `agent-foundation` CLI 或 npm 包的死命令；
2. **真实命令验证**：跑通目标项目自身的测试/检查命令，以及本次拷入目标仓的自持脚本（如 `node scripts/alignment-check.mjs --help`）；
3. **Host 发现验证**：提醒维护者开启一个新的 Coding Agent 会话，确认 Host 能正常读取根 `AGENTS.md` 并发现目标仓选装的 Skill；
4. **交付收口**：输出落地文件清单、各能力就绪状态（`ready` / `needs-project-config` / `needs-adapter` / `not-applicable`）与后续建议，停在改造边界等待维护者自行提交。
