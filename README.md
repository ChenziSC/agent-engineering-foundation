# Agent 工程治理骨架

`agent-engineering-foundation` 是面向 Coding Agent 的开源工程治理参考仓、领域 Skill 源仓库与可拷贝自持积木库，提供可复用的项目规则模板、Specflow、领域 Skill、零依赖单文件校验脚本和参考实现。

本仓只补充宿主缺少的项目语义和工程门禁，不重新实现 Agent Host 已有的 Skill/Plugin 安装、权限、Sandbox、Hook、MCP、会话恢复或通用代码探索能力，也不绑定某一家公司的研发平台。

| 本仓直接提供 | 采用方负责补齐 |
| --- | --- |
| 改造指南、规则与 Specflow/Knowledge 模板、领域 Skill、零依赖单文件脚本、参考 Harness 与 Adapter 契约 | Agent Host 原生运行能力、项目专属知识、构建/测试/Lint、本地化裁剪与团队 CI/审批发布策略 |

## 快速开始

### 方式一：让你的 Coding Agent 参考本仓改造目标项目（推荐）

在你的目标项目里，直接对 Coding Agent 说：

> “参考 `agent-engineering-foundation` 仓库的 `Install.md`，先只读诊断我这个项目，按适合我们规模的档位（L1 轻量 / L2 标准 / L3 严格）给出 Agent 工程改造方案，我确认后再本地化落地。”

完整分档选型、可拷入的零依赖单文件脚本清单、安全边界与自验收步骤见 [`Install.md`](Install.md)。改造完成后，所有规则、Skill 和脚本均归属目标项目自身，**不再依赖本仓库或任何外部 npm CLI**。

### 方式二：在本仓本地开发与运行自检

需要 Node.js 20+；仓库自身无运行时依赖。

```bash
npm test
npm run check
node packages/harness/bin/agent-foundation.mjs skill list
node packages/harness/bin/agent-foundation.mjs init plan --target /path/to/existing-project
node packages/harness/bin/agent-foundation.mjs doctor --target .
node packages/harness/bin/agent-foundation.mjs context resolve --target . --task-type "新增或修改 Skill" --paths skills/example
```

完整参考命令、写入边界和模块职责见 [Harness 使用说明](packages/harness/README.md)。

## 仓库分层

| 目录 | 职责 |
| --- | --- |
| `specs/` | 当前研发事项的范围、方案、任务和验证证据 |
| `knowledge/` | 跨任务稳定的事实、设计原因、契约和刷新条件 |
| `docs/` | 能力导航、结构说明、成熟度投影和发布检查 |
| `frameworks/` | 通用问题模型、不变量、Schema 和窄参考实现 |
| `skills/` | Agent 可直接执行的能力编排及其 References、Assets 和 Evals |
| `templates/` | 不属于单一 Skill 的可复制资产 |
| `blueprints/` | 项目接入、扩展点和生产化缺口 |
| `starter/` | 可复制的最小项目接入骨架 |
| `packages/` | 本仓自检 Harness 与参考确定性实现 |
| `adapters/` | Host、版本控制和其他外部系统隔离层 |

目录只在存在真实产物时创建。详细边界和采用路径见[目标仓库设计](docs/目标仓库设计.md)。

## 当前能力边界

当前仓库提供可直接拷贝自持的领域资产与参考实现：面向 Coding Agent 的分档本地化改造指南（`Install.md`）、9 个开放格式领域 Skill（自带零依赖单文件脚本：`alignment-check.mjs`、`archive-receipt.mjs`、`validate-registry.mjs`）、AI 友好代码架构设计清单与仓库模板、Specflow 双模式检查（轻量对齐与完整生命周期）、Knowledge 双模式路由（去中心化 frontmatter `globs` 轻路由与中心化 Registry，执行“代码可自描述内容禁入”准入红线）、Doctor 护栏（85% 规则预算预警、废弃引用扫描、忽略但误跟踪 Skill 副本检测）、最小上下文解析与 Knowledge Projection、本地 Git Merge Candidate 与 Change Gate（含控制类 Markdown 保护与 `scripts-only` 豁免）、Skill Eval 回放/三路失败分流（`eval triage`）/评测来源隔离门禁（`eval source-isolation`）、增量验证双形态回归 Case 与写入安全闸门，以及仓库级依赖方向、脚本同步和脱敏门禁。

真实 Browser、Design、Coverage、Tracking 和企业研发平台 Adapter，以及完整 Agent Runtime、跨仓库事务由采用方按需自行补齐。本仓不再面向外部发布 npm 包或维护消费端自动更新运行时。能力成熟度、证据和缺口的唯一投影见[交付形态与成熟度](docs/交付形态与成熟度.md)。

## 自举治理

本仓使用自身能力管理演进：

- `AGENTS.md` 定义 Agent 工作入口和全仓不变量；
- `skills/` 是唯一 Skill 源码；本仓 `.agents/skills` 使用严格仓内 Source Link（`../skills`），外部项目按需拷贝或通过宿主原生机制使用；
- `specs/*/meta.yaml` 是当前事项状态、关系和影响范围的唯一事实来源；
- `knowledge/registry.yaml` 与 `knowledge/code-entry-map.yaml` 路由长期知识；
- Commit、Push、事项终态和外部发布分别需要对应授权。

## 文档入口

- [目标项目 Agent 工程改造指南](Install.md)
- [能力地图](docs/能力地图.md)
- [目标仓库设计](docs/目标仓库设计.md)
- [交付形态与成熟度](docs/交付形态与成熟度.md)
- [能力问题图谱](docs/能力问题图谱.md)
- [公开发布检查清单](docs/公开发布检查清单.md)
- [公开内容来源说明](docs/公开内容来源说明.md)
- [公开泛化与脱敏复用政策](knowledge/public-generalization-policy.md)
- [Harness 使用说明](packages/harness/README.md)
- [Adapter 扩展说明](adapters/README.md)

## 语言与许可

中文是仓库内容和协作沟通的首要语言。代码标识符、命令、文件格式字段和通行技术术语可以保留英文；核心内容不要求中文读者依赖英文材料理解。

Copyright 2026 ChenziSC。本仓内容采用 [Apache License 2.0](LICENSE)。首次公开发布前按照[公开发布检查清单](docs/公开发布检查清单.md)完成权属确认、行为评估和最终扫描。
