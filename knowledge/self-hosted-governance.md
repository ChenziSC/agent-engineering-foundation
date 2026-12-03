# Knowledge：仓库自举治理

## 注册信息

- ID：`self-hosted-governance`
- 状态、适用范围、复核时间、权威来源和刷新条件以 [Knowledge Registry](registry.yaml) 中的同 ID 条目为准。

## 摘要

仓库必须使用自己提供的 Specflow 和 Knowledge 治理自身变化。自举不是展示案例，而是用真实维护工作验证上下文恢复、状态所有权、归档、知识投影和检查机制是否可用。

## 稳定事实

- `specs/` 保存当前需求、方案、任务、验证和生命周期；
- `meta.yaml` 是事项状态、关系和影响范围的唯一事实来源；
- 需要长期追溯的行为事项以 Meta 与 Spec 为最小集合；Plan、Tasks、Research、Validation Report 只在承担独立职责时创建，未创建项在 Meta Artifact Map 中写 `null`；
- Spec 正文仅引用 Meta 中的状态、关系和影响范围，不复制会随事项演进的第二套动态事实；
- 完整 Meta Schema 与 `specflow check` 负责精确字段、产物路径、本地关系和终态证据链校验；程序检查不取得终态授权；
- `knowledge/` 只保存长期稳定事实、设计原因、契约和刷新条件；
- 根 `AGENTS.md` 保存全仓不变量、目录地图和路由规则；
- 当前任务进度不能进入 Knowledge，长期设计原因不能只留在聊天；
- 不为历史批量伪造 Spec、Plan、Tasks、归档回执或验证证据；
- 普通提交、推送和 PR/MR 不构成归档授权。
- `skills/` 是本仓唯一 Skill 源码；本仓根 Integration Manifest 通过受控 Source 配置让 `.agents/skills` 精确指向同仓 `skills/`，安装状态、Doctor、Distribution 和 Repository Check 共同验证该入口。采用项目不继承该特例，仍使用摘要约束的受管副本。
- Continuous CI 固定执行单元测试、规模回归、Repository Check、Doctor、Distribution Verify、Knowledge 和 Specflow；功能分支只由 Pull Request 事件产生 Required Check，Push 事件限默认分支，避免同一 Source SHA 的同名 Check 形成歧义。PR Delivery Job 在 Continuous 成功后检出同一 Source SHA，并通过 PR 正文显式关联 1～3 个 Spec，或声明一个由完整候选路径证明的既有受控豁免；两者不能混用。门禁失败后仍执行只读工作区复核。平台由 Git Remote 与 Registry 路由，Workflow 不替代 Branch Protection、审批或合入授权。
- 不可变包必须从具有公共元数据的干净 Commit 构建并记录 Source Revision、目标 npm Registry 与制品摘要；手动 `publish-npm` Workflow 仍要求独立的 Tag、npmjs 凭证与发布授权，不能因本地构建成功、Tag 或 Workflow 存在而声称已发布，也不创建 GitHub Release。
- 单事项目录内 Receipt、Lifecycle Event 和 Meta 的确定性生命周期由 `packages/harness/src/specflow/archive-receipt.mjs` 权威持有，`skills/specflow/scripts/archive-receipt.mjs` 保持经 `repository check` 字节一致性校验的自包含分发副本：先不可覆盖地写入并回读证据，再最后原子更新 Meta；脚本不计算未知版本变化，也不自行确认授权。
- Harness 根据任务类型、相关路径、Active Meta、Knowledge Registry 和 Code Entry Map 生成最小加载计划；同时提供任务类型和路径时以路径 Route 为更具体选择器，并返回匹配原因、代码入口和未知或冲突 warning；Active Spec 只加载 Meta 实际声明的 Spec、Plan、Tasks，在可配置预算内全文加载，超限时只返回确定性的章节与未完成项位置索引；Registry 使用权威来源摘要暴露知识过期风险，但不自动改写知识状态或正文。
- Context、Specflow 和 Knowledge 的容量回归使用临时生成的三档合成项目；历史 Spec 可扩展到 1000 个，但正常 Active Spec 固定不超过 3 个，并通过尾部失效回执、来源摘要和悬空 Route 验证完整集合不会漏检。该测试规模不是采用项目的硬性并发门禁。
- Context Resolver 按请求路径加载根级与祖先规则；Doctor 检查规则文件预算、失效入口、结构性路由矛盾和已登记规则的精确继承重复。精确重复只产生不回显正文的警告，自然语言语义冲突仍由 Agent 或人工判断。
- 面向高频常规迭代的采用项目，Harness 另提供 Specflow 轻量对齐模式（`specflow alignment check`：三文档上限、`alignment: pending|complete`、diff 自动关联主 Spec、最终纯文档对齐提交与细粒度非行为豁免）和去中心化 Knowledge frontmatter `globs` 轻路由；`change gate` 的 `docs-only` 豁免排除控制类 Markdown 并新增 `scripts-only` 语义豁免；Doctor 新增规则体量 85% 预警、可选 `deprecatedReferences` 死引用扫描和 `.gitignore` 已忽略但仍被跟踪的受管 Skill 副本警告。本仓自举仍维持完整生命周期模式与中心化 Knowledge Registry。
- 本地 Git Source Control Adapter 使用显式 Include/Exclude 范围，从不可变 Base/Source 计算 Merge Candidate 摘要；范围内脏内容或候选冲突会阻断，且不会自行 Stage、Commit 或 Push。
- 当存在不可变 Base/Source 时，Change Gate 对完整候选执行一个或多个 Spec 的显式集合关联和 Scope 并集覆盖，或者使用受控路径型豁免；交付阶段逐项复核 Archived Receipt、Lifecycle 摘要链和同一最终候选摘要。Include/Exclude 只限定 Receipt 摘要复核范围，不能缩小关联检查范围。
- Change Gate 结果是仓库内可复核证据，不是终态授权或外部交付成功证明；当前工作区没有获准形成不可变版本时，应明确记录“未执行”，不得自行提交以让门禁通过。
- Delivery 阶段声明 Required Checks 后，Change Gate 从 Git Remote 与 Adapter Registry 自动选择平台 Provider；在本地候选、Scope 和 Receipt 均通过后，当前 GitHub Actions Adapter 只读复核同一最终 Source SHA 上 App、Check Name 与 Workflow Path 精确匹配的 Check，并用 Check Suite/Workflow Run 绑定来源。门禁只取显式 Required Check 的结论，不等待包含当前 Delivery 的整个 Workflow Run 结束，避免自依赖；未被选择的 Job 不自动扩张为门禁。平台路由不自动猜测门禁策略；该证据不等于 Branch Protection、PR 审批、合入、部署或发布，认证和原始 API 响应不进入结果。
- Foundation PR #2 已在归档提交 `aa8ac3f` 上完成同一 Source SHA 的 Verify 与 Delivery 正向检查并合入主分支；该真实自举证据只证明当前显式 Required Check 与 Delivery Gate 闭环，不证明 Branch Protection、审批、部署、发布或其他 Git Provider。
- Skill 行为成熟度使用 Case、Rubric、脱敏 Trace 和 Replay 配置形成可重算证据；Runner 动态读取真实目录并执行阻塞优先评分，但不把评分者的语义判断伪装成确定性事实，也不固定模型或推理强度。
- 行为 Replay 与真实采用观察分层保存：Replay 决定所测行为是否达到行为成熟度门禁，真实样本对照补充外部有效性、上下文成本和适用范围。成本回归或覆盖不足必须保留为限制，但不能改写正式 Replay 已通过的事实，也不能被 `validated` 标签掩盖。
- 高频 Skill 主入口使用渐进披露：普通 Spec/Plan 任务只加载核心工作流，归档、Lifecycle、关系事务和 Delivery Gate 的完整契约仅在对应终态场景触发时读取既有 Reference；固定治理输入缩减与端到端 Token 必须分层报告，不能用前者推断后者稳定下降。
- Distribution Manifest 以运行时文件摘要声明允许分发的 Skill，独立推荐契约声明默认选择、条件性必需说明、理由和适用条件。Agent Host 负责询问用户；CLI 的 Plan/Verify 只读，首次 Apply 要求显式 Profile，`--include-skill` 表达 `core + 可选项`。Apply 只写所选 Profile、显式可选项与已有受管 Skill 的并集，并为消费者安装唯一共享 Update Guard；九个现存 Skill 和未来 Skill 通过统一标记调用该 Guard，Repository Check 对遗漏失败关闭。Guard 以 24 小时 TTL 查询 npm 稳定版本，命中新版时复用精确版本 Upgrade；网络或冲突失败保留旧版。`upgrade plan/apply` 继续负责版本方向、Profile、采用方修改和写后 Verify。Foundation 生产者模式固定 `full`，只迁移摘要一致的受管副本，并严格校验 `.agents/skills -> ../skills`；不安装 Guard、不访问 Registry、不自更新，源码修改由 Host 下次读取直接可见，但发布检查仍要求 Manifest 摘要同步。

