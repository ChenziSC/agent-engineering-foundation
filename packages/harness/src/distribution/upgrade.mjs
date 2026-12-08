import { FoundationError } from '../shared/errors.mjs';
import { compareSemver } from '../shared/constants.mjs';
import {
  applyDistribution,
  distributionHasManagedState,
  distributionNeedsApply,
  planDistribution,
  verifyDistribution,
} from './index.mjs';

export async function planUpgrade(options = {}) {
  const distribution = await planDistribution(options);
  const installedFoundationVersion = distribution.installedFoundationVersion;
  const foundationVersion = distribution.foundationVersion;
  const conflicts = [...distribution.conflicts];
  let action = 'blocked';

  if (!distributionHasManagedState(distribution)) {
    conflicts.push({
      type: 'foundation-not-installed',
      message: '目标项目尚未通过 Distribution 安装 Foundation；请使用安装流程而不是 Upgrade',
    });
  } else if (installedFoundationVersion === null) {
    action = 'migrate';
  } else {
    const versionDirection = compareSemver(installedFoundationVersion, foundationVersion);
    if (versionDirection === null) {
      conflicts.push({ type: 'invalid-installed-foundation-version', version: installedFoundationVersion });
    } else if (versionDirection > 0) {
      conflicts.push({
        type: 'foundation-downgrade-not-supported',
        installedFoundationVersion,
        requestedFoundationVersion: foundationVersion,
      });
    } else if (versionDirection < 0) {
      action = 'upgrade';
    } else {
      action = distributionNeedsApply(distribution) ? 'refresh' : 'noop';
    }
  }

  if (conflicts.length) action = 'blocked';
  return {
    ok: conflicts.length === 0,
    command: 'upgrade-plan',
    status: conflicts.length ? 'blocked' : 'planned',
    action,
    target: distribution.target,
    installedFoundationVersion,
    foundationVersion,
    conflicts,
    distribution,
  };
}

export async function applyUpgrade(options = {}) {
  const plan = await planUpgrade(options);
  if (!plan.ok) {
    throw new FoundationError('upgrade-conflict', 'Foundation 升级计划存在冲突，目标保持不变', { plan });
  }
  const distribution = plan.action === 'noop' ? null : await applyDistribution(options);
  const verification = await verifyDistribution(options);
  if (!verification.ok) {
    throw new FoundationError('upgrade-verification-failed', 'Foundation 升级后校验失败', { plan, verification });
  }
  const statuses = {
    migrate: 'migrated',
    noop: 'unchanged',
    refresh: 'refreshed',
    upgrade: 'upgraded',
  };
  return {
    ok: true,
    command: 'upgrade-apply',
    status: statuses[plan.action],
    action: plan.action,
    target: plan.target,
    previousFoundationVersion: plan.installedFoundationVersion,
    foundationVersion: plan.foundationVersion,
    distribution,
    verification,
  };
}
