import { createHash } from 'node:crypto';
import path from 'node:path';
import { FoundationError } from '../shared/errors.mjs';
import { assertNoSymlinkSegments, collectFiles, relativeInside, statOrNull } from '../shared/filesystem.mjs';
import { readJson, readStructuredDocument } from '../shared/structured-document.mjs';
import {
  REPO_ROOT,
  assertExactObjectKeys,
  assertSimpleName,
  stringArray,
} from '../shared/constants.mjs';
import { canonicalJson } from '../specflow/archive-receipt.mjs';
import { describeSkillSource } from './skills.mjs';

export async function readSkillRecommendations(
  repoRoot,
  distribution,
  recommendationsPath = 'distribution/recommendations.json',
) {
  const root = path.resolve(repoRoot);
  const absolute = path.resolve(root, recommendationsPath);
  relativeInside(root, absolute);
  await assertNoSymlinkSegments(root, absolute);
  const stat = await statOrNull(absolute);
  const publishedNames = distribution.manifest.skills.map(({ name }) => name).sort();
  if (!stat) {
    return {
      path: null,
      defaultProfile: 'full',
      profiles: [{ name: 'full', description: 'Distribution Manifest 中的完整公开 Skill 集合。', skills: publishedNames }],
      skills: publishedNames.map((name) => ({
        name,
        tier: 'optional',
        defaultSelected: true,
        requiredWhen: '兼容旧 Distribution，按既有完整集合继续维护。',
        reason: '当前来源没有独立推荐契约，因此保持历史完整集合语义。',
        when: '由采用方按任务边界决定。',
      })),
      implicit: true,
    };
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐契约必须是仓库内的普通文件', {
      path: recommendationsPath,
    });
  }
  const recommendations = await readJson(absolute, 'Skill 推荐契约');
  assertExactObjectKeys(
    recommendations,
    ['version', 'defaultProfile', 'profiles', 'skills'],
    'Skill 推荐契约',
    'invalid-skill-recommendations',
  );
  if (recommendations.version !== 1 || !Array.isArray(recommendations.profiles) || !recommendations.profiles.length) {
    throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐契约必须使用 version 1 且至少声明一个 Profile');
  }
  if (!Array.isArray(recommendations.skills) || recommendations.skills.length !== publishedNames.length) {
    throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐契约必须覆盖全部可发布 Skill');
  }
  const profileNames = new Set();
  const profiles = recommendations.profiles.map((profile) => {
    assertExactObjectKeys(
      profile,
      ['name', 'description', 'skills'],
      'Skill 推荐 Profile',
      'invalid-skill-recommendations',
    );
    assertSimpleName(profile.name, 'Skill 推荐 Profile 名称');
    if (profileNames.has(profile.name)) {
      throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐 Profile 不能重名', { name: profile.name });
    }
    profileNames.add(profile.name);
    if (typeof profile.description !== 'string' || !profile.description.trim()) {
      throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐 Profile 必须提供非空说明', { name: profile.name });
    }
    if (!stringArray(profile.skills) || !profile.skills.length || new Set(profile.skills).size !== profile.skills.length) {
      throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐 Profile 必须声明非空且不重复的 Skill 集合', {
        name: profile.name,
      });
    }
    for (const name of profile.skills) {
      if (!publishedNames.includes(name)) {
        throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐 Profile 引用了未发布 Skill', {
          profile: profile.name,
          name,
        });
      }
    }
    return { ...profile, skills: [...profile.skills].sort() };
  });
  if (!profileNames.has(recommendations.defaultProfile)) {
    throw new FoundationError('invalid-skill-recommendations', '默认 Skill 推荐 Profile 不存在', {
      name: recommendations.defaultProfile,
    });
  }
  if (recommendations.defaultProfile !== 'core') {
    throw new FoundationError('invalid-skill-recommendations', 'version 1 推荐契约必须以 core 作为默认 Profile');
  }
  const full = profiles.find(({ name }) => name === 'full');
  if (!full || full.skills.length !== publishedNames.length || full.skills.some((name, index) => name !== publishedNames[index])) {
    throw new FoundationError('invalid-skill-recommendations', 'full Profile 必须精确覆盖 Distribution Manifest 全集');
  }
  const recommendationNames = new Set();
  const skillRecommendations = recommendations.skills.map((item) => {
    assertExactObjectKeys(
      item,
      ['name', 'tier', 'defaultSelected', 'requiredWhen', 'reason', 'when'],
      'Skill 推荐条目',
      'invalid-skill-recommendations',
    );
    assertSimpleName(item.name, 'Skill 推荐条目名称');
    if (recommendationNames.has(item.name) || !publishedNames.includes(item.name)) {
      throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐条目未知或重复', { name: item.name });
    }
    if (
      !['core', 'onboarding', 'optional'].includes(item.tier) ||
      typeof item.defaultSelected !== 'boolean' ||
      typeof item.requiredWhen !== 'string' ||
      !item.requiredWhen.trim() ||
      typeof item.reason !== 'string' ||
      !item.reason.trim() ||
      typeof item.when !== 'string' ||
      !item.when.trim()
    ) {
      throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐条目必须声明有效层级和适用条件', {
        name: item.name,
      });
    }
    recommendationNames.add(item.name);
    return item;
  });
  if (publishedNames.some((name) => !recommendationNames.has(name))) {
    throw new FoundationError('invalid-skill-recommendations', 'Skill 推荐条目遗漏可发布 Skill');
  }
  const core = profiles.find(({ name }) => name === 'core');
  const coreRecommendations = skillRecommendations
    .filter(({ tier }) => tier === 'core')
    .map(({ name }) => name)
    .sort();
  if (
    !core ||
    core.skills.length !== coreRecommendations.length ||
    core.skills.some((name, index) => name !== coreRecommendations[index])
  ) {
    throw new FoundationError('invalid-skill-recommendations', 'core Profile 必须精确覆盖 tier=core 的 Skill');
  }
  for (const item of skillRecommendations) {
    if (item.defaultSelected !== core.skills.includes(item.name)) {
      throw new FoundationError('invalid-skill-recommendations', 'defaultSelected 必须与 core Profile 精确一致', {
        name: item.name,
      });
    }
  }
  return {
    path: path.relative(root, absolute).split(path.sep).join('/'),
    defaultProfile: recommendations.defaultProfile,
    profiles,
    skills: skillRecommendations.sort((left, right) => left.name.localeCompare(right.name)),
    implicit: false,
  };
}

