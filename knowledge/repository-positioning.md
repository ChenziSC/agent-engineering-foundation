# Knowledge：仓库定位与产物分层

## 注册信息

- ID：`repository-positioning`
- 状态、适用范围、复核时间、权威来源和刷新条件以 [Knowledge Registry](registry.yaml) 中的同 ID 条目为准。

## 摘要

本仓库为不同 Harness Agent 提供可复用的工程治理规范、领域 Skill、确定性 Validator 和采用骨架。它补充宿主缺少的项目语义与可复核门禁，不建设平行的通用 Agent Runtime。

## 稳定事实

- 仓库面向其他公司、团队和个人项目，不面向单一业务系统；
- 核心治理在没有私有平台时仍应可使用；
- Framework 和 Knowledge 解释问题、原因、边界与不变量；
- Docs 面向读者提供能力导航、目标结构、成熟度投影、发布检查和来源声明，不重复 Framework、Skill 或 Knowledge 的完整正文；
- Skill、Starter、Template 和 Blueprint 支持项目采用；
- Harness 和 Validator 负责仓库专有的确定性检查，Adapter 只隔离真实 Provider、语言工具链或无法由开放内容消除的宿主差异；
- 当前最小参考实现覆盖 Starter、带版本来源且可独立打包的 CLI、Specflow、Knowledge、可解释的 Context 路由、项目级兼容 Skill 运行时分发与精确版本驱动的安全升级、Bootstrap/Continuous/Delivery 三级采用模板、本地 Git Change Gate、基于 Remote 与 Registry 的交付平台自动路由、可选 GitHub Actions Check/Workflow 只读证据、确定性契约检查和仓库静态检查；本仓自身使用根 Manifest、严格仓内 Skill Source Link 和同一套 Doctor/Distribution/Context/Knowledge/Specflow 检查，采用项目继续使用摘要约束的不可变副本；
- 采用项目可在完整生命周期模式与轻量对齐模式（`specflow alignment check`）之间按风险选择，也可在中心化 Knowledge Registry 与去中心化 frontmatter `globs` 轻路由之间按项目体量选择；两者共存且互不破坏。
- 不可变包构建器只接受具有公共元数据的干净 Git Commit，生成 npm tarball 与包含 SemVer、Source Revision、SHA-256、目标 Registry 和 npm 摘要的 Release Manifest；手动 `publish-npm` Workflow 从版本 Tag 向 npmjs.org 发布该 tarball并回读 integrity，不创建 GitHub Release；Workflow、Tag 或 Run 存在不代表 npm 发布成功；
- Context、Specflow 与 Knowledge 的规模边界使用完全合成的 small/mature/large 临时项目回归，最高覆盖 1000 个历史 Spec、3 个 Active Spec、200 个 Knowledge、500 条 Route 和 6 层祖先规则；该回归证明所测容量、预算降级和尾部错误检测，不证明真实大型团队采用效果；
- `project-context-bootstrap` 的 7 个正式 Replay Case 已在声明范围内验证触发边界、状态语义、不确定性与敏感信息控制，行为资产标记为 `validated`；同源码同任务的真实样本只读对照仍显示规则审计和普通任务的上下文成本没有稳定下降，因此不外推为成本优化、长期团队、大型项目或其他 Host 已验证；
- 适合程序判定的 Meta、Evidence/Claim、Checkpoint、增量覆盖、Web Evidence、Design Contract、Event Catalog、Skill Eval 和项目组件 Registry 已提供零依赖参考实现，语义真实性、抽象价值和发布授权仍由 Agent 或人工判断；
- 仓库同时提供语言无关的 AI 友好代码架构设计模式清单、面向真实失败的 Skill/Knowledge/Engineering 三路分流聚簇与人工正解门禁、评测用 Git 来源隔离审计门禁，以及增量验证矩阵的可选双形态回归 Case 与写入安全闸门；
- 安全变更、Design-to-Code 和埋点治理以独立 Skill 编排 Agent 判断；真实 Coverage、Browser、Design、SDK 和数据平台通过采用方 Adapter 接入；
- 项目自有基建通过 Integration Manifest 和显式 Registry 接入；公共核心不动态加载私有代码；
- 组织专有词表保存在公开 Git 之外，由发布检查时显式注入且不在结果中回显；
- 领域 Skill 可以选装，不应成为核心 Harness 的强制依赖；
- Skill 的原生安装、权限、Sandbox、通用 Hook、MCP、会话与用户询问由目标 Host 负责；本仓兼容 Distribution 对采用项目写入 Manifest 声明的运行时副本和唯一共享 Update Guard，独立推荐契约提供默认选择、条件性必需说明、理由和适用场景。首次 Apply 要求显式 Profile，`--include-skill` 表达 `core + 可选项`，实际维护集合保留已有受管 Skill 且不隐式卸载。消费项目中的 Skill 触发后通过 24 小时 TTL Guard 查询 npm 稳定版本，精确复用 Upgrade 并在成功后重读当前 Skill；失败保留旧版。Foundation 源码根只允许 `.agents/skills -> ../skills` 的生产者 Source Link，并固定使用 `full`，不安装 Guard、不联网检查、不自更新。显式 `upgrade plan/apply` 本身不查询 Registry 或选择 `latest`。Manifest、推荐契约与 Verify 证明发布白名单、推荐选择、内容摘要、Guard 和运行时入口一致性，不证明项目配置、外部 Adapter、Host 缓存或业务行为就绪。
- 新能力必须证明相对宿主基线的增量价值、直接消费者和验证方式；通用代码探索、计划、测试和权限遵循不能单独包装成仓库能力。

