import { digestTree } from './shared/filesystem.mjs';
import { REPO_ROOT, STARTER_ROOT, STATE_RELATIVE_PATH } from './shared/constants.mjs';

export { FoundationError } from './shared/errors.mjs';
export { checkSpecflowGovernance } from './specflow/governance.mjs';
export { checkSpecflowAlignment } from './specflow/alignment.mjs';
export {
  applyKnowledgeProjection,
  checkKnowledgeGovernance,
  planKnowledgeProjection,
  verifyKnowledgeProjection,
} from './knowledge/governance.mjs';
export { resolveProjectContext } from './context/resolver.mjs';
export { checkChangeGate, inspectSourceControlSnapshot } from './change-gate/index.mjs';
export { initProject, planProjectInit } from './init/index.mjs';
export {
  checkSkill,
  discoverSkills,
  installSkill,
  planSkill,
  updateSkill,
} from './distribution/skills.mjs';
export {
  applyDistribution,
  planDistribution,
  recommendSkills,
  verifyDistribution,
} from './distribution/index.mjs';
export { applyUpgrade, planUpgrade } from './distribution/upgrade.mjs';
export { doctorProject } from './doctor/index.mjs';
export { checkRepository } from './repository/check.mjs';

export const internals = Object.freeze({
  REPO_ROOT,
  STARTER_ROOT,
  STATE_RELATIVE_PATH,
  digestTree,
});
