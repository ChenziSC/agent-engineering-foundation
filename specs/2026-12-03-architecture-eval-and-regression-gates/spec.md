# Spec：代码架构 AI 友好清单、Skill 失败三路分流、来源隔离与写入型回归安全闸门

## 基本信息

- 事项 ID：`2026-12-03-architecture-eval-and-regression-gates`
- 创建日期：`2026-12-03`
- 事项状态、关系和影响范围以事项目录内的 `meta.yaml` 为唯一事实来源。

## 背景与准入

1. **目标问题**：
   - 现有 `templates/ai-friendly-repository/` 与 `project-context-bootstrap` 聚焦于外围文档与流程治理，缺少对“业务代码结构本身如何演进为 AI 友好”的通用指南与风险诊断维度；
   - 现有 `frameworks/skill-eval/` 仅覆盖发布前的静态离线回放，缺少将真实运行失败确定性分流为“知识缺口 / Skill 行为缺陷 / 工程工具问题”并绑定人工正解门禁的反哺机制，也缺少在真实 Git 仓库盲测时防止参考分支/stash 泄露的来源隔离审计门禁；
   - 现有 `frameworks/change-validation/` 与 `skills/safe-change/` 缺少对双形态业务回归 Case（自然语言 + 可执行脚本、`draft → verified` 生命周期）以及写入型验证默认安全闸门（非生产环境、显式允许最终写入开关与清理方案）的确定性校验。
2. **主流 Harness Agent 已有基线**：主流 Agent Host 可以编写重构建议、总结错误或运行测试脚本，但不提供跨项目统一的失败三路分流与人工正解门禁、Git 评测来源隔离校验以及写入型回归安全契约。
3. **增量缺口**：以轻量零依赖参考实现和文档清单补齐上述三项高价值治理纵深，不建设平行通用 Runtime 或绑定特定业务语言/平台。
4. **直接消费者**：
   - 采用本仓进行存量项目接入与演进的研发团队（消费架构清单与 Bootstrap 诊断）；
   - 维护 Skill、Knowledge 与评测基准的团队（消费 `eval triage` 与 `eval source-isolation`）；
   - 使用 `safe-change` 与 `change-validation` 管理业务回归验证的团队。
5. **验证方式**：新增针对 `feedback-triage.mjs`、`source-isolation.mjs`、`change-validation.mjs`（含 `regression_cases` 写入安全闸门）及 CLI 入口的确定性单测；完整回归全部单测、千级规模回归、`repository check`（含 9 个 Skill Eval Replay）和治理检查。
6. **删除条件**：若某项确定性子命令长期无消费者或维护成本高于收益，经独立 Spec 降级为文档模式或移除；文档清单与 Skill 约束随实际采用反馈持续精简。

## 目标

- 新增语言无关的 `templates/ai-friendly-repository/code-architecture-checklist.md`，并在 `templates/ai-friendly-repository/README.md`、`skills/project-context-bootstrap/SKILL.md` 及报告模板中接入“代码架构 AI 友好度风险提示”；
- 在 `frameworks/skill-eval/` 新增零依赖的 `scripts/feedback-triage.mjs`（真实失败三路分流 + 人工正解 `actionable` 门禁）和 `scripts/source-isolation.mjs`（评测来源隔离策略初始化与 Git 审计检查），通过 CLI `eval triage` 与 `eval source-isolation init|check` 暴露；
- 在 `frameworks/change-validation/` 向后兼容扩展可选 `regression_cases` 契约，强制校验 `draft` 不可作为通过门禁证据、写入型 Case 仅允许非生产环境且启用最终写入时必须声明 `cleanup_plan`，并同步更新 `skills/safe-change/SKILL.md`；
- 同步更新 `distribution/manifest.yaml`、`packages/harness/README.md` 与长期 Knowledge，保持全部内容完全通用和脱敏。

## 非目标

- 不为特定编程语言建设静态分析编译器或自动重构工具；
- 不把 `source-isolation` 宣传为操作系统级读取沙箱（明确界定为 Git 工作流审计门禁）；
- 不自动改写 Skill、Knowledge 或自动执行真实业务写操作；
- 不执行未获授权的归档、Commit、Push 或发布。

## 完成条件

- [x] **AC-001** `templates/ai-friendly-repository/code-architecture-checklist.md` 已沉淀语言无关的 AI 友好代码架构原则与可配置演进指标，且 `project-context-bootstrap` Skill 与报告模板已接入代码可发现性风险提示。
- [x] **AC-002** `frameworks/skill-eval/scripts/feedback-triage.mjs` 及 CLI `eval triage` 能将真实失败记录确定性分流到 `knowledge` / `skill` / `engineering` 三条路径，并以最小聚簇数与人工正解（`verified_correction`）严格门禁 `actionable`，具备完整单测。
- [x] **AC-003** `frameworks/skill-eval/scripts/source-isolation.mjs` 及 CLI `eval source-isolation init|check` 能锁定当前基线分支/提交并阻断切换分支、历史偏移、引用禁读 ref 或非法外部来源，具备完整单测。
- [x] **AC-004** `frameworks/change-validation/scripts/change-validation.mjs`、`change-validation.schema.json` 与 `skills/safe-change/SKILL.md` 支持可选 `regression_cases`，阻断 `draft` 冒充通过证据及无清理方案/生产环境的写入型回归，且保持既有矩阵 100% 向后兼容。
- [x] **AC-005** `distribution/manifest.yaml`、`packages/harness/README.md` 与 `knowledge/` 同步一致；全部单测、规模回归、`repository check`、`doctor`、`specflow check`、`knowledge check`、`distribution verify` 和 `git diff --check` 全部通过。
