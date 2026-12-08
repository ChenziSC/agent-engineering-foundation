import { readFile, readlink, readdir } from 'node:fs/promises';
import path from 'node:path';
import { FoundationError } from '../shared/errors.mjs';
import { assertNoSymlinkSegments, digestTree, relativeInside, statOrNull } from '../shared/filesystem.mjs';
import { REPO_ROOT, assertSimpleName, parseFrontmatter, validateMarkdownLinks } from '../shared/constants.mjs';

export async function checkSkill(name, { repoRoot = REPO_ROOT } = {}) {
  assertSimpleName(name, 'Skill 名称');
  const skillRoot = path.join(repoRoot, 'skills', name);
  const skillStat = await statOrNull(skillRoot);
  if (!skillStat?.isDirectory() || skillStat.isSymbolicLink()) {
    throw new FoundationError('skill-not-found', '找不到 Skill 源目录', { name });
  }
  const skillFile = path.join(skillRoot, 'SKILL.md');
  const skillMarkdown = await readFile(skillFile, 'utf8').catch(() => null);
  if (!skillMarkdown) throw new FoundationError('invalid-skill', 'Skill 缺少 SKILL.md', { name });
  const frontmatter = parseFrontmatter(skillMarkdown, path.join('skills', name, 'SKILL.md'));
  if (frontmatter.name !== name) {
    throw new FoundationError('invalid-skill', 'Skill 目录名与 Frontmatter name 不一致', {
      directory: name,
      frontmatter: frontmatter.name,
    });
  }
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(frontmatter.name)) {
    throw new FoundationError('invalid-skill', 'Skill name 不符合开放命名规则', { name: frontmatter.name });
  }
  if (frontmatter.description.length > 1024 || /[<>]/u.test(frontmatter.description)) {
    throw new FoundationError('invalid-skill', 'Skill description 超长或包含不允许的尖括号', { name });
  }
  const missingLinks = await validateMarkdownLinks(skillRoot);
  if (missingLinks.length) {
    throw new FoundationError('invalid-skill-links', 'Skill 包含失效或越界的本地链接', {
      name,
      links: missingLinks,
    });
  }
  const resources = {};
  for (const resource of ['agents', 'references', 'assets', 'evals', 'scripts', 'tests']) {
    resources[resource] = Boolean((await statOrNull(path.join(skillRoot, resource)))?.isDirectory());
  }
  return {
    ok: true,
    name,
    description: frontmatter.description,
    source: path.posix.join('skills', name),
    digest: await digestTree(skillRoot),
    resources,
  };
}

export async function discoverSkills({ repoRoot = REPO_ROOT } = {}) {
  const skillsRoot = path.join(repoRoot, 'skills');
  const entries = await readdir(skillsRoot, { withFileTypes: true });
  const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const skills = [];
  for (const name of names) skills.push(await checkSkill(name, { repoRoot }));
  return skills;
}

export function resolveHost(adapterRegistry, host) {
  const adapter = adapterRegistry?.get?.('host', host);
  if (!adapter) throw new FoundationError('unsupported-host', '没有注册项目声明的 Host Adapter', { host });
  if (adapter.scope !== 'project' || typeof adapter.resolveProjectSkillsDir !== 'function') {
    throw new FoundationError('invalid-host-adapter', 'Host Adapter 不满足项目级 Skill 目录契约', { host });
  }
  return adapter;
}

export function resolveHostSkillsDirectory(hostAdapter, projectRoot, integration) {
  let resolved;
  try {
    resolved = hostAdapter.resolveProjectSkillsDir(projectRoot, integration);
  } catch {
    throw new FoundationError('invalid-host-adapter-path', 'Host Adapter 无法解析项目级 Skill 目录', {
      host: hostAdapter.id,
    });
  }
  if (typeof resolved !== 'string' || !resolved.trim()) {
    throw new FoundationError('invalid-host-adapter-path', 'Host Adapter 必须返回非空路径', {
      host: hostAdapter.id,
    });
  }
  const absolute = path.resolve(resolved);
  const relative = relativeInside(projectRoot, absolute);
  if (!relative) {
    throw new FoundationError('invalid-host-adapter-path', 'Host Adapter 不能把项目根目录作为 Skill 目录', {
      host: hostAdapter.id,
    });
  }
  return absolute;
}

export function resolveProjectSourceRuntime(hostAdapter, projectRoot, integration, repoRoot) {
  if (typeof hostAdapter.resolveProjectSourceSkillsDir !== 'function') return null;
  let resolved;
  try {
    resolved = hostAdapter.resolveProjectSourceSkillsDir(projectRoot, integration);
  } catch {
    throw new FoundationError('invalid-host-source-path', 'Host Adapter 无法解析项目级 Skill 源目录', {
      host: hostAdapter.id,
    });
  }
  if (resolved === null || resolved === undefined) return null;
  if (!hostAdapter.supportsProjectSourceLink || typeof resolved !== 'string' || !resolved.trim()) {
    throw new FoundationError('invalid-host-source-path', 'Host Adapter 未声明合法的项目级 Source Link 能力', {
      host: hostAdapter.id,
    });
  }
  const root = path.resolve(projectRoot);
  const sourceRepository = path.resolve(repoRoot);
  if (root !== sourceRepository) {
    throw new FoundationError(
      'source-runtime-requires-repository-root',
      '生产者 Source 模式只能用于当前 Foundation 源码根，外部项目应按需拷贝并本地化维护 Skill',
      { target: root },
    );
  }
  const sourceRoot = path.resolve(resolved);
  relativeInside(root, sourceRoot);
  if (sourceRoot !== path.join(sourceRepository, 'skills')) {
    throw new FoundationError('invalid-host-source-path', '生产者 Source 模式只能指向当前仓库 skills 目录', {
      host: hostAdapter.id,
    });
  }
  const skillsRoot = resolveHostSkillsDirectory(hostAdapter, root, integration);
  const linkTarget = path.relative(path.dirname(skillsRoot), sourceRoot);
  if (linkTarget !== path.join('..', 'skills')) {
    throw new FoundationError('invalid-host-source-path', 'Source Link 必须精确使用 .agents/skills -> ../skills', {
      host: hostAdapter.id,
    });
  }
  return { skillsRoot, sourceRoot, linkTarget };
}

export async function inspectProjectSourceLink(projectRoot, runtime) {
  await assertNoSymlinkSegments(projectRoot, path.dirname(runtime.skillsRoot));
  await assertNoSymlinkSegments(projectRoot, runtime.sourceRoot);
  const stat = await statOrNull(runtime.skillsRoot);
  if (!stat) return { status: 'missing', actualTarget: null };
  if (!stat.isSymbolicLink()) return { status: 'not-link', actualTarget: null };
  const actualTarget = await readlink(runtime.skillsRoot);
  const resolvedTarget = path.resolve(path.dirname(runtime.skillsRoot), actualTarget);
  if (actualTarget !== runtime.linkTarget || resolvedTarget !== runtime.sourceRoot) {
    return { status: 'wrong-target', actualTarget };
  }
  return { status: 'valid', actualTarget };
}
