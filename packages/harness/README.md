# Harness

`packages/harness/` 是本仓自身的工程校验入口与参考确定性实现。它负责解析、校验、比较、持久化和结构性门禁，不理解业务意图，也不替代 Agent 或维护者的语义判断；外部项目改造时按 [`Install.md`](../../Install.md) 按需拷贝零依赖单文件脚本或参考其实现裁剪，无需在日常开发或 CI 中依赖本包。

## 使用边界

- Node.js 20+，零运行时依赖；
- 普通治理命令输出结构化 JSON；`--help` 与 `--version` 输出稳定单行文本；
- 冲突时停止并保留既有内容；
- 不自动执行 Stage、Commit、Push、PR/MR、部署或发布；
- 外部系统通过显式 Adapter Registry 接入，不动态加载未知插件。

## 命令分组

### 项目骨架与自检

```bash
node packages/harness/bin/agent-foundation.mjs init plan --target /path/to/existing-project
node packages/harness/bin/agent-foundation.mjs init --target /path/to/project
node packages/harness/bin/agent-foundation.mjs doctor --target /path/to/project
node packages/harness/bin/agent-foundation.mjs repository check
```

`init plan` 和 `doctor` 只读；`init` 只写入明确目标，不覆盖同路径不同内容，也拒绝通过 Symlink 越出目标边界。

`init` / `init plan` 仅作为把 `starter/minimal/` 复制到新项目的可选辅助工具；存量项目改造优先遵循 [`Install.md`](../../Install.md) 与 [`project-context-bootstrap`](../../skills/project-context-bootstrap/SKILL.md) 完成诊断、分档选型与本地化落盘。

### Specflow、Knowledge 与上下文

```bash
node packages/harness/bin/agent-foundation.mjs specflow check --target /path/to/project
node packages/harness/bin/agent-foundation.mjs specflow alignment check --target /path/to/project --base origin/main
node packages/harness/bin/agent-foundation.mjs knowledge check --target /path/to/project
node packages/harness/bin/agent-foundation.mjs context resolve --target /path/to/project --task-type "新增或修改 Skill" --paths skills/example
node packages/harness/bin/agent-foundation.mjs knowledge projection plan --target /path/to/project --projection /path/to/knowledge-projection.yaml --spec-id example --reviewed-at 2026-08-06 --paths src,packages
node packages/harness/bin/agent-foundation.mjs knowledge projection apply --target /path/to/project --projection /path/to/knowledge-projection.yaml --spec-id example --reviewed-at 2026-08-06 --paths src,packages
node packages/harness/bin/agent-foundation.mjs knowledge projection verify --target /path/to/project --projection /path/to/knowledge-projection.yaml --spec-id example --reviewed-at 2026-08-06 --paths src,packages
```

`context resolve --paths .` 明确表示以整个项目根目录作为选择范围；具体文件或目录路径仍只选择与其范围相交的 Active Spec、Knowledge 和规则文件。Projection 的 `apply` 只更新已经由人或 Agent 准备好的正文和 Registry 投影，不生成长期知识。Context Resolver 只基于真实文件生成全文加载计划或 Section Index，不生成第二份摘要事实源。

`specflow alignment check` 提供面向高频常规迭代的轻量对齐门禁：校验无变更或确定性非行为豁免（测试、样式、静态资源、生成物、普通文档且排除 `AGENTS.md`/`SKILL.md` 等控制文档，以及 `package.json` 仅改非构建/非生命周期 `scripts`）、单主 Spec 三文档上限、`alignment: pending|complete` frontmatter、必需章节、`AC-NNN + Verify`、`Knowledge Impact` 及最终纯文档对齐提交。它与完整生命周期模式（`specflow check`）并行共存。

对于不需要中心化 Registry 的采用项目，`knowledge check` 与 `context resolve` 支持直接在 `knowledge/*.md` 顶部使用 `owner` + `globs` frontmatter 做去中心化路径路由；存在中心化 Registry 时继续执行完整索引与来源摘要校验。