## 设计原因

如果仓库自身不使用这些能力，模板和规则只能证明“看起来完整”，不能暴露真实维护中的上下文体量、重复事实源、状态漂移和归档循环依赖。真实自举能把治理能力变成持续回归场景。

## 变更分流

通常建立或继续 Spec：

- 新增或实质修改 Skill、Framework、Blueprint、Harness、Adapter 或 Validator；
- 改变仓库定位、公开契约、目录职责、生命周期、安全门禁或成熟度；
- 工作需要跨阶段、跨会话或多个目录协同。

通常不建立 Spec：

- 不改变语义的错别字、链接和格式修正；
- 机械生成文件刷新；
- 用户明确要求的单一低风险维护动作，且没有其他规则要求。

## 状态与知识流

```text
维护请求
→ 选择或建立 Active Spec
→ Meta + Spec + 按需产物
→ 实现与风险匹配的验证
→ 明确授权后 Archive
→ 将长期稳定 WHY 投影到 Knowledge
```

归档失败时保持 Active；Knowledge 更新失败不能伪装成归档完成。语义复核、正文和 Registry 条目先由 Agent/人工准备，再通过 Projection Plan/Apply/Verify 机械校验路径覆盖并刷新状态、来源摘要与取代关系；`last_projection` 指纹只服务于幂等恢复。Receipt 或 Event 已写但 Meta 最后写失败时，保留已验证证据和原 Meta，使用完全相同的候选恢复，不能覆盖重建。两个终态事项的父子或取代关系使用 Relation Transaction：先验证严格互反并写事务意图与双方 Event，再逐侧投影 Meta；跨文件中断可能短暂暴露中间态，但同一候选可幂等补齐，不能声称绝对原子或已回滚。Active 事项关系事务、三个及以上事项关系事务和跨仓库关系事务仍是显式扩展边界。

