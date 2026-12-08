# 轻量对齐模式（Lightweight Alignment）

## 适用场景

轻量对齐模式面向高频常规迭代、中小型项目或不需要维护独立 `meta.yaml` / `archive-receipt.yaml` / `lifecycle/` 审计链的团队；需要完整归档证据链和双事项关系事务的项目，继续使用[归档与生命周期](archive-and-lifecycle.md)中的完整生命周期模式。两种模式在同一套 Harness 中并行共存，按项目风险选择。

## 核心契约

1. **三文档上限**：需求目录 `specs/<slug>/` 直接流程 Markdown 最多三份：
   - `spec.md`（所有行为变更必需，模板见 [spec-light.md](../assets/spec-light.md)）；
   - `plan.md`（仅存在多方案权衡、跨模块协作、公共契约/迁移、安全性能或非平凡回滚时创建）；
   - `tasks.md`（仅存在多个依赖/并行单元、多人/多 Agent 协作或跨会话交接时创建）。
   - 原始资料快照或导出物可放在子目录（如 `sources/`），不计入直接流程 Markdown。
2. **Frontmatter 对齐状态**：`spec.md` 顶部维护：
   ```yaml
   ---
   alignment: pending
   ---
   ```
   开发期间始终保持 `pending`；只有最终代码、测试、Spec 和 Knowledge Impact 全部对齐后，才在**独立的最终对齐提交**中改为 `complete`（该提交不得夹带行为代码或测试改动）。
3. **无须在提交信息维护引用标记**：门禁直接从基准分支到当前提交的最终差异中识别唯一主 `specs/<slug>/spec.md`。
4. **确定性非行为豁免**：若全部变更文件均为测试、样式、静态资源、生成物、普通文档（不含 `AGENTS.md`、`SKILL.md` 和 CI 流水线配置），或 `package.json` 仅修改非构建/非生命周期 `scripts`，则直接通过，无需新建 Spec。
5. **必需检查项**：
   - 必需章节非空：`Intent`/`目标`、`Behavior`/`行为契约`、`Boundaries`/`非目标`、`Acceptance`/`完成条件`、`Knowledge Impact`/`知识影响`；
   - 至少存在一条 `AC-001` 格式验收条件，且每条均有非空 `Verify:` / `验证：` 说明；
   - `Knowledge Impact` 显式声明仓内知识（`Local`/`Technical`：`none|create|update|retire` 及原因，非 `none` 时引用的 `knowledge/*.md` 必须在本次差异中实际修改）；如声明外部知识（`External`/`Business`）且非 `none`，需给出外部链接或 `ref:` 引用。

## 确定性校验命令

直接使用本 Skill 自带的零依赖单文件脚本（也可复制到目标项目 `scripts/alignment-check.mjs` 独立维护，无需依赖外部包）：

```bash
node <skill-dir>/scripts/alignment-check.mjs --target <project-root> --base <base-ref>
```

默认检查最终提交是否为纯文档对齐提交；如需仅校验当前 Spec 内容与差异关联（例如单提交合并策略），可显式附加 `--no-final-commit`。
