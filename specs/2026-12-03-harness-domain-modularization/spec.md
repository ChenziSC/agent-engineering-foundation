# Spec：Harness 领域模块化与依赖方向门禁

## 基本信息

- 事项 ID：`2026-12-03-harness-domain-modularization`
- 创建日期：`2026-12-03`
- 事项状态、关系和影响范围以事项目录内的 `meta.yaml` 为唯一事实来源。

## 背景与准入

1. **目标问题**：
   - `packages/harness/src/harness.mjs` 已增长至 4,259 行，集中承载项目初始化、Specflow、Knowledge、Context、Change Gate、Skill Distribution、Upgrade、Doctor 和 Repository Check 全部实现，单次修改阅读面大、模块边界模糊；
   - `packages/harness/src/harness.mjs` 与 `packages/harness/bin/agent-foundation.mjs` 仍存在指向 `skills/specflow/scripts/archive-receipt.mjs` 和 `skills/project-component-governance/scripts/validate-registry.mjs` 的反向导入债务，且 `skills/project-component-governance/scripts/validate-registry.mjs` 跨 Skill 相对导入 `skills/specflow/scripts/archive-receipt.mjs`；
   - `repository check` 尚未对 `packages/`、`adapters/`、`frameworks/` 反向导入 `skills/` 做确定性静态阻断。
2. **主流 Harness Agent 已有基线**：主流 Agent Host 可以搜索和编辑超大单文件，也能根据提示词遵循分层约定，但不负责维护仓库内部的确定性模块所有权与静态依赖方向门禁。
3. **增量缺口**：把共享确定性实现移回稳定的 `packages/harness/src/` 所有者、按领域清晰拆分内部模块，并在 `repository check` 中以确定性检查强制阻断反向依赖回潮。
4. **直接消费者**：
   - `agent-foundation` CLI、Harness 内部领域模块与测试套件；
   - `skills/specflow/scripts/archive-receipt.mjs` 与 `skills/project-component-governance/scripts/validate-registry.mjs` 薄入口；
   - 通过 `repository check` 与 CI 维护本仓演进的维护者和 Agent。
5. **验证方式**：默认 129+ 项单测与新增依赖方向/模块化单测、`npm run test:scale`、`npm run check`、`doctor`、`specflow check`、`knowledge check`、`distribution verify` 及隔离 `npm pack` 闭环测试。
6. **删除条件**：若某个拆分子模块长期没有独立边界或反而引入循环依赖与维护跳转负担，应合并回相邻领域模块；依赖方向门禁在仓库仍维持 `packages/adapters/frameworks` 与 `skills` 分层时持续保留。

## 目标

- 把 Specflow 归档/生命周期校验与 Component Registry 校验的权威实现迁移至 `packages/harness/src/specflow/archive-receipt.mjs` 与 `packages/harness/src/component/validate-registry.mjs`；
- `skills/specflow/scripts/archive-receipt.mjs` 保留经 `repository check` 字节一致性校验的自包含分发副本（确保仅通过 `npm exec` 接入的消费项目仍可离线零依赖执行）；`skills/project-component-governance/scripts/validate-registry.mjs` 收敛为薄入口并移除跨 Skill 相对导入；
- 按命令域拆分 `packages/harness/src/harness.mjs` 内部实现，保持 `packages/harness/src/harness.mjs` 的全部公开导出、`internals`、CLI 行为、错误码与 JSON 输出向后兼容；
- 在 `repository check` 中新增静态依赖方向检查（`dependency-direction`），对 `packages/`、`adapters/`、`frameworks/` 静态或动态导入 `skills/` 失败关闭；
- 同步更新 `distribution/manifest.yaml` 内容摘要、`packages/harness/README.md` 和相关长期 Knowledge。

## 非目标

- 不新增 npm Package、CLI 命令或新的外部 Adapter；
- 不改变任何现有治理契约、错误码、JSON 输出字段、YAML 子集解析规则或安全策略；
- 不在本事项中修改 Specflow 流程模式或 Knowledge 准入规则（留待后续独立事项推进）；
- 不执行未获授权的归档、Commit、Push 或 npm 发布。

## 完成条件

- [x] **AC-001** `packages/`、`adapters/`、`frameworks/` 下所有源码与测试均不再导入 `skills/**`，共享实现由 `packages/harness/src/specflow/archive-receipt.mjs` 与 `packages/harness/src/component/validate-registry.mjs` 权威持有。
- [x] **AC-002** `skills/specflow/scripts/archive-receipt.mjs`（经 `skill-script-sync` 一致性校验的自包含副本）与 `skills/project-component-governance/scripts/validate-registry.mjs`（薄入口）均通过既有单测、独立消费目录离线执行校验及包内发布校验，且不再存在跨 Skill 相对导入。
- [x] **AC-003** `packages/harness/src/harness.mjs` 拆分为清晰的领域子模块并收敛为薄聚合导出入口，所有公开函数、错误类、`internals` 和 CLI 行为保持完全兼容，无循环导入。
- [x] **AC-004** `repository check` 新增 `dependency-direction` 确定性检查，针对合成反向导入用例能够稳定失败关闭并报告明确错误码，且本仓检查通过。
- [x] **AC-005** `distribution/manifest.yaml` 摘要、`packages/harness/README.md` 及长期 Knowledge 同步一致；`npm test`、`npm run test:scale`、`npm run check`、`doctor`、`specflow check`、`knowledge check`、`distribution verify` 和 `git diff --check` 全部通过。

## 约束

- 技术约束：继续保持 Node.js 20+ 与零运行时依赖；
- 兼容约束：不得破坏 `packages/harness/src/harness.mjs` 公开导出签名、错误码、CLI 退出码或 `npm pack` 产物边界；
- 公开边界约束：所有代码、注释、文档与测试夹具均保持完全通用与脱敏，不包含任何私有组织、平台或内部系统标识。
