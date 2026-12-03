# Plan：Harness 领域模块化与依赖方向门禁

## 模块与所有权规划

1. **确定性核心迁移（消除 `packages/** → skills/**` 反向依赖）**
   - `packages/harness/src/specflow/archive-receipt.mjs`：承载 Specflow Meta、Receipt、Lifecycle Event、Relation Transaction 校验与序列化逻辑；
   - `packages/harness/src/component/validate-registry.mjs`：承载组件 Registry 与静态导出/消费者检查，依赖 `../specflow/archive-receipt.mjs` 的 `parseYamlSubset`；
   - `skills/specflow/scripts/archive-receipt.mjs`：保持与权威实现字节一致的自包含分发副本，由 `repository check` 的 `skill-script-sync` 强制校验防漂移，确保 `npm exec` 消费项目可离线零依赖运行；
   - `skills/project-component-governance/scripts/validate-registry.mjs`：保留薄入口，移除原跨 Skill 相对导入，消费项目通过 `agent-foundation component check` 执行；
   - 更新 `packages/harness/bin/agent-foundation.mjs`、`packages/harness/test/harness.test.mjs` 与 `packages/harness/test/fixtures/synthetic-governance-project.mjs` 的导入路径。

2. **按命令域拆分 `packages/harness/src/harness.mjs`**
   - `packages/harness/src/shared/constants.mjs`：跨领域只读常量与纯辅助函数（不导入领域模块、Adapter、Framework 或 Skill）；
   - `packages/harness/src/specflow/governance.mjs`：`checkSpecflowGovernance` 与关系环检测；
   - `packages/harness/src/knowledge/governance.mjs`：规则导航、索引加载、`checkKnowledgeGovernance`、`planKnowledgeProjection`、`applyKnowledgeProjection`、`verifyKnowledgeProjection`；
   - `packages/harness/src/context/resolver.mjs`：`resolveProjectContext`；
   - `packages/harness/src/change-gate/index.mjs`：`inspectSourceControlSnapshot`、`checkChangeGate` 及本地/外部交付证据衔接；
   - `packages/harness/src/init/index.mjs`：`planProjectInit`、`initProject`；
   - `packages/harness/src/distribution/index.mjs`：Skill 检查/发现、项目 Manifest 与状态读写、推荐契约、`planSkill`/`installSkill`/`updateSkill`、`planDistribution`/`applyDistribution`/`verifyDistribution`、`planUpgrade`/`applyUpgrade`；
   - `packages/harness/src/doctor/index.mjs`：`doctorProject`；
   - `packages/harness/src/repository/check.mjs`：`checkRepository`、Git 对象扫描与静态依赖方向门禁；
   - `packages/harness/src/harness.mjs`：薄聚合导出层，保持 100% 公共 API 兼容。

3. **静态依赖方向门禁（`dependency-direction`）**
   - 在 `packages/harness/src/repository/check.mjs` 中扫描 `packages/`、`adapters/`、`frameworks/` 下的 `.mjs`/`.js`/`.cjs` 文件；
   - 检测指向 `skills/` 路径的静态 `import`/`export ... from`、动态 `import(...)` 与 `require(...)`；
   - 命中时记录错误码 `forbidden-reverse-dependency` 并使 `repository check` 失败关闭。

## 风险与回滚

- **风险**：拆分模块时可能引入隐蔽循环依赖、相对路径偏差（如 `REPO_ROOT` 计算基准变化）或遗漏 `distribution/manifest.yaml` 摘要同步。
- **控制**：`REPO_ROOT` 统一在 `packages/harness/src/shared/constants.mjs` 从 `import.meta.url` 精确计算并由现有 `npm pack` 与全量测试验证；拆分后立即跑完整测试、规模回归和仓库静态检查。
- **回滚**：所有改动都在同一工作区且不改外部契约，必要时可按模块或整事项回退。