export async function readDistributionManifest(repoRoot, manifestPath) {
  const root = path.resolve(repoRoot);
  const absolute = path.resolve(root, manifestPath);
  relativeInside(root, absolute);
  await assertNoSymlinkSegments(root, absolute);
  const stat = await statOrNull(absolute);
  if (!stat?.isFile() || stat.isSymbolicLink()) {
    throw new FoundationError('invalid-distribution-manifest', 'Distribution Manifest 必须是仓库内的普通文件', {
      path: manifestPath,
    });
  }
  const manifest = await readStructuredDocument(absolute, 'Distribution Manifest');
  assertExactObjectKeys(manifest, ['version', 'skills'], 'Distribution Manifest', 'invalid-distribution-manifest');
  if (manifest.version !== 1 || !Array.isArray(manifest.skills) || !manifest.skills.length) {
    throw new FoundationError('invalid-distribution-manifest', 'Distribution Manifest 必须使用 version 1 且至少声明一个 Skill');
  }

  const names = new Set();
  const runtimeSkills = new Map();
  for (const entry of manifest.skills) {
    assertExactObjectKeys(
      entry,
      ['name', 'source', 'version', 'distributable', 'required_files', 'optional_resources'],
      'Distribution Skill 条目',
      'invalid-distribution-manifest',
    );
    assertSimpleName(entry.name, 'Distribution Skill 名称');
    if (names.has(entry.name)) {
      throw new FoundationError('invalid-distribution-manifest', 'Distribution Manifest 不能重复声明 Skill', {
        name: entry.name,
      });
    }
    names.add(entry.name);
    if (entry.source !== `skills/${entry.name}` || entry.distributable !== true) {
      throw new FoundationError(
        'invalid-distribution-manifest',
        '可分发 Skill 必须显式声明仓库内 skills/<name> 来源与 distributable: true',
        { name: entry.name },
      );
    }
    assertExactObjectKeys(entry.version, ['type', 'value'], 'Distribution Skill 版本', 'invalid-distribution-manifest');
    if (entry.version.type !== 'content-hash' || !/^sha256:[a-f0-9]{64}$/u.test(entry.version.value)) {
      throw new FoundationError('invalid-distribution-manifest', 'Skill 版本必须是有效的 SHA-256 内容摘要', {
        name: entry.name,
      });
    }
    if (!stringArray(entry.required_files) || !entry.required_files.includes('SKILL.md')) {
      throw new FoundationError('invalid-distribution-manifest', 'required_files 必须包含 SKILL.md', { name: entry.name });
    }
    const allowedOptionalResources = new Set(['agents', 'references', 'assets', 'scripts', 'evals', 'tests']);
    if (
      !Array.isArray(entry.optional_resources) ||
      entry.optional_resources.some((item) => typeof item !== 'string' || !allowedOptionalResources.has(item)) ||
      new Set(entry.optional_resources).size !== entry.optional_resources.length
    ) {
      throw new FoundationError('invalid-distribution-manifest', 'optional_resources 包含未知或重复目录', {
        name: entry.name,
      });
    }
    if (new Set(entry.required_files).size !== entry.required_files.length) {
      throw new FoundationError('invalid-distribution-manifest', 'required_files 不能重复', { name: entry.name });
    }
    for (const relative of entry.required_files) {
      if (!/^[A-Za-z0-9._/-]+$/u.test(relative) || path.isAbsolute(relative) || relative.split('/').includes('..')) {
        throw new FoundationError('invalid-distribution-manifest', 'required_files 只能引用 Skill 内的安全相对路径', {
          name: entry.name,
          path: relative,
        });
      }
      const requiredPath = path.resolve(root, entry.source, relative);
      relativeInside(path.join(root, entry.source), requiredPath);
      const requiredStat = await statOrNull(requiredPath);
      if (!requiredStat?.isFile() || requiredStat.isSymbolicLink()) {
        throw new FoundationError('invalid-distribution-manifest', 'Distribution Skill 缺少 required_files 声明的文件', {
          name: entry.name,
          path: relative,
        });
      }
    }
    const runtimeFiles = [...entry.required_files];
    for (const resource of entry.optional_resources) {
      const resourceRoot = path.resolve(root, entry.source, resource);
      relativeInside(path.join(root, entry.source), resourceRoot);
      const resourceStat = await statOrNull(resourceRoot);
      if (!resourceStat) continue;
      if (!resourceStat.isDirectory() || resourceStat.isSymbolicLink()) {
        throw new FoundationError('invalid-distribution-manifest', 'optional_resources 必须引用 Skill 内的普通目录', {
          name: entry.name,
          resource,
        });
      }
      for (const relative of await collectFiles(resourceRoot)) {
        runtimeFiles.push(path.join(resource, relative));
      }
    }
    const runtime = await describeSkillSource(entry.name, { repoRoot: root, files: runtimeFiles });
    runtimeSkills.set(entry.name, runtime);
  }
  return {
    path: path.relative(root, absolute).split(path.sep).join('/'),
    digest: `sha256:${createHash('sha256').update(canonicalJson(manifest)).digest('hex')}`,
    manifest,
    runtimeSkills,
  };
}

