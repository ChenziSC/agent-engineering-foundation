import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'node:test';
import { stringifyYamlSubset } from '../../src/specflow/archive-receipt.mjs';

export const CLI = path.resolve('packages/harness/bin/agent-foundation.mjs');
const temporaryRoots = [];

export function runCli(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return {
    ...result,
    json: result.stdout ? JSON.parse(result.stdout) : null,
  };
}

export function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}

export function runPackedCli(cliPath, args, cwd) {
  const result = spawnSync(cliPath, args, { cwd, encoding: 'utf8' });
  return {
    ...result,
    json: result.stdout ? JSON.parse(result.stdout) : null,
  };
}

export async function makeTemporaryRoot() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-foundation-test-')));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  while (temporaryRoots.length) await rm(temporaryRoots.pop(), { recursive: true, force: true });
});

export async function makeFakeSkillRepo(root, content = '# Demo\n') {
  const skillRoot = path.join(root, 'skills', 'demo-skill');
  await mkdir(skillRoot, { recursive: true });
  await writeFile(path.join(root, 'package.json'), '{"name":"synthetic-foundation","version":"9.9.9","private":true}\n');
  await writeFile(
    path.join(skillRoot, 'SKILL.md'),
    `---\nname: demo-skill\ndescription: 在合成测试中执行一个通用演示任务。\n---\n\n${content}`,
  );
  return skillRoot;
}

export async function makeCheckableRepository(root) {
  for (const directory of [
    'docs',
    'knowledge',
    'specs',
    'frameworks',
    'templates',
    'blueprints',
    'starter',
    'packages',
    'adapters',
    'distribution',
    path.join('skills', 'demo-skill', 'evals', 'cases'),
  ]) {
    await mkdir(path.join(root, directory), { recursive: true });
  }
  await writeFile(path.join(root, 'AGENTS.md'), '# Agent rules\n');
  await writeFile(path.join(root, 'README.md'), '# Synthetic repository\n');
  await writeFile(path.join(root, 'package.json'), '{"name":"synthetic-repository","private":true}\n');
  await writeFile(
    path.join(root, 'skills', 'demo-skill', 'SKILL.md'),
    '---\nname: demo-skill\ndescription: 在合成仓库中演示检查能力。\n---\n\n# Demo\n',
  );
  await writeFile(path.join(root, 'skills', 'demo-skill', 'evals', 'rubric.md'), '# Rubric\n');
  await writeFile(path.join(root, 'skills', 'demo-skill', 'evals', 'cases', 'case-01.md'), '# Case\n');
}

export function runGit(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result;
}

export function sourceEvidence(source, content) {
  return [{ path: source, digest: `sha256:${createHash('sha256').update(content).digest('hex')}` }];
}

export async function digestRelativeFiles(root, files) {
  const hash = createHash('sha256');
  for (const relative of [...files].sort((left, right) => left.localeCompare(right))) {
    hash.update(relative.split(path.sep).join('/'));
    hash.update('\0');
    hash.update(await readFile(path.join(root, relative)));
    hash.update('\0');
  }
  return `sha256:${hash.digest('hex')}`;
}

export function syntheticKnowledgeEntry({ id, status, scope, sourceContent, pathName = `${id}.md` }) {
  return {
    id,
    title: `合成知识 ${id}`,
    path: `./${pathName}`,
    status,
    scope,
    topics: ['synthetic-governance'],
    last_reviewed_at: '2026-08-04',
    authoritative_sources: ['AGENTS.md'],
    source_evidence: status === 'review-required' ? [] : sourceEvidence('AGENTS.md', sourceContent),
    refresh_triggers: ['权威来源变化'],
    load_when: ['修改合成范围'],
  };
}

export async function writeSyntheticGateSpec(target, { id, scope, status = 'in-progress', minimal = false }) {
  const specDirectory = path.join(target, 'specs', id);
  await mkdir(specDirectory, { recursive: true });
  const meta = {
    id,
    title: `合成事项 ${id}`,
    status,
    created_at: '2026-08-05',
    updated_at: '2026-08-05',
    scope,
    relations: { parent: null, children: [], supersedes: [], superseded_by: null },
    artifacts: {
      spec: './spec.md',
      plan: minimal ? null : './plan.md',
      tasks: minimal ? null : './tasks.md',
      research: null,
      validation_report: minimal ? null : './validation-report.md',
      archive_receipt: null,
      lifecycle_dir: './lifecycle',
    },
    freshness: { status: 'current', last_reviewed_at: '2026-08-05', refresh_triggers: [] },
    active_context: { summary: '合成门禁事项', next_task_id: null },
    authorization: { terminal_transition_confirmed: false },
  };
  await writeFile(path.join(specDirectory, 'meta.yaml'), stringifyYamlSubset(meta));
  const files = [['spec.md', '# Spec\n']];
  if (!minimal) files.push(
    ['plan.md', '# Plan\n'],
    ['tasks.md', '# Tasks\n'],
    ['validation-report.md', '# Validation\n'],
  );
  for (const [name, content] of files) await writeFile(path.join(specDirectory, name), content);
  return { specDirectory, meta };
}

export function syntheticReceiptCandidate({ specId, snapshot }) {
  const placeholder = `sha256:${'0'.repeat(64)}`;
  return {
    schema_version: 1,
    receipt_id: `${specId}:first-terminal`,
    spec_id: specId,
    created_at: '2026-08-05T00:00:00Z',
    transition: { from: 'in-progress', to: 'archived' },
    authorization: {
      confirmed: true,
      confirmed_at: '2026-08-05T00:00:00Z',
      authority: 'maintainer',
      evidence_ref: 'local:synthetic-authorization',
    },
    snapshot: {
      source_revision: snapshot.sourceRevision,
      base_revision: snapshot.baseRevision,
      change: {
        algorithm: snapshot.change.algorithm,
        scope: snapshot.scope,
        digest: snapshot.change.digest,
        excludes: snapshot.change.excludes,
      },
      artifacts: [
        { role: 'spec', path: './spec.md', digest: placeholder },
        { role: 'plan', path: './plan.md', digest: placeholder },
        { role: 'tasks', path: './tasks.md', digest: placeholder },
        { role: 'validation-report', path: './validation-report.md', digest: placeholder },
      ],
    },
    validation: {
      result: 'pass',
      completed_conditions: ['AC-001'],
      unresolved_blockers: [],
      evidence_refs: ['test:change-gate'],
    },
    knowledge_projection: { impact: 'none', reason: '合成事项不影响长期知识', decisions: [] },
    relations_snapshot: { parent: null, children: [], supersedes: [], superseded_by: null },
    integrity: { algorithm: 'sha256', canonicalization: 'candidate', payload_digest: placeholder },
  };
}

export async function readdirNames(directory) {
  const { readdir } = await import('node:fs/promises');
  return (await readdir(directory)).sort();
}
