# Plan：轻量 Specflow 对齐模式、Knowledge 轻路由与 Doctor 护栏增强

## 技术路径

1. **Specflow 轻量对齐引擎（`packages/harness/src/specflow/alignment.mjs`）**
   - 复用本地 Git 只读命令（`status --porcelain`、`merge-base`、`diff --name-only`、`ls-tree`、`diff-tree`、`show`）与 `shared/structured-document.mjs` / `specflow/archive-receipt.mjs`（`canonicalJson`）；
   - 导出 `isDeterministicNonBehaviorPath`、`isSafePackageScriptsOnlyChange`、`checkSpecflowAlignment`，并经 `packages/harness/src/harness.mjs` 公开导出、经 `packages/harness/bin/agent-foundation.mjs` 暴露 `specflow alignment check` 命令；
   - 在 `packages/harness/src/change-gate/index.mjs` 中收紧 `docs-only`（排除 `AGENTS.md`、`SKILL.md`）并新增 `scripts-only` 豁免类型。

2. **Knowledge 去中心化 `globs` 轻路由（`packages/harness/src/knowledge/governance.mjs` + `packages/harness/src/context/resolver.mjs`）**
   - 新增零依赖 POSIX glob 匹配器与 `knowledge/**/*.md` frontmatter 扫描器（支持 `owner` 与 `globs` 数组，跳过 `README.md` 与 Symlink）；
   - 无中心化 Registry/Code Entry Map 且存在有效 frontmatter Knowledge 文件时，`knowledge check` 以 `mode: 'frontmatter-globs'` 通过校验，`context resolve` 按 `--paths` 匹配 `globs` 输出 `knowledge` 与 `loadPlan`；
   - 存在中心化 Registry 时完全沿用既有校验逻辑，并追加命中 frontmatter `globs` 的补充知识路径（按路径去重）。

3. **Doctor 健康度增强（`packages/harness/src/shared/project-manifest.mjs` + `packages/harness/src/knowledge/governance.mjs` + `packages/harness/src/doctor/index.mjs`）**
   - `inspectRuleNavigation` 在规则文件字节数 ≥ `Math.floor(limit * 0.85)` 且 ≤ `limit` 时发出 `rule-file-approaching-budget` warning；
   - `readProjectManifest` 在 `context` 中新增可选 `deprecatedReferences` 字符串数组（上限 50 项）；`doctorProject` 对规则文件与 `knowledge/**/*.md` 扫描并报 `stale-governance-reference` warning；
   - `doctorProject` 对非生产者模式的消费项目检查 `.gitignore` 忽略且仍被 `git ls-files` 跟踪的受管 Skill 副本，报 `tracked-managed-skill-copy` warning。

4. **模板、Skill 与文档同步**
   - 新增 `skills/specflow/references/lightweight-alignment.md` 与 `skills/specflow/assets/spec-light.md`，更新 `skills/specflow/SKILL.md` 与 `specs/README.md`；
   - 更新 `knowledge/README.md`、`starter/minimal/knowledge/README.md`、`templates/ai-friendly-repository/`、`skills/project-context-bootstrap/SKILL.md` 固化“代码自描述内容禁入”与轻路由说明；
   - 升级 `starter/minimal/AGENTS.md` 与 `templates/ai-friendly-repository/root-instructions/AGENTS.template.md` 实操防呆条款；
   - 更新 `distribution/manifest.yaml` 内容摘要并保持全部 Skill 保留 `foundation-managed-auto-update:v1` 声明。
