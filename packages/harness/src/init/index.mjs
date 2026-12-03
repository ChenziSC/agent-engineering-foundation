import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { FoundationError } from '../shared/errors.mjs';
import {
  assertNoSymlinkAncestors,
  assertNoSymlinkSegments,
  collectFiles,
  statOrNull,
} from '../shared/filesystem.mjs';
import { STARTER_ROOT, ensureDirectories } from '../shared/constants.mjs';

export async function planProjectInit(target, { starterRoot = STARTER_ROOT } = {}) {
  const projectRoot = path.resolve(target);
  await assertNoSymlinkAncestors(projectRoot);
  const projectStat = await statOrNull(projectRoot);
  const starterFiles = await collectFiles(starterRoot);
  if (!projectStat) {
    return {
      ok: true,
      command: 'init-plan',
      status: 'planned',
      action: 'create',
      target: projectRoot,
      added: starterFiles,
      unchanged: [],
      conflicts: [],
    };
  }
  if (projectStat.isSymbolicLink() || !projectStat.isDirectory()) {
    throw new FoundationError('unsafe-target', '初始化目标必须是普通目录，不能是文件或 Symlink', {
      target: projectRoot,
    });
  }

  const added = [];
  const unchanged = [];
  const conflicts = [];
  for (const relative of starterFiles) {
    const destination = path.join(projectRoot, relative);
    await assertNoSymlinkSegments(projectRoot, path.dirname(destination));
    const destinationStat = await statOrNull(destination);
    if (!destinationStat) {
      added.push(relative);
      continue;
    }
    if (!destinationStat.isFile() || destinationStat.isSymbolicLink()) {
      conflicts.push({ path: relative, reason: 'not-a-regular-file' });
      continue;
    }
    const [sourceContent, destinationContent] = await Promise.all([
      readFile(path.join(starterRoot, relative)),
      readFile(destination),
    ]);
    if (sourceContent.equals(destinationContent)) unchanged.push(relative);
    else conflicts.push({ path: relative, reason: 'different-content' });
  }
  return {
    ok: conflicts.length === 0,
    command: 'init-plan',
    status: conflicts.length ? 'blocked' : 'planned',
    action: conflicts.length ? 'blocked' : added.length ? 'add' : 'none',
    target: projectRoot,
    added,
    unchanged,
    conflicts,
  };
}

export async function initProject(target, { starterRoot = STARTER_ROOT } = {}) {
  const plan = await planProjectInit(target, { starterRoot });
  const projectRoot = plan.target;
  if (!plan.ok) {
    throw new FoundationError('init-conflict', '目标项目存在与 Starter 冲突的文件，未执行任何写入', {
      plan,
    });
  }
  if (plan.action === 'create') {
    const parent = path.dirname(projectRoot);
    await mkdir(parent, { recursive: true });
    const temporary = path.join(parent, `.${path.basename(projectRoot)}.foundation-${randomUUID()}`);
    try {
      await cp(starterRoot, temporary, { recursive: true, errorOnExist: true, force: false });
      await rename(temporary, projectRoot);
      return { ok: true, command: 'init', status: 'initialized', target: projectRoot, added: plan.added, plan };
    } catch (error) {
      await rm(temporary, { recursive: true, force: true });
      throw error;
    }
  }
  if (!plan.added.length) {
    return { ok: true, command: 'init', status: 'unchanged', target: projectRoot, added: [], plan };
  }

  const createdFiles = [];
  const createdDirectories = [];
  try {
    for (const relative of plan.added) {
      const destination = path.join(projectRoot, relative);
      await ensureDirectories(projectRoot, path.dirname(destination), createdDirectories);
      await writeFile(destination, await readFile(path.join(starterRoot, relative)), { flag: 'wx' });
      createdFiles.push(destination);
    }
  } catch (error) {
    for (const file of createdFiles.reverse()) await rm(file, { force: true });
    for (const directory of createdDirectories.reverse()) await rmdir(directory).catch(() => {});
    throw error;
  }
  return { ok: true, command: 'init', status: 'initialized', target: projectRoot, added: plan.added, plan };
}
