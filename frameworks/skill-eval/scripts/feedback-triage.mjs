const ROUTES = new Set(['knowledge', 'skill', 'engineering']);
const BEHAVIOR_DEFECT_CATEGORIES = new Set([
  'missing-clarification',
  'wrong-target',
  'unverified-conclusion',
  'ask-only-no-investigation',
  'skipped-step',
  'scope-drift',
  'routing-error',
  'excessive-messages',
]);
const ENGINEERING_CATEGORIES = new Set([
  'tool-failure',
  'environment-error',
  'platform-bug',
  'permission-infra',
]);
const KNOWLEDGE_CATEGORIES = new Set([
  'missing-knowledge',
  'stale-knowledge',
  'ambiguous-business-rule',
]);

function resolveRoute(record, category) {
  if (record.route !== undefined && record.route !== null) {
    if (!ROUTES.has(record.route)) {
      throw new Error(`反馈记录 ${record.id} 的 route 无效：${record.route}`);
    }
    return record.route;
  }
  if (ENGINEERING_CATEGORIES.has(category)) return 'engineering';
  if (BEHAVIOR_DEFECT_CATEGORIES.has(category)) return 'skill';
  if (KNOWLEDGE_CATEGORIES.has(category)) return 'knowledge';
  throw new Error(`反馈记录 ${record.id} 无法从 category=${category} 确定分流路由，请显式提供 route`);
}

export function triageFeedbackRecords(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Feedback Triage 输入必须是对象');
  }
  if (input.version !== 1) throw new Error('Feedback Triage 仅支持 version: 1');
  const minClusterCount = input.min_cluster_count ?? 2;
  if (!Number.isInteger(minClusterCount) || minClusterCount < 1) {
    throw new Error('min_cluster_count 必须是大于等于 1 的整数');
  }
  if (!Array.isArray(input.records)) throw new Error('records 必须是数组');

  const seenIds = new Set();
  const groups = new Map();
  const summary = { totalRecords: input.records.length, knowledge: 0, skill: 0, engineering: 0, actionableClusters: 0 };

  for (const record of input.records) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error('每条反馈记录必须是对象');
    }
    if (typeof record.id !== 'string' || !record.id.trim() || seenIds.has(record.id)) {
      throw new Error(`反馈记录 ID 无效或重复：${record.id}`);
    }
    seenIds.add(record.id);
    if (typeof record.category !== 'string' || !record.category.trim()) {
      throw new Error(`反馈记录 ${record.id} 缺少 category`);
    }
    if (typeof record.target !== 'string' || !record.target.trim()) {
      throw new Error(`反馈记录 ${record.id} 缺少 target`);
    }
    const category = record.category.trim();
    const target = record.target.trim();
    if (
      record.verified_correction !== undefined &&
      record.verified_correction !== null &&
      (typeof record.verified_correction !== 'string' || !record.verified_correction.trim())
    ) {
      throw new Error(`反馈记录 ${record.id} 的 verified_correction 必须为空或非空字符串`);
    }

    const route = resolveRoute(record, category);
    summary[route] += 1;
    const key = `${route}::${category}::${target}`;
    if (!groups.has(key)) {
      groups.set(key, {
        route,
        category,
        target,
        record_ids: [],
        verified_corrections: [],
      });
    }
    const cluster = groups.get(key);
    cluster.record_ids.push(record.id);
    if (typeof record.verified_correction === 'string' && record.verified_correction.trim()) {
      cluster.verified_corrections.push({
        record_id: record.id,
        summary: record.verified_correction.trim(),
      });
    }
  }

  const clusters = [...groups.values()]
    .sort((left, right) =>
      left.route.localeCompare(right.route) ||
      right.record_ids.length - left.record_ids.length ||
      left.category.localeCompare(right.category) ||
      left.target.localeCompare(right.target),
    )
    .map((cluster) => {
      const count = cluster.record_ids.length;
      const hasVerifiedCorrection = cluster.verified_corrections.length > 0;
      const meetsThreshold = count >= minClusterCount;
      const actionable = meetsThreshold && hasVerifiedCorrection;
      let blockedReason = null;
      if (!meetsThreshold) blockedReason = 'below-min-cluster-count';
      else if (!hasVerifiedCorrection) blockedReason = 'missing-verified-correction';
      if (actionable) summary.actionableClusters += 1;
      return {
        route: cluster.route,
        category: cluster.category,
        target: cluster.target,
        count,
        eligible: meetsThreshold,
        has_verified_correction: hasVerifiedCorrection,
        actionable,
        blocked_reason: blockedReason,
        recommended_action:
          cluster.route === 'knowledge'
            ? 'update-knowledge'
            : cluster.route === 'skill'
              ? 'update-skill-and-add-eval-case'
              : 'route-to-engineering-issue',
        record_ids: cluster.record_ids,
        verified_corrections: cluster.verified_corrections,
      };
    });

  return {
    ok: true,
    command: 'eval-triage',
    status: summary.actionableClusters > 0 ? 'actionable' : 'observe',
    min_cluster_count: minClusterCount,
    summary,
    clusters,
  };
}
