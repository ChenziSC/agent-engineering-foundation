# Spec：全仓文档事实收敛、权威去重与 Harness 局部整理

## 基本信息

- 事项 ID：`2026-12-08-docs-dedup-and-harness-cleanup`
- 创建日期：`2026-12-08`
- 事项状态、关系和影响范围以事项目录内的 `meta.yaml` 为唯一事实来源。

## 背景与准入

1. **目标问题**：
   - 经过多轮迭代（含 PR #8、#9、#10）后，`README.md`、`docs/`、`knowledge/code-entry-map.yaml` 与 `blueprints/specflow/README.md` 滞后于主干最新能力，且 `docs/交付形态与成熟度.md` 仍保留与 `0.3.0` 实际状态冲突的过时表述；
   - Skill 推荐 Profile / Update Guard / 生产者 Source Link 与 GitHub Actions Check 绑定规则在 `README.md` 与多篇 `knowledge/*.md` 中重复描述，增加了每次演进的同步成本与漂移风险；
   - `packages/harness/test/harness.test.mjs`（2,650 行，47 项测试）和 `packages/harness/src/distribution/index.mjs`（1,138 行）仍是偏大的单体文件，且 Harness 内部存在多处重复的只读 Git 调用封装。
2. **主流 Harness Agent 已有基线**：主流 Agent Host 可以搜索和编辑大文件，但无法替代仓库自身的单一权威事实源收口、模块边界整理与测试聚焦拆分。
3. **增量缺口**：纯收敛型整理——拉齐对外文档与主干事实、按职责收口文档权威正文、拆分残余大文件与统一 Harness 内部只读 Git 工具，不引入新概念、新命令或新依赖。
4. **直接消费者**：维护本仓的开发者、使用 `context resolve` 与文档导航的 Agent、运行定向测试的维护者与 CI。
5. **验证方式**：保持全部 140 项单测等价通过、`npm run test:scale`、`repository check`（含链接、YAML、依赖方向、脚本同步、Eval Replay、敏感扫描）、`doctor`、`specflow check`、`knowledge check`、`distribution verify` 和 `git diff --check`。
6. **删除条件**：本事项为一次性结构整理；拆分后的共享 `git.mjs` 或子模块若后续出现无消费者情况再按既有清理边界合并。

## 目标

- 在 `packages/harness/src/shared/git.mjs` 抽离 Harness 内部共享只读 Git 封装，由 `repository/check.mjs`、`specflow/alignment.mjs` 和 `doctor/index.mjs` 复用；
- 将 `packages/harness/src/distribution/index.mjs` 按职责拆分为 `guard.mjs`、`manifest.mjs`、`upgrade.mjs` 与 `index.mjs`，保持 `harness.mjs` 全部公开导出 100% 不变且无循环导入；
- 将 2,650 行的 `packages/harness/test/harness.test.mjs` 拆分为按领域组织的测试文件与共享辅助模块，完整保留全部 47 项测试用例且不削弱任何断言；
- 同步 `README.md`、`docs/能力地图.md`、`docs/交付形态与成熟度.md`、`docs/能力问题图谱.md`、`blueprints/specflow/README.md` 和 `knowledge/code-entry-map.yaml` 与主干最新实现，消除过时事实；
- 收口 `README.md` 与 `knowledge/*.md` 中重复展开的规则正文，每项机制保留单一权威正文并以简明摘要和链接相互引用。

## 非目标

- 不改变任何 CLI 命令、JSON 输出字段、错误码或公共 API 签名；
- 不重构 `frameworks/` 的零依赖单文件结构，不改动历史 `specs/` 归档目录，不引入构建打包工具；
- 不修改任何 Skill 的行为规则或 `distribution/manifest.yaml` 内容摘要；
- 不执行未获授权的归档、Commit、Push 或发布。

## 完成条件

- [x] **AC-001** `packages/harness/src/shared/git.mjs` 已承担 Harness 内部只读 Git 调用，`shared/` 继续保持纯向下依赖并由单测验证。
- [x] **AC-002** `packages/harness/src/distribution/` 已拆分为 `guard.mjs`、`manifest.mjs`、`upgrade.mjs`、`skills.mjs`、`index.mjs`，无循环依赖且 `harness.mjs` 公开导出集合与行为 100% 等价。
- [x] **AC-003** `packages/harness/test/harness.test.mjs` 已按领域拆分为多个独立测试文件，全部 47 项原有测试完整迁移且全仓单测总数仍为 140/140 通过。
- [x] **AC-004** `README.md`、`docs/`、`blueprints/specflow/README.md` 与 `knowledge/code-entry-map.yaml` 已与主干最新能力同步，消除过时状态冲突，且 `README.md` 与 `knowledge/*.md` 重复正文已按单一权威来源去重收口。
- [x] **AC-005** `npm test`（140/140）、`npm run test:scale`（2/2）、`repository check`、`doctor`、`specflow check`、`knowledge check`、`distribution verify` 和 `git diff --check` 全部通过。
