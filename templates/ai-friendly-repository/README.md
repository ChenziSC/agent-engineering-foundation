# AI 友好仓库模板

成熟度：`usable`

这套模板用于让 Agent 以最小上下文找到仓库规则、模块约束、长期知识、代码入口和当前交付产物。

## 文件

- [根规则模板](root-instructions/AGENTS.template.md)
- [模块规则模板](module-instructions/AGENTS.template.md)
- [长期知识条目模板](knowledge-entry/knowledge-entry.template.md)
- [契约化上下文框架](../../frameworks/context-contract/README.md)
- [存量项目上下文与知识候选引导 Skill](../../skills/project-context-bootstrap/SKILL.md)
- [知识注册表示例](knowledge-registry/registry.example.yaml)
- [代码入口映射示例](knowledge-registry/code-entry-map.example.yaml)
- [人工检查清单](review-checklist/repository-context-checklist.md)
- [检查报告模板](review-checklist/repository-context-review-report.template.md)
- [AI 友好代码架构设计模式与演进清单](code-architecture-checklist.md)
- [可选的 GitHub Actions 持续治理模板](ci/github-actions.yml)
- [可选的 GitHub Actions 交付门禁模板](ci/github-actions-delivery.yml)

## 使用顺序

1. 让 Coding Agent 按根目录 [`Install.md`](../../Install.md) 与 [`project-context-bootstrap`](../../skills/project-context-bootstrap/SKILL.md) 对目标项目做只读诊断，确定改造档位（L1 轻量 / L2 标准 / L3 严格）。
2. 维护者审核项目特有候选（规则、稳定契约、Knowledge、代码入口）与待拷入清单；获得授权后再写入或人工合并，不覆盖未知内容。
3. 填写根规则 `AGENTS.md`，只保留全仓不变量、真实可用命令和最短仓库地图；只在规则密集且稳定的模块增加模块规则。
4. 把经批准且长期有效的架构、契约和历史原因写成 `knowledge/*.md`（中小项目优先用条目顶部 `globs` frontmatter 去中心化路由，无需强求中心化 `registry`）；普通任务的调研视图留在当前 Spec，不写进长期知识。
5. 当前需求、计划和任务通过 `specs/` 管理（高频常规项目优先轻量对齐模式，强审计项目按需采用完整生命周期模式）。
6. 需要 CI 确定性检查时，按需将所需零依赖单文件脚本（如 `skills/specflow/scripts/alignment-check.mjs`、`skills/project-component-governance/scripts/validate-registry.mjs` 或 `frameworks/*/scripts/*.mjs`）复制到目标项目 `scripts/`，再参考 [可选的 GitHub Actions 持续治理模板](ci/github-actions.yml) 接入项目自身 CI；改造完成后目标仓库彻底脱离本仓运行。
7. 发布或大规模调整前使用人工检查清单复核自然语言语义冲突。

## 三档改造路径

| 档位 | 适用项目 | 落盘产物 | 外部依赖 |
| --- | --- | --- | --- |
| L1 轻量档 | 个人项目、小仓库、高频迭代 | 精简 `AGENTS.md` + 轻量 `specs/`（`spec-light.md`）+ 1～2 个按需 Skill | 零外部依赖、零脚本依赖 |
| L2 标准档 | 多人协作、中大型业务仓库 | 根与高频模块 `AGENTS.md` + `globs` 路由 `knowledge/*.md` + 轻量 `specs/` + 按需 Skill + 拷入目标仓 `scripts/` 的零依赖单文件脚本与 CI | 零外部依赖（脚本归目标仓自持） |
| L3 严格治理档 | 高风险平台、强审计仓库 | 完整 `meta.yaml` + `archive-receipt.mjs` 归档链 + 中心化 Knowledge Registry + 按需裁剪自持的门禁脚本与 Delivery CI 模板 | 零外部依赖（全部归目标仓自持） |

两个 CI 模板均为只读门禁样例，不执行 Commit、Push、归档、发布或外部平台写入；接入前请先按目标项目默认分支名称和实际自持脚本路径做本地化调整。

## 分层原则

### 根规则

只包含：

- 全仓必须遵守的约束；
- 顶层模块地图；
- 常用验证命令；
- 破坏性操作和权限边界；
- 下层规则的发现方式。

不要放具体任务进度、长篇架构解释或某个模块的局部细节。

### 模块规则

只有满足以下条件才创建：

- 模块有不同于全仓的稳定约束；
- Agent 经常在该模块犯相同错误；
- 规则适用范围可以通过目录明确表达。

不要为每个目录机械复制根规则。

### 长期知识

适合记录：

- 稳定架构；
- 核心契约；
- 重要技术决策及原因；
- 常见失败模式；
- 代码入口。

不适合记录：

- 本周进度；
- 尚未确认的猜测；
- 单次故障过程；
- 当前任务的待办。

### 任务调研视图

任务调研视图用于回答“当前任务实际涉及哪些入口、符号、数据元素、消费者和异常分支”。需要保存时应绑定候选版本和 Evidence，进入当前 Spec 的 Plan、Research 或 Evidence；不要为了复用方便直接写入长期知识。它由 Agent Host 的普通任务工作流按需生成，不是 Bootstrap 的公开模式，也不等于字段级 AST 数据流切片。只有其中的结论跨任务稳定、具有权威来源并经维护者批准时，才提升为稳定契约。

### 当前交付产物

当前范围、方案、任务和状态由 Specflow 或等价产物管理。知识条目只保存引用，不能成为第二事实源。

## 冲突处理

发现规则冲突时：

1. 标明冲突范围；
2. 找到应当权威的最窄来源；
3. 不静默合并语义不同的规则；
4. 未经确认不删除原规则；
5. 修复后更新 Registry 和引用。

## 新鲜度

知识条目至少声明：

- 适用范围；
- 最后复核日期；
- 依赖的代码入口或契约；
- 触发重新复核的变化。

过期知识先标记 `review-required`，不自动删除。

## 首期不包含

- 自然语言规则冲突的自动判断；
- 自动删除或改写规则；
- 特定 Agent 产品的安装器；
- 真实公司、仓库或人员信息。
