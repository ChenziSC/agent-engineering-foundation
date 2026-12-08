import { randomUUID } from 'node:crypto';
import { cp, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { FoundationError } from '../shared/errors.mjs';
import { assertNoSymlinkSegments, statOrNull } from '../shared/filesystem.mjs';
import {
  REPO_ROOT,
  UPDATE_GUARD_RELATIVE_PATH,
  UPDATE_GUARD_SOURCE_RELATIVE_PATH,
  digestFile,
} from '../shared/constants.mjs';
import { readInstallState, writeInstallState } from './skills.mjs';

export async function planManagedUpdateGuard({ projectRoot, installState, producer }) {
  const sourcePath = path.join(REPO_ROOT, UPDATE_GUARD_SOURCE_RELATIVE_PATH);
  const sourceStat = await statOrNull(sourcePath);
  if (!sourceStat?.isFile() || sourceStat.isSymbolicLink()) {
    throw new FoundationError('invalid-update-guard-source', '共享 Skill Update Guard 源文件缺失或不安全');
  }
  const sourceDigest = await digestFile(sourcePath);
  const destination = path.join(projectRoot, UPDATE_GUARD_RELATIVE_PATH);
  await assertNoSymlinkSegments(projectRoot, path.dirname(destination));
  const destinationStat = await statOrNull(destination);
  if (producer) {
    if (!destinationStat && !installState.updateGuardDigest) {
      return {
        action: 'producer-skip',
        path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
        sourceDigest,
        targetDigest: null,
        conflicts: [],
      };
    }
    const targetDigest = destinationStat?.isFile() && !destinationStat.isSymbolicLink()
      ? await digestFile(destination)
      : null;
    if (targetDigest && targetDigest === installState.updateGuardDigest) {
      return {
        action: 'remove-managed',
        path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
        sourceDigest,
        targetDigest,
        conflicts: [],
      };
    }
    return {
      action: 'blocked',
      path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
      sourceDigest,
      targetDigest,
      conflicts: [{ type: 'producer-update-guard-conflict', path: UPDATE_GUARD_RELATIVE_PATH }],
    };
  }
  if (!destinationStat) {
    return {
      action: 'add',
      path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
      sourceDigest,
      targetDigest: null,
      conflicts: [],
    };
  }
  if (!destinationStat.isFile() || destinationStat.isSymbolicLink()) {
    return {
      action: 'blocked',
      path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
      sourceDigest,
      targetDigest: null,
      conflicts: [{ type: 'unsafe-update-guard-target', path: UPDATE_GUARD_RELATIVE_PATH }],
    };
  }
  const targetDigest = await digestFile(destination);
  if (targetDigest === sourceDigest) {
    return {
      action: 'noop',
      path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
      sourceDigest,
      targetDigest,
      conflicts: [],
    };
  }
  if (installState.updateGuardDigest && targetDigest === installState.updateGuardDigest) {
    return {
      action: 'update',
      path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
      sourceDigest,
      targetDigest,
      conflicts: [],
    };
  }
  return {
    action: 'blocked',
    path: UPDATE_GUARD_RELATIVE_PATH.split(path.sep).join('/'),
    sourceDigest,
    targetDigest,
    conflicts: [{ type: 'user-modified-update-guard', path: UPDATE_GUARD_RELATIVE_PATH }],
  };
}

export async function applyManagedUpdateGuard(projectRoot, guardPlan) {
  if (guardPlan.action === 'noop') {
    const state = await readInstallState(projectRoot);
    if (state.updateGuardDigest !== guardPlan.sourceDigest) {
      state.updateGuardDigest = guardPlan.sourceDigest;
      await writeInstallState(projectRoot, state);
      return 'recorded';
    }
    return 'unchanged';
  }
  if (!['add', 'update'].includes(guardPlan.action)) {
    throw new FoundationError('invalid-update-guard-plan', '消费者 Update Guard 计划不可写入', { action: guardPlan.action });
  }
  const source = path.join(REPO_ROOT, UPDATE_GUARD_SOURCE_RELATIVE_PATH);
  if ((await digestFile(source)) !== guardPlan.sourceDigest) {
    throw new FoundationError('update-guard-source-changed', 'Update Guard 源在计划后发生变化');
  }
  const destination = path.join(projectRoot, UPDATE_GUARD_RELATIVE_PATH);
  const directory = path.dirname(destination);
  await assertNoSymlinkSegments(projectRoot, directory);
  await mkdir(directory, { recursive: true });
  const temporary = `${destination}.tmp-${randomUUID()}`;
  const backup = `${destination}.backup-${randomUUID()}`;
  const beforeState = await readInstallState(projectRoot);
  const state = structuredClone(beforeState);
  let movedExisting = false;
  let completed = false;
  try {
    await cp(source, temporary, { errorOnExist: true, force: false });
    if ((await digestFile(temporary)) !== guardPlan.sourceDigest) {
      throw new FoundationError('update-guard-copy-mismatch', 'Update Guard 复制摘要不一致');
    }
    if (guardPlan.action === 'update') {
      await rename(destination, backup);
      movedExisting = true;
    }
    await rename(temporary, destination);
    state.updateGuardDigest = guardPlan.sourceDigest;
    await writeInstallState(projectRoot, state);
    completed = true;
    if (movedExisting) await rm(backup, { force: true });
    return guardPlan.action === 'add' ? 'installed' : 'updated';
  } catch (error) {
    if (movedExisting) {
      await rm(destination, { force: true }).catch(() => {});
      await rename(backup, destination).catch(() => {});
    } else {
      await rm(destination, { force: true }).catch(() => {});
    }
    await writeInstallState(projectRoot, beforeState).catch(() => {});
    throw error;
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
    if (completed) await rm(backup, { force: true }).catch(() => {});
  }
}
