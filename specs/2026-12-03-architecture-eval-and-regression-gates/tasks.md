# Tasks：代码架构 AI 友好清单、Skill 失败三路分流、来源隔离与写入型回归安全闸门

- [x] **T-01**（AC-001）：新增 `templates/ai-friendly-repository/code-architecture-checklist.md`，并更新 `templates/ai-friendly-repository/README.md`、`skills/project-context-bootstrap/SKILL.md` 及报告模板。
- [x] **T-02**（AC-002, AC-003）：实现 `frameworks/skill-eval/scripts/feedback-triage.mjs` 与 `frameworks/skill-eval/scripts/source-isolation.mjs`，接入 CLI `eval triage` / `eval source-isolation`，并补充单元测试与 `frameworks/skill-eval/README.md`。
- [x] **T-03**（AC-004）：扩展 `frameworks/change-validation/`（Schema、Evaluator、README、单测）支持双形态回归 Case 与写入安全闸门，并同步更新 `skills/safe-change/SKILL.md`。
- [x] **T-04**（AC-005）：更新 `distribution/manifest.yaml`、`packages/harness/README.md` 与 `knowledge/`，执行全量回归、规模回归与仓库治理门禁验证。
