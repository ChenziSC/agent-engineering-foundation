# Plan：代码架构 AI 友好清单、Skill 失败三路分流、来源隔离与写入型回归安全闸门

## 设计与落点

1. **AI 友好代码架构清单与 Bootstrap 诊断**
   - 新增 `templates/ai-friendly-repository/code-architecture-checklist.md`，系统整理 6 项语言无关演进模式（领域垂直切片、强类型与渐进双写、声明式状态机/规则图、显式集中注册表、窄接口显式依赖注入、可配置 AI 友好度观测指标）；
   - 更新 `templates/ai-friendly-repository/README.md`、`skills/project-context-bootstrap/SKILL.md` 和 `skills/project-context-bootstrap/assets/context-bootstrap-report-template.md`。

2. **Skill Eval 失败三路分流与来源隔离门禁**
   - 新增 `frameworks/skill-eval/scripts/feedback-triage.mjs`：纯函数 `triageFeedbackRecords(input)`，校验失败记录结构，按 `root_cause` / 行为标签确定性分流至 `knowledge`、`skill`、`engineering`，按 `(route, category, target)` 聚簇，只有同时满足 `count >= min_cluster_count` 且至少存在一条非空 `verified_correction` 时才标为 `actionable: true`；
   - 新增 `frameworks/skill-eval/scripts/source-isolation.mjs`：`initSourceIsolationPolicy(repoRoot, options)` 与 `checkSourceIsolationPolicy(repoRoot, policy, observation)`，只执行固定只读 Git 命令，显式说明其为 Git 工作流审计门禁而非 OS 沙箱；
   - 在 `packages/harness/bin/agent-foundation.mjs` 注册 `eval triage` 与 `eval source-isolation init|check`，同步更新 `frameworks/skill-eval/README.md` 与 `frameworks/skill-eval/tests/`。

3. **Change Validation 写入型回归安全闸门与 `safe-change` 同步**
   - 在 `frameworks/change-validation/change-validation.schema.json` 与 `frameworks/change-validation/scripts/change-validation.mjs` 中为顶层新增可选字段 `regression_cases`；
   - 每条 Case 校验 `id`、`mode`（`read-only|write`）、`lifecycle`（`draft|verified`）、`spec_path`、可选 `script_path`、`status`、`evidence_ref`；写入型 Case 另校验 `allow_final_write`（布尔）、`target_environment`（禁止 `prod`/`production`/`online`）和 `cleanup_plan`（`allow_final_write === true` 时非空）；
   - `draft` 且 `status === 'passed'` 或被规则要求通过时显式阻断，未声明 `regression_cases` 时行为与既有版本完全一致；
   - 更新 `frameworks/change-validation/README.md`、`frameworks/change-validation/tests/change-validation.test.mjs` 与 `skills/safe-change/SKILL.md`。
