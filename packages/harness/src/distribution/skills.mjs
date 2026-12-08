import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, readlink, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defaultAdapterRegistry } from '../../../../adapters/registry.mjs';
import { FoundationError } from '../shared/errors.mjs';
import {
  assertNoSymlinkSegments,
  collectFiles,
  digestFiles,
  digestTree,
  relativeInside,
  statOrNull,
} from '../shared/filesystem.mjs';
import { readJson } from '../shared/structured-document.mjs';
import {
  REPO_ROOT,
  STATE_RELATIVE_PATH,
  assertSimpleName,
  parseFrontmatter,
  validateMarkdownLinks,
} from '../shared/constants.mjs';
import { readProjectManifest } from '../shared/project-manifest.mjs';

export async function checkSkill(name, { repoRoot = REPO_ROOT } = {}) {
  assertSimpleName(name, 'Skill 名称');
  const skillRoot = path.join(repoRoot, 'skills', name);
  const skillStat = await statOrNull(skillRoot);
  if (!skillStat?.isDirectory() || skillStat.isSymbolicLink()) {
    throw new FoundationError('skill-not-found', '找不到可分发的 Skill 源目录', { name });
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

export async function describeSkillSource(name, { repoRoot = REPO_ROOT, files } = {}) {
  const checked = await checkSkill(name, { repoRoot });
  const skillRoot = path.join(repoRoot, 'skills', name);
  if (files === undefined) return { ...checked, files: await collectFiles(skillRoot) };
  if (!Array.isArray(files) || files.length === 0 || files.some((relative) => typeof relative !== 'string')) {
    throw new FoundationError('invalid-skill-file-set', 'Skill 运行时文件集合必须是非空相对路径数组', { name });
  }
  const normalizedFiles = [...new Set(files.map((relative) => relative.split('/').join(path.sep)))]
    .sort((left, right) => left.localeCompare(right));
  if (normalizedFiles.length !== files.length) {
    throw new FoundationError('invalid-skill-file-set', 'Skill 运行时文件集合不能包含重复路径', { name });
  }
  for (const relative of normalizedFiles) {
    const absolute = path.resolve(skillRoot, relative);
    relativeInside(skillRoot, absolute);
    await assertNoSymlinkSegments(skillRoot, absolute);
    const stat = await statOrNull(absolute);
    if (!stat?.isFile() || stat.isSymbolicLink()) {
      throw new FoundationError('invalid-skill-file-set', 'Skill 运行时文件必须是源目录内的普通文件', {
        name,
        path: relative.split(path.sep).join('/'),
      });
    }
  }
  const missingLinks = await validateMarkdownLinks(skillRoot, normalizedFiles);
  if (missingLinks.length) {
    throw new FoundationError('invalid-skill-links', 'Skill 运行时文件集合包含未分发的本地链接', {
      name,
      links: missingLinks,
    });
  }
  return {
    ...checked,
    digest: await digestFiles(skillRoot, normalizedFiles),
    files: normalizedFiles,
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

export async function readInstallState(projectRoot) {
  const statePath = path.join(projectRoot, STATE_RELATIVE_PATH);
  const stateStat = await statOrNull(statePath);
  if (!stateStat) return { schemaVersion: 1, records: {} };
  if (!stateStat.isFile() || stateStat.isSymbolicLink()) {
    throw new FoundationError('invalid-install-state', 'Skill 安装状态必须是普通文件', { path: statePath });
  }
  const state = await readJson(statePath, 'Skill 安装状态');
  if (
    state.schemaVersion !== 1 ||
    (state.foundationVersion !== undefined && typeof state.foundationVersion !== 'string') ||
    (state.distributionProfile !== undefined && typeof state.distributionProfile !== 'string') ||
    (state.updateGuardDigest !== undefined && !/^sha256:[a-f0-9]{64}$/u.test(state.updateGuardDigest)) ||
    !state.records ||
    typeof state.records !== 'object' ||
    Array.isArray(state.records)
  ) {
    throw new FoundationError('invalid-install-state', 'Skill 安装状态结构不受支持', { path: statePath });
  }
  return state;
}

export async function writeInstallState(projectRoot, state) {
  const statePath = path.join(projectRoot, STATE_RELATIVE_PATH);
  const directory = path.dirname(statePath);
  await assertNoSymlinkSegments(projectRoot, directory);
  await mkdir(directory, { recursive: true });
  const temporary = `${statePath}.tmp-${randomUUID()}`;
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx' });
    await rename(temporary, statePath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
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
      '生产者 Source 模式只能用于当前 Foundation 源码根，采用项目必须使用不可变副本',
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

export function validSourceRuntimeRecord(record, { hostId, projectRoot, skillsRoot, entry }) {
  if (!record || record.mode !== 'source' || record.host !== hostId || record.scope !== 'project') return false;
  const expectedPath = path.join(skillsRoot, entry.name);
  return (
    path.resolve(projectRoot, record.path) === expectedPath &&
    record.source === entry.source &&
    record.digest === undefined
  );
}

export async function inspectReplaceableRuntimeDirectory(projectRoot, runtime, manifest, state, hostId) {
  const entries = await readdir(runtime.skillsRoot, { withFileTypes: true });
  const actualNames = entries.map((entry) => entry.name).sort();
  const expectedNames = manifest.skills.map((entry) => entry.name).sort();
  if (
    actualNames.length !== expectedNames.length ||
    actualNames.some((name, index) => name !== expectedNames[index]) ||
    entries.some((entry) => !entry.isDirectory() || entry.isSymbolicLink())
  ) {
    return false;
  }
  for (const entry of manifest.skills) {
    const record = state.records[entry.name];
    const destination = path.join(runtime.skillsRoot, entry.name);
    if (
      !record ||
      record.host !== hostId ||
      record.scope !== 'project' ||
      path.resolve(projectRoot, record.path) !== destination ||
      record.digest !== entry.version.value ||
      (await digestTree(destination)) !== entry.version.value
    ) {
      return false;
    }
  }
  return true;
}

export async function planSkill({
  target,
  name,
  host,
  operation = 'install',
  repoRoot = REPO_ROOT,
  adapterRegistry = defaultAdapterRegistry,
  sourceFiles,
}) {
  assertSimpleName(name, 'Skill 名称');
  if (!['install', 'update'].includes(operation)) {
    throw new FoundationError('invalid-operation', 'Skill 计划只支持 install 或 update', { operation });
  }
  const projectRoot = path.resolve(target);
  const projectStat = await statOrNull(projectRoot);
  if (!projectStat?.isDirectory() || projectStat.isSymbolicLink()) {
    throw new FoundationError('unsafe-target', 'Skill 目标必须是已经初始化的普通项目目录', { target: projectRoot });
  }
  const manifest = await readProjectManifest(projectRoot);
  const hostIntegration = manifest.integrations.find((integration) => integration.capability === 'host');
  if (host && host !== hostIntegration.adapterId) {
    throw new FoundationError('host-configuration-mismatch', '命令指定的 Host 与项目 Manifest 不一致', {
      requested: host,
      configured: hostIntegration.adapterId,
    });
  }
  const hostId = host || hostIntegration.adapterId;
  const hostAdapter = resolveHost(adapterRegistry, hostId);
  const source = await describeSkillSource(name, { repoRoot, files: sourceFiles });
  const skillsDirectory = resolveHostSkillsDirectory(hostAdapter, projectRoot, hostIntegration);
  const destination = path.join(skillsDirectory, name);
  await assertNoSymlinkSegments(projectRoot, destination);
  const destinationStat = await statOrNull(destination);
  const state = await readInstallState(projectRoot);
  const record = state.records[name] || null;
  const conflicts = [];
  let targetDigest = null;
  if (destinationStat) {
    if (!destinationStat.isDirectory() || destinationStat.isSymbolicLink()) {
      conflicts.push({ type: 'unsafe-target-entry', path: path.relative(projectRoot, destination) });
    } else {
      targetDigest = await digestTree(destination);
    }
  }

  let action = 'blocked';
  if (operation === 'install') {
    if (!destinationStat) action = 'add';
    else if (!record) conflicts.push({ type: 'unmanaged-existing-skill', path: path.relative(projectRoot, destination) });
    else if (targetDigest !== record.digest) conflicts.push({ type: 'user-modified-skill', name });
    else if (targetDigest === source.digest) action = 'noop';
    else conflicts.push({ type: 'update-required', name });
  } else if (!record) {
    conflicts.push({ type: 'not-managed', name });
  } else if (!destinationStat) {
    conflicts.push({ type: 'managed-target-missing', name });
  } else if (targetDigest !== record.digest) {
    conflicts.push({ type: 'user-modified-skill', name });
  } else if (targetDigest === source.digest) {
    action = 'noop';
  } else {
    action = 'update';
  }

  if (conflicts.length) action = 'blocked';
  return {
    ok: conflicts.length === 0,
    command: 'skill-plan',
    status: action === 'blocked' ? 'blocked' : 'planned',
    operation,
    action,
    host: hostId,
    scope: 'project',
    name,
    source: source.source,
    sourceDigest: source.digest,
    sourceFileCount: source.files.length,
    target: path.relative(projectRoot, destination).split(path.sep).join('/'),
    targetDigest,
    managed: Boolean(record),
    conflicts,
  };
}

async function applySkill({
  target,
  name,
  host,
  operation,
  repoRoot,
  adapterRegistry = defaultAdapterRegistry,
  sourceFiles,
}) {
  const projectRoot = path.resolve(target);
  const plan = await planSkill({ target: projectRoot, name, host, operation, repoRoot, adapterRegistry, sourceFiles });
  if (!plan.ok) {
    throw new FoundationError('skill-conflict', 'Skill 计划存在冲突，目标保持不变', { plan });
  }
  if (plan.action === 'noop') {
    return { ok: true, command: `skill-${operation}`, status: 'unchanged', plan };
  }

  const sourceRoot = path.join(repoRoot, 'skills', name);
  const destination = path.resolve(projectRoot, plan.target);
  relativeInside(projectRoot, destination);
  const skillsDirectory = path.dirname(destination);
  await assertNoSymlinkSegments(projectRoot, skillsDirectory);
  await mkdir(skillsDirectory, { recursive: true });
  const temporary = path.join(skillsDirectory, `.${name}.tmp-${randomUUID()}`);
  const backup = path.join(skillsDirectory, `.${name}.backup-${randomUUID()}`);
  const state = await readInstallState(projectRoot);
  const beforeState = JSON.parse(JSON.stringify(state));
  const now = new Date().toISOString();

  try {
    if (sourceFiles === undefined) {
      await cp(sourceRoot, temporary, { recursive: true, errorOnExist: true, force: false });
    } else {
      await mkdir(temporary);
      for (const relative of sourceFiles) {
        const source = path.resolve(sourceRoot, relative);
        relativeInside(sourceRoot, source);
        const destinationFile = path.resolve(temporary, relative);
        relativeInside(temporary, destinationFile);
        await mkdir(path.dirname(destinationFile), { recursive: true });
        await cp(source, destinationFile, { errorOnExist: true, force: false });
      }
    }
    const copiedDigest = await digestTree(temporary);
    if (copiedDigest !== plan.sourceDigest) {
      throw new FoundationError('source-changed', 'Skill 源在计划后发生变化，拒绝 Apply', {
        planned: plan.sourceDigest,
        actual: copiedDigest,
      });
    }

    if (plan.action === 'update') {
      await rename(destination, backup);
      try {
        await rename(temporary, destination);
      } catch (error) {
        await rename(backup, destination);
        throw error;
      }
    } else {
      await rename(temporary, destination);
    }
    state.records[name] = {
      host: plan.host,
      scope: 'project',
      path: plan.target,
      digest: copiedDigest,
      installedAt: state.records[name]?.installedAt || now,
      updatedAt: now,
    };
    try {
      await writeInstallState(projectRoot, state);
    } catch (error) {
      await rm(destination, { recursive: true, force: true });
      if (plan.action === 'update') await rename(backup, destination);
      await writeInstallState(projectRoot, beforeState).catch(() => {});
      throw error;
    }
    if (plan.action === 'update') await rm(backup, { recursive: true, force: true }).catch(() => {});
    return {
      ok: true,
      command: `skill-${operation}`,
      status: plan.action === 'add' ? 'installed' : 'updated',
      plan,
    };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export function installSkill(options) {
  return applySkill({ ...options, operation: 'install', repoRoot: options.repoRoot || REPO_ROOT });
}

export function updateSkill(options) {
  return applySkill({ ...options, operation: 'update', repoRoot: options.repoRoot || REPO_ROOT });
}
