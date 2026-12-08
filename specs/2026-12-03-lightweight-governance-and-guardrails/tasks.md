# Tasks：轻量 Specflow 对齐模式、Knowledge 轻路由与 Doctor 护栏增强

- [x] **T-01**（AC-001, AC-002）：实现 `packages/harness/src/specflow/alignment.mjs`、接入 `harness.mjs` 与 CLI `specflow alignment check`，并升级 `change-gate/index.mjs` 豁免边界。
- [x] **T-02**（AC-003）：在 `knowledge/governance.mjs` 与 `context/resolver.mjs` 中实现 frontmatter `globs` 轻路由与校验，并保持既有 Registry 模式 100% 兼容。
- [x] **T-03**（AC-004）：在 `project-manifest.mjs`、`knowledge/governance.mjs` 与 `doctor/index.mjs` 中实现规则体量 85% 预警、可选 `deprecatedReferences` 死引用扫描和受管副本误跟踪检测。
- [x] **T-04**（AC-003, AC-004, AC-005）：更新 `skills/specflow/`、`skills/project-context-bootstrap/`、`starter/minimal/`、`templates/ai-friendly-repository/`、`specs/README.md`、`knowledge/`、`packages/harness/README.md` 和 `distribution/manifest.yaml`。
- [x] **T-05**（AC-001 ~ AC-005）：编写完整正反向单测并运行全量回归、规模回归与仓库治理门禁验证。