## 常见失败

| 失败模式 | 原因 | 正确做法 |
| --- | --- | --- |
| 简单行为也固定生成完整文档套件 | 把治理变成仪式并增加上下文 | 保留 Meta + Spec，其他产物按真实职责创建 |
| 当前 Tasks 复制到 Knowledge | 混淆写模型和长期读模型 | Knowledge 只记录稳定结果和原因 |
| 来源摘要变化后只刷新 Digest | 把机械一致性冒充语义复核 | 先判断长期结论是否仍成立，再更新正文、状态和证据 |
| 为旧提交补齐漂亮历史 | 追求形式完整 | 只从真实采用时点开始，历史按证据触达 |
| Commit 后自动 Archived | 把机械动作当业务授权 | 保持 Active，等待明确收口意图 |
| 为了运行 Change Gate 自行 Commit | 把验证前置条件误当授权 | 保持未执行，等待有权限的一方形成不可变候选 |
| 自举规则只约束使用方 | 仓库自身不回归 | 本仓使用同一 Manifest、Distribution、Doctor 与 CI 契约持续回归 |
| 源码 Skill 与运行时入口同时手改 | 把入口变成第二事实源 | 本仓只修改 `skills/` 并验证 Source Link；采用方只通过 Distribution 更新副本 |
| 为生产者便利允许任意 Symlink | 扩大路径逃逸和消费者绕过面 | 只接受 Foundation 源码根的 `.agents/skills -> ../skills`，其他链接失败关闭 |
| 有 npm 发布 Workflow 就声称已发布 | 混淆交付能力与外部写操作 | 分别记录构建器验证、Tag 授权、Registry integrity 与真实 npm Evidence |