`doctor` 在规则文件达到 `maxRuleFileBytes` 的 85% 时提前发出 `rule-file-approaching-budget` 预警；支持在 `agent-foundation.json` 的 `context.deprecatedReferences` 中配置废弃路径/词条以扫描 `stale-governance-reference`；在外部项目 `.gitignore` 已忽略 `.agents/skills/<name>` 但 Git 仍跟踪对应副本时发出 `tracked-ignored-skill-copy` 警告。

Context Resolver 同时收到任务类型和路径时，以路径作为更具体的 Route 选择器；任务类型用于补充匹配原因并诊断未知值或冲突。结果中的 `matchedRoutes` 说明选中的任务 Route 和 `matchReasons`，`startPaths` 聚合这些 Route 声明的代码入口，`warnings` 暴露 `unknown-task-type`、`path-route-not-found` 或 `context-selector-conflict`。代码入口只用于后续定位，不会自动进入 Markdown `loadPlan`；旧有 `ruleFiles`、`knowledge`、`activeSpecs` 和 `excludeByDefault` 字段保持兼容。

### Skill 只读检查

```bash
node packages/harness/bin/agent-foundation.mjs skill list
node packages/harness/bin/agent-foundation.mjs skill check --name specflow
```

`skill list` 与 `skill check` 均为只读操作，验证 `skills/` 目录结构、Frontmatter 合法性与内部相对链接完整性。本仓通过 `open-agent` Integration 的 `foundation-source://skills` 声明严格仓内 Source Link（`.agents/skills -> ../skills`），由 `repository check` 与 `doctor` 校验。本仓不提供 Skill 包安装器、受管副本升级器或自动联网更新 Guard；外部项目按需拷贝或通过 Agent Host 原生机制管理 Skill。确定性核心与 Skill 的依赖方向见[长期依赖契约](../../knowledge/deterministic-core-boundary.md)。

### 变更与交付门禁

```bash
node packages/harness/bin/agent-foundation.mjs source-control inspect --target /path/to/project --base <base-ref> --source HEAD --include src,packages
node packages/harness/bin/agent-foundation.mjs change gate check --target /path/to/project --base <base-ref> --source <immutable-source-ref> --spec-id example --phase work
GITHUB_TOKEN=<read-token> node packages/harness/bin/agent-foundation.mjs change gate check --target /path/to/project --base <base-ref> --source <final-source-sha> --spec-id example --phase delivery --required-check 'github-actions/verify@.github/workflows/quality.yml'
```

Source Control Adapter 计算不可变 Merge Candidate 和范围摘要；Change Gate 检查候选与 Active Spec Scope 或受控豁免（`assets-only`、`docs-only` 且排除控制类 Markdown、`generated-only`、`scripts-only`、`styles-only`、`tests-only`）的关系。Delivery 阶段提供 `--required-check` 后，Harness 默认读取 `origin`（没有 `origin` 时要求仓库只有一个 Remote），由注册 Adapter 的 Remote 匹配器自动选择平台和 Repository；`--delivery-remote` 可指定其他 Remote，`--delivery-provider` 与 `--repository` 可成对显式覆盖。当前 GitHub Actions Adapter 只读复核同一最终 Source SHA 的必需 Check，并用 Check Suite 与 Workflow Path 绑定来源；门禁结论只取显式 Check，不要求包含 Delivery 的整个 Workflow Run 先结束。未识别平台、没有对应 Adapter或多 Adapter 同时匹配都会阻断。Remote 路由不猜测哪些检查应成为门禁，该策略仍须由采用方显式声明。

这些 Adapter 均不创建 Commit、远端 Check 或发布，也不把 Check 成功推断为 Branch Protection、合入、部署或上线。

本仓自身在 `.github/workflows/quality.yml` 中运行全量自检与 Delivery Change Gate；外部项目按需拷贝所需零依赖单文件脚本并参考[采用项目 CI 样例](../../templates/ai-friendly-repository/ci/)接入自身流水线。

### 确定性契约