## 设计原因

只有文档时，使用方仍需自己发明目录、安装、检查和维护流程；只有工具时，维护者无法理解为什么存在某项门禁，也难以在环境变化后正确演进。因此仓库需要同时保留：

```text
为什么需要
→ Framework / Knowledge

如何发现与判断当前状态
→ README / Docs

如何采用
→ Starter / Preset / Skill / Template / Blueprint

如何确定执行
→ Harness / Validator / Adapter / Test
```

## 核心契约

| 契约 | 提供方 | 消费方 | 变化影响 |
| --- | --- | --- | --- |
| 仓库上下文与规则 | AGENTS、Knowledge | Agent、维护者 | 影响任务路由和安全边界 |
| 当前交付状态 | Specflow Meta 与产物 | Agent、CI、维护者 | 影响执行、恢复和归档 |
| Skill 内容 | Skill 源目录 | Harness、Agent Host | 影响发现、安装和行为 |
| Skill 安装建议 | Distribution 推荐契约 | Agent Host、维护者、采用项目、兼容 Harness | Agent 展示并询问，CLI 校验显式 Profile/可选项；不产生自动分类、依赖求解或卸载授权 |
| Foundation 与 Skill 发布版本 | 根 Package 版本、不可变 Source Revision、Release Manifest、Distribution 安装状态、Manifest 与源目录摘要 | 维护者、采用项目、Host 原生发布流程、兼容 Harness | 影响工具来源、制品摘要、发布白名单和内容可复核版本；构建器与 Workflow 存在不代表正式发布已执行 |
| Skill 外部依赖 | Skill 自包含脚本或 Host 原生依赖声明 | Agent Host、Skill | 影响安装后是否可执行，不由本仓发明通用协商协议 |
| 行为评估证据 | Case、Rubric、脱敏 Trace 与 Replay | Runner、评审者 | 影响成熟度和回归判断，不选择调用模型 |
| 确定性检查 | Harness、Validator | 项目、CI | 影响接入与交付门禁 |
| 领域确定性契约 | Checkpoint、Change Validation、Web Evidence、Design Contract、Event Catalog、Component Registry | Skill、Agent、采用方 Adapter | 约束结构与证据边界，不替代领域语义判断 |
| 外部集成 | Adapter | Harness、Skill | 影响可选平台能力，不改变核心语义 |
| 仓库静态检查 | Harness、仓外私有词表 | 维护者、CI | 提供可重复基线，但不替代法律和人工复核 |

## 常见失败

| 失败模式 | 原因 | 正确做法 |
| --- | --- | --- |
| 只有大量 Markdown，没有快速接入路径 | 把设计完成误当成交付完成 | 为核心治理提供 Starter 和最小 Harness |
| 所有领域 Skill 默认安装 | 没有区分核心、接入期与可选能力 | Manifest 只定义发布白名单；Agent 展示推荐理由并询问 `core`、`full` 或 `core + 可选项`，CLI 阻止静默首次 Apply |
| 核心依赖某个公司平台 | Adapter 边界缺失 | 核心只认识公开契约和 Provider 接口 |
| 工具存在但没有设计原因 | 只沉淀 HOW | Framework 和 Knowledge 同步说明 WHY 与边界 |
| Docs 为每项能力复制完整契约 | 把读者导航变成第二事实来源 | Docs 直接链接 Framework、Skill、Template 和 Blueprint |
| 文档把未来能力写成已落地 | 成熟度和证据脱节 | 用 Spec 和 Validation Report 区分状态 |
| 把宿主基础行为包装成 Skill | 没有新的领域语义、确定性或外部接入 | 复用 Host 原生能力，只保留增量契约与 Eval |
| 为假设中的多宿主差异建 Runtime | 先设计抽象、后寻找消费者 | 先用开放 Skill 内容兼容，真实差异才加薄 Adapter |
