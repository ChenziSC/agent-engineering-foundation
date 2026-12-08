import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { FoundationError } from './errors.mjs';
import { MAX_GIT_COMMAND_OUTPUT_BYTES } from './constants.mjs';

export function runGitSync(repositoryRoot, args) {
  return execFileSync('git', args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function tryReadGitFileSync(repositoryRoot, revision, filePath) {
  try {
    return execFileSync('git', ['show', `${revision}:${filePath}`], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

export function isGitIgnoredAndTrackedSync(repositoryRoot, relativePath) {
  const ignored = spawnSync('git', ['check-ignore', '--no-index', '-q', '--', relativePath], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  if (ignored.status !== 0) return false;
  const tracked = spawnSync('git', ['ls-files', '--', relativePath], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return tracked.status === 0 && tracked.stdout.trim().length > 0;
}

export async function runGitAsync(root, args, { input, maxOutputBytes = MAX_GIT_COMMAND_OUTPUT_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', root, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    let outputBytes = 0;
    let overflowed = false;
    const collect = (chunks, chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        overflowed = true;
        child.kill();
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on('data', (chunk) => collect(stdout, chunk));
    child.stderr.on('data', (chunk) => collect(stderr, chunk));
    child.on('error', (error) => reject(new FoundationError('git-scan-failed', '无法启动 Git 扫描', { reason: error.message })));
    child.on('close', (code) => {
      if (overflowed) {
        reject(new FoundationError('git-scan-too-large', 'Git 扫描命令输出超过安全上限'));
        return;
      }
      const result = { stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
      if (code !== 0) {
        reject(
          new FoundationError('git-scan-failed', 'Git 扫描命令执行失败', {
            args,
            exitCode: code,
            stderr: result.stderr.toString('utf8').trim().slice(0, 500),
          }),
        );
        return;
      }
      resolve(result);
    });
    child.stdin.end(input);
  });
}