```bash
node packages/harness/bin/agent-foundation.mjs component check --target /path/to/project
node packages/harness/bin/agent-foundation.mjs eval run --skill specflow --target /path/to/foundation-repo
node packages/harness/bin/agent-foundation.mjs eval triage --file /path/to/feedback.json
node packages/harness/bin/agent-foundation.mjs eval source-isolation init --target /path/to/project
node packages/harness/bin/agent-foundation.mjs eval source-isolation check --target /path/to/project --policy /path/to/policy.json
node packages/harness/bin/agent-foundation.mjs evidence check --file /path/to/evidence-bundle.json
node packages/harness/bin/agent-foundation.mjs checkpoint check --file /path/to/checkpoint.json
node packages/harness/bin/agent-foundation.mjs change-validation check --file /path/to/change-validation.json
node packages/harness/bin/agent-foundation.mjs web-evidence summarize --file /path/to/web-evidence.json
node packages/harness/bin/agent-foundation.mjs prefetch check --file /path/to/prefetch-candidate.json
node packages/harness/bin/agent-foundation.mjs design check --file /path/to/design-contract.json
node packages/harness/bin/agent-foundation.mjs tracking check --file /path/to/event-catalog.json
```

这些命令只验证各自声明的窄契约（其中 `eval triage` 仅按三路根因与人工正解门禁聚簇，`eval source-isolation` 是 Git 工作流审计门禁而非操作系统读取沙箱，`change-validation check` 支持可选的 `regression_cases` 生命周期与写入型非生产/清理闸门）。程序通过不证明业务判断、Evidence 独立性、发布授权或真实环境行为正确。

### 规模回归

默认 `npm test` 包含 small 档，覆盖 10 个历史 Spec、3 个 Active Spec、5 个 Knowledge、10 条 Route 和 1 层规则。维护 Harness、Context、Specflow 或 Knowledge 时，额外运行：

```bash
npm run test:scale
```

独立规模回归生成 mature/large 临时项目，最高覆盖 1000 个历史 Spec、3 个 Active Spec、200 个 Knowledge、500 条 Route 和 6 层祖先规则；它验证 Context 只加载 Active Spec、预算降级与排序稳定，并在集合尾部注入失效回执和来源摘要。夹具完全合成、测试后删除，不保存真实项目内容，也不把 Active Spec 数量设为产品硬门禁。

## 内部模块边界

Harness 保持一个 Package 和一个 CLI，对内按以下职责组织：项目骨架、Specflow、Knowledge、Context、只读 Skill 校验、Source Control、Change Gate、Repository Check 和共享基础设施。CLI 只做参数解析与结果输出，领域模块不读取进程参数。

`src/shared/` 拥有跨领域共享的无状态原语与项目清单读取：统一错误类型、项目内路径与 Symlink 安全、只读 Git 调用封装（`git.mjs`）、稳定文件树摘要、受支持 JSON/YAML 子集解析与序列化，以及共享常量与 `agent-foundation.json` 校验。共享模块不得反向导入 `harness.mjs`、Adapter、Framework 或 Skill；各领域实现按目录收口在 `src/init/`、`src/specflow/`、`src/knowledge/`、`src/context/`、`src/change-gate/`、`src/skills/`、`src/doctor/`、`src/component/` 和 `src/repository/`，`harness.mjs` 保留为兼容聚合入口。

Specflow 归档校验（`src/specflow/archive-receipt.mjs`）、轻量对齐校验（`src/specflow/alignment.mjs`）和组件 Registry 校验（`src/component/validate-registry.mjs`）由 `packages/harness/src/` 权威持有，并在对应 `skills/*/scripts/`（`archive-receipt.mjs`、`alignment-check.mjs`、`validate-registry.mjs`）保留字节一致、零外部依赖、可直接单文件拷贝到任意外部项目运行的自包含副本，由 `repository check` 的 `skill-script-sync` 强制校验防漂移。`repository check` 的 `dependency-direction` 检查会静态扫描 `packages/`、`adapters/` 和 `frameworks/`，对任何指向 `skills/` 的静态或动态导入失败关闭。
