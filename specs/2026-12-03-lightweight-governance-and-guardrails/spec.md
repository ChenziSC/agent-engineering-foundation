# Spec：轻量 Specflow 对齐模式、Knowledge 轻路由与 Doctor 护栏增强

## 基本信息

- 事项 ID：`2026-12-03-lightweight-governance-and-guardrails`
- 创建日期：`2026-12-03`
- 事项状态、关系和影响范围以事项目录内的 `meta.yaml` 为唯一事实来源。

## 背景与准入

1. **目标问题**：
   - 现有 Specflow 只有一套完整生命周期审计模型（`meta.yaml` + `archive-receipt.yaml` + `lifecycle/` + 关系事务），对于高频常规迭代与中小型项目，维护独立机器元数据文件与提交引用标记的摩擦过高；
   - 现有 Knowledge 治理要求同时维护正文、`registry.{yaml,json}` 和 `code-entry-map.{yaml,json}`，且尚未把“代码可直接检索获得的事实不进 Knowledge”立为显式硬门槛，容易引发双源漂移；
   - 现有 `change gate` 的 `docs-only` 豁免未排除 `AGENTS.md`/`SKILL.md` 等控制类 Markdown，且缺少针对 `package.json` 仅修改非构建脚本的语义豁免；
   - 现有 `doctor` 仅在规则文件超过预算上限后报错，缺少提前预警、可配置的废弃路径死引用扫描，以及 `.gitignore` 已忽略但仍被 Git 跟踪的受管 Skill 副本检测。
2. **主流 Harness Agent 已有基线**：主流 Agent Host 能阅读 Markdown 与 Git diff，也能按提示词遵守部分协作约定，但不具备跨项目稳定的轻量对齐确定性门禁、frontmatter `globs` 路径路由、`package.json` 脚本语义豁免以及上述仓库健康度确定性检查。
3. **增量缺口**：
   - 在完全兼容现有完整审计模式的前提下，提供零额外元数据文件的 Specflow **轻量对齐模式**（3 文档上限 + `alignment: pending|complete` frontmatter + diff 主 Spec 自动定位 + 独立最终对齐提交 + 细粒度非行为豁免）；
   - 为 Knowledge 与 Context Resolver 增加去中心化 frontmatter `globs` 轻路由支持，并把“代码可自描述内容禁入”沉淀为硬性准入原则；
   - 增强 `doctor` 与 `AGENTS.md` 实操防呆模板。
4. **直接消费者**：
   - 采用 `agent-engineering-foundation` 的中小型/高频迭代项目与强审计项目；
   - `agent-foundation` CLI、Harness API、Skill 模板与 CI 流水线。
5. **验证方式**：新增针对轻量对齐、非行为豁免（含 `package.json` 脚本语义）、frontmatter `globs` 路由、Doctor 预警/死引用/误跟踪检测的确定性单测；完整回归既有 132 项单测、千级规模回归、`repository check`（含 Skill Eval Replay）与治理检查。
6. **删除条件**：若轻量对齐模式或 frontmatter 轻路由后续演进为单一统一模型且旧兼容分支无消费者时，经独立 Spec 评估收敛；若某项 Doctor 警告误报率高且无法通过配置收敛，应降级或移除。

## 目标

- 新增 Specflow 轻量对齐确定性检查（`checkSpecflowAlignment` 与 CLI `specflow alignment check`），与现有 `specflow check`（完整生命周期模式）并行共存、互不破坏；
- 收紧现有 `change gate check` 的 `docs-only` 豁免边界，明确排除 `AGENTS.md`/`SKILL.md` 等控制类 Markdown，并支持 `scripts-only`（仅修改 `package.json` 非构建/非生命周期 `scripts`）受控豁免；
- 支持 Knowledge 目录通过文档 frontmatter（`owner` + `globs`）进行去中心化轻元数据校验与 `context resolve` 路径路由，同时 100% 兼容既有中心化 Registry 与 Code Entry Map 模式；
- 在 `knowledge/README.md`、`starter/minimal/knowledge/README.md`、`templates/ai-friendly-repository/` 和 `skills/project-context-bootstrap/SKILL.md` 明确“代码可自描述内容禁入”准入红线；
- 增强 `doctor`：规则文件达到预算 85% 时发出 `rule-file-approaching-budget` 预警、支持 `agent-foundation.json` 可选 `context.deprecatedReferences` 死引用扫描、检测被 `.gitignore` 忽略但仍被 Git 跟踪的受管 Skill 副本；
- 在 `starter/minimal/AGENTS.md` 与 `templates/ai-friendly-repository/root-instructions/AGENTS.template.md` 补充通用的高频工程防呆约定，并更新 `skills/specflow/` 文档与 `distribution/manifest.yaml`。

## 非目标

- 不废弃或改变现有完整生命周期模式（`meta.yaml`、`archive-receipt.yaml`、`lifecycle/`、`relation-transaction`）和本仓自举治理流程；
- 不绑定任何特定代码托管平台、CI 平台、工单系统或私有工具；
- 不在本事项中推进第三阶段（AI 友好代码架构清单、Skill Eval 失败三路分流、来源隔离门禁）；
- 不执行未获授权的归档、Commit、Push 或发布。

## 完成条件

- [x] **AC-001** `checkSpecflowAlignment` 与 `agent-foundation specflow alignment check` 可准确判定无变更、确定性非行为豁免（含 `package.json` 仅改非构建 scripts、排除控制类 Markdown）、单主 Spec 3 文档上限、`alignment` frontmatter、必选章节、`AC-NNN + Verify`、`Knowledge Impact`（仓内路径实改与可选外部引用）以及最终纯文档对齐提交，并有完整正反向单测。
- [x] **AC-002** `change gate check` 的 `docs-only` 豁免不再放行 `AGENTS.md`/`SKILL.md`，且新增 `scripts-only` 受控豁免并对构建/生命周期脚本和依赖变动失败关闭。
- [x] **AC-003** `knowledge check` 与 `context resolve` 支持基于 `knowledge/**/*.md` frontmatter `globs` 的轻路由模式（有无中心化 Registry 均可工作），且 100% 保持既有 Registry 模式兼容；“代码可自描述内容禁入”原则同步写入核心规则与模板。
- [x] **AC-004** `doctor` 新增规则体量 85% 提前预警（`rule-file-approaching-budget`）、可选 `context.deprecatedReferences` 死引用检测（`stale-governance-reference`）和 `.gitignore` 已忽略但仍被跟踪的受管副本警告（`tracked-managed-skill-copy`），并有正反向单测；`AGENTS.md` 模板补充通用实操防呆条款。
- [x] **AC-005** `skills/specflow/`、`skills/project-context-bootstrap/`、`distribution/manifest.yaml`、`packages/harness/README.md` 及 `knowledge/` 同步一致；全部单测、规模回归、`repository check`（含 9 个 Skill Eval Replay）、`doctor`、`specflow check`、`knowledge check`、`distribution verify` 和 `git diff --check` 全部通过。

## 约束

- 技术约束：Node.js 20+，零运行时依赖，继续遵守 `dependency-direction` 与 `skill-script-sync` 静态门禁；
- 兼容约束：不得破坏现有 132 项单测、千级规模回归与现有 `agent-foundation.json` schema 兼容；
- 公开边界约束：所有术语、文档、规则与测试示例均保持完全公开、通用与脱敏。
