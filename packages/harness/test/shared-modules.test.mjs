import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FoundationError as PublicFoundationError } from '../src/harness.mjs';
import { FoundationError } from '../src/shared/errors.mjs';
import { REPO_ROOT } from '../src/shared/constants.mjs';
import {
  assertNoSymlinkSegments,
  digestFiles,
  digestTree,
  relativeInside,
} from '../src/shared/filesystem.mjs';
import {
  parseSupportedYaml,
  readStructuredDocument,
  serializeStructuredDocument,
  validateYamlSubset,
} from '../src/shared/structured-document.mjs';
import { checkDependencyDirection } from '../src/repository/dependency-direction.mjs';
import { canonicalJson as canonicalOwnerJson } from '../src/specflow/archive-receipt.mjs';
import { checkComponentRegistry as componentOwnerCheck } from '../src/component/validate-registry.mjs';

test('Harness 聚合入口复用唯一 FoundationError 实现', () => {
  assert.equal(PublicFoundationError, FoundationError);
  const error = new PublicFoundationError('synthetic-error', '合成错误', { source: 'test' });
  assert.ok(error instanceof FoundationError);
  assert.equal(error.code, 'synthetic-error');
});

test('共享模块保持向下依赖，不反向导入 Harness 或领域目录', async () => {
  for (const name of ['errors.mjs', 'filesystem.mjs', 'git.mjs', 'structured-document.mjs', 'constants.mjs', 'project-manifest.mjs']) {
    const source = await readFile(new URL(`../src/shared/${name}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /(?:harness\.mjs|adapters\/|frameworks\/|skills\/)/u, name);
  }
});

test('依赖方向门禁确认本仓无 packages/adapters/frameworks -> skills 反向导入', async () => {
  const result = await checkDependencyDirection(REPO_ROOT);
  assert.ok(result.scannedFiles > 0);
  assert.deepEqual(result.errors, []);
});

test('依赖方向门禁对静态、多行、动态和 CommonJS 反向导入 skills/ 失败关闭，忽略注释与字面量', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-foundation-dep-dir-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'packages', 'demo', 'src'), { recursive: true });
  await mkdir(path.join(root, 'adapters', 'demo'), { recursive: true });
  await mkdir(path.join(root, 'frameworks', 'demo', 'scripts'), { recursive: true });
  await mkdir(path.join(root, 'skills', 'demo', 'scripts'), { recursive: true });

  const staticBad = `${'import'} { run } from '${'../../../skills/demo/scripts/a.mjs'}';\n`;
  const multilineBad = `${'import'} {\n  alpha,\n  beta,\n} from '${'../../../skills/demo/scripts/m.mjs'}';\n`;
  const reexportBad = `${'export'} * from '${'../../../skills/demo/scripts/r.mjs'}';\n`;
  const sideEffectBad = `${'import'} '${'../../../skills/demo/scripts/s.mjs'}';\n`;
  const dynamicBad = `export async function load() { return ${'import'}('${'../../skills/demo/scripts/b.mjs'}'); }\n`;
  const cjsBad = `const x = ${'require'}('${'../../../skills/demo/scripts/c.mjs'}');\n`;
  const safeOnly = [
    `// import { ok } from '../../../skills/demo/scripts/ignored.mjs';`,
    `const value = 1; // import('../../../skills/demo/scripts/inline-ignored.mjs')`,
    `/* require('skills/demo/scripts/block-ignored.mjs') */`,
    `const literal = "require('skills/demo/scripts/string-ignored.mjs')";`,
    `export const ok = value + literal.length;`,
  ].join('\n');

  await writeFile(path.join(root, 'packages', 'demo', 'src', 'bad-static.mjs'), staticBad);
  await writeFile(path.join(root, 'packages', 'demo', 'src', 'bad-multiline.mjs'), multilineBad);
  await writeFile(path.join(root, 'packages', 'demo', 'src', 'bad-reexport.mjs'), reexportBad);
  await writeFile(path.join(root, 'packages', 'demo', 'src', 'bad-side-effect.mjs'), sideEffectBad);
  await writeFile(path.join(root, 'adapters', 'demo', 'bad-dynamic.mjs'), dynamicBad);
  await writeFile(path.join(root, 'frameworks', 'demo', 'scripts', 'bad-cjs.cjs'), cjsBad);
  await writeFile(path.join(root, 'packages', 'demo', 'src', 'safe-only.mjs'), safeOnly);

  const result = await checkDependencyDirection(root);
  assert.equal(result.scannedFiles, 7);
  assert.equal(result.errors.length, 6);
  assert.deepEqual(
    result.errors.map((item) => ({ code: item.code, path: item.path })),
    [
      { code: 'forbidden-reverse-dependency', path: 'packages/demo/src/bad-multiline.mjs' },
      { code: 'forbidden-reverse-dependency', path: 'packages/demo/src/bad-reexport.mjs' },
      { code: 'forbidden-reverse-dependency', path: 'packages/demo/src/bad-side-effect.mjs' },
      { code: 'forbidden-reverse-dependency', path: 'packages/demo/src/bad-static.mjs' },
      { code: 'forbidden-reverse-dependency', path: 'adapters/demo/bad-dynamic.mjs' },
      { code: 'forbidden-reverse-dependency', path: 'frameworks/demo/scripts/bad-cjs.cjs' },
    ],
  );
});

test('Skill 脚本均与权威实现字节一致且可单文件拷贝到仓外独立运行', async (t) => {
  const pairs = [
    ['../../../skills/specflow/scripts/archive-receipt.mjs', '../src/specflow/archive-receipt.mjs', 'archive-receipt.mjs'],
    ['../../../skills/specflow/scripts/alignment-check.mjs', '../src/specflow/alignment.mjs', 'alignment-check.mjs'],
    [
      '../../../skills/project-component-governance/scripts/validate-registry.mjs',
      '../src/component/validate-registry.mjs',
      'validate-registry.mjs',
    ],
  ];
  const isolatedConsumer = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-foundation-consumer-script-')));
  t.after(() => rm(isolatedConsumer, { recursive: true, force: true }));

  for (const [skillRel, canonicalRel, fileName] of pairs) {
    const skillUrl = new URL(skillRel, import.meta.url);
    const canonicalUrl = new URL(canonicalRel, import.meta.url);
    const [skillContent, canonicalContent] = await Promise.all([
      readFile(skillUrl, 'utf8'),
      readFile(canonicalUrl, 'utf8'),
    ]);
    assert.equal(skillContent, canonicalContent, `${fileName} 必须与权威实现字节一致`);
    const copied = path.join(isolatedConsumer, fileName);
    await copyFile(skillUrl, copied);
    const cliHelp = spawnSync(process.execPath, [copied, '--help'], { encoding: 'utf8' });
    assert.ok(cliHelp.status === 0 || cliHelp.status === 2, `${fileName} 独立运行失败: ${cliHelp.stderr}`);
  }

  const specflowCopy = await import(new URL('../../../skills/specflow/scripts/archive-receipt.mjs', import.meta.url).href);
  const componentCopy = await import(
    new URL('../../../skills/project-component-governance/scripts/validate-registry.mjs', import.meta.url).href
  );
  assert.equal(specflowCopy.canonicalJson({ b: 1, a: 2 }), canonicalOwnerJson({ b: 1, a: 2 }));
  assert.equal(typeof componentCopy.checkComponentRegistry, 'function');
  assert.equal(typeof componentOwnerCheck, 'function');
});

test('共享文件模块保持路径边界、Symlink 阻断和稳定摘要', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-foundation-shared-fs-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'nested'));
  await writeFile(path.join(root, 'a.txt'), 'a\n');
  await writeFile(path.join(root, 'nested', 'b.txt'), 'b\n');

  assert.equal(relativeInside(root, path.join(root, 'nested', 'b.txt')), path.join('nested', 'b.txt'));
  assert.throws(() => relativeInside(root, path.dirname(root)), { code: 'unsafe-path' });
  assert.equal(
    await digestTree(root),
    await digestFiles(root, ['a.txt', path.join('nested', 'b.txt')]),
  );

  await symlink(path.join(root, 'a.txt'), path.join(root, 'nested', 'link.txt'));
  await assert.rejects(assertNoSymlinkSegments(root, path.join(root, 'nested', 'link.txt')), { code: 'unsafe-symlink' });
  await assert.rejects(digestTree(root), { code: 'unsafe-symlink' });
});

test('共享结构化文档模块保持 JSON/YAML 子集解析、序列化和错误码', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-foundation-shared-doc-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const value = {
    version: 1,
    enabled: true,
    entries: [{ id: 'alpha', paths: ['src/alpha'], optional: null }],
  };
  const yamlPath = path.join(root, 'contract.yaml');
  const jsonPath = path.join(root, 'contract.json');
  const yaml = serializeStructuredDocument(yamlPath, value);
  await writeFile(yamlPath, yaml);
  await writeFile(jsonPath, serializeStructuredDocument(jsonPath, value));

  assert.deepEqual(parseSupportedYaml(yaml), value);
  assert.deepEqual(await readStructuredDocument(yamlPath, '合成 YAML'), value);
  assert.deepEqual(await readStructuredDocument(jsonPath, '合成 JSON'), value);
  assert.deepEqual(validateYamlSubset(yaml), []);
  assert.throws(() => parseSupportedYaml('root:\n   child: true\n'), { code: 'invalid-yaml' });
});