export function selectDistributionProfile({
  distribution,
  recommendations,
  state,
  requestedProfile,
  requestedIncludes = [],
  sourceRuntime,
}) {
  let name;
  let source;
  if (sourceRuntime) {
    if (requestedProfile && requestedProfile !== 'full') {
      throw new FoundationError(
        'source-runtime-profile-not-supported',
        'Foundation 生产者 Source Link 固定暴露完整 Skill 源目录，只支持 full Profile',
        { requestedProfile },
      );
    }
    name = 'full';
    source = 'source-runtime';
  } else if (requestedProfile) {
    assertSimpleName(requestedProfile, 'Distribution Profile');
    name = requestedProfile;
    source = 'explicit';
  } else if (state.distributionProfile) {
    name = state.distributionProfile;
    source = 'installed-state';
  } else if (state.foundationVersion) {
    name = 'full';
    source = 'legacy-full';
  } else {
    name = recommendations.defaultProfile;
    source = 'default';
  }
  const profile = recommendations.profiles.find((item) => item.name === name);
  if (!profile) {
    throw new FoundationError('unknown-distribution-profile', '未知 Distribution Profile', {
      requested: name,
      available: recommendations.profiles.map((item) => item.name),
    });
  }
  const published = new Set(distribution.manifest.skills.map((entry) => entry.name));
  if (!stringArray(requestedIncludes) || new Set(requestedIncludes).size !== requestedIncludes.length) {
    throw new FoundationError('invalid-distribution-selection', 'include-skill 必须是非重复的 Skill 名称集合');
  }
  for (const includedName of requestedIncludes) {
    assertSimpleName(includedName, 'include-skill');
    if (!published.has(includedName)) {
      throw new FoundationError('invalid-distribution-selection', 'include-skill 引用了未发布 Skill', {
        name: includedName,
      });
    }
    if (profile.skills.includes(includedName)) {
      throw new FoundationError('invalid-distribution-selection', 'include-skill 已包含在所选 Profile 中', {
        profile: name,
        name: includedName,
      });
    }
  }
  const maintainedNames = new Set(profile.skills);
  for (const includedName of requestedIncludes) maintainedNames.add(includedName);
  for (const installedName of Object.keys(state.records)) {
    if (published.has(installedName)) maintainedNames.add(installedName);
  }
  const entries = distribution.manifest.skills.filter((entry) => maintainedNames.has(entry.name));
  return {
    name,
    source,
    description: profile.description,
    minimumSkills: profile.skills,
    includedSkills: [...requestedIncludes].sort(),
    maintainedSkills: entries.map((entry) => entry.name),
    entries,
  };
}

export async function recommendSkills({
  manifestPath = 'distribution/manifest.yaml',
  recommendationsPath = 'distribution/recommendations.json',
  repoRoot = REPO_ROOT,
} = {}) {
  const distribution = await readDistributionManifest(repoRoot, manifestPath);
  const recommendations = await readSkillRecommendations(repoRoot, distribution, recommendationsPath);
  return {
    ok: true,
    command: 'skill-recommend',
    manifest: distribution.path,
    recommendations: recommendations.path,
    defaultProfile: recommendations.defaultProfile,
    firstApplyRequiresExplicitSelection: true,
    selectionOptions: [
      {
        id: 'core',
        profile: 'core',
        includeSkillsAllowed: false,
        description: '安装默认核心集合。',
      },
      {
        id: 'core-plus-optional',
        profile: 'core',
        includeSkillsAllowed: true,
        description: '安装核心集合，并通过一个或多个 include-skill 增加接入期或可选能力。',
      },
      {
        id: 'full',
        profile: 'full',
        includeSkillsAllowed: false,
        description: '安装完整公开能力目录。',
      },
    ],
    profiles: recommendations.profiles,
    skills: recommendations.skills,
  };
}
