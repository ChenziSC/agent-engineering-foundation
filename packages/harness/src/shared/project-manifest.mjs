import path from 'node:path';
import { FoundationError } from './errors.mjs';
import { statOrNull } from './filesystem.mjs';
import { readJson } from './structured-document.mjs';
import { DEFAULT_CONTEXT_POLICY, assertSimpleName } from './constants.mjs';

export async function readProjectManifest(projectRoot) {
  const manifestPath = path.join(projectRoot, 'agent-foundation.json');
  const manifest = await readJson(manifestPath, 'Starter Manifest');
  const allowedTopLevelKeys = new Set(['schemaVersion', 'preset', 'metadata', 'directories', 'context', 'integrations', 'safety']);
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    manifest.schemaVersion !== 2 ||
    manifest.preset !== 'minimal' ||
    Object.keys(manifest).some((key) => !allowedTopLevelKeys.has(key)) ||
    !Array.isArray(manifest.integrations)
  ) {
    throw new FoundationError('invalid-manifest-contract', 'Starter Manifest 结构或版本不受支持', {
      path: manifestPath,
    });
  }

  const directories = manifest.directories;
  if (
    !directories ||
    typeof directories !== 'object' ||
    Array.isArray(directories) ||
    Object.keys(directories).length !== 2 ||
    directories.specs !== 'specs' ||
    directories.knowledge !== 'knowledge'
  ) {
    throw new FoundationError(
      'invalid-manifest-directories',
      'minimal Preset 的 directories 是受校验的目录声明，必须使用 specs 和 knowledge',
    );
  }
  const safety = manifest.safety;
  if (
    !safety ||
    typeof safety !== 'object' ||
    Array.isArray(safety) ||
    Object.keys(safety).length !== 3 ||
    safety.scope !== 'project' ||
    safety.onConflict !== 'block' ||
    safety.followSymlinks !== false
  ) {
    throw new FoundationError(
      'invalid-manifest-safety',
      'minimal Preset 的 safety 是执行不变量，必须为项目级、冲突阻断且不跟随 Symlink',
    );
  }
  if (manifest.metadata !== undefined) {
    const metadata = manifest.metadata;
    const allowedMetadataKeys = new Set(['description', 'documentationRef', 'labels']);
    if (
      !metadata ||
      typeof metadata !== 'object' ||
      Array.isArray(metadata) ||
      Object.keys(metadata).some((key) => !allowedMetadataKeys.has(key)) ||
      (metadata.description !== undefined &&
        (typeof metadata.description !== 'string' || metadata.description.length > 500)) ||
      (metadata.documentationRef !== undefined &&
        (typeof metadata.documentationRef !== 'string' ||
          !/^[a-z][a-z0-9+.-]*:\/\/.+/iu.test(metadata.documentationRef))) ||
      (metadata.labels !== undefined &&
        (!Array.isArray(metadata.labels) ||
          metadata.labels.length > 20 ||
          metadata.labels.some((label) => typeof label !== 'string' || !label.trim() || label.length > 64)))
    ) {
      throw new FoundationError('invalid-manifest-metadata', 'Manifest metadata 只允许受限的说明字段');
    }
  }

  if (manifest.context !== undefined) {
    const context = manifest.context;
    const allowedContextKeys = new Set([
      'perSpecFullTextBytes',
      'totalFullTextBytes',
      'maxIndexEntriesPerArtifact',
      'maxRuleFileBytes',
      'deprecatedReferences',
    ]);
    const validInteger = (value, minimum, maximum) =>
      Number.isInteger(value) && value >= minimum && value <= maximum;
    const validDeprecatedReferences = (value) =>
      value === undefined ||
      (Array.isArray(value) &&
        value.length <= 50 &&
        value.every((item) => typeof item === 'string' && item.trim().length > 0 && item.length <= 200));
    if (
      !context ||
      typeof context !== 'object' ||
      Array.isArray(context) ||
      Object.keys(context).some((key) => !allowedContextKeys.has(key)) ||
      !validInteger(context.perSpecFullTextBytes, 256, 16 * 1024 * 1024) ||
      !validInteger(context.totalFullTextBytes, 256, 64 * 1024 * 1024) ||
      context.totalFullTextBytes < context.perSpecFullTextBytes ||
      !validInteger(context.maxIndexEntriesPerArtifact, 16, 4096) ||
      (context.maxRuleFileBytes !== undefined && !validInteger(context.maxRuleFileBytes, 256, 16 * 1024 * 1024)) ||
      !validDeprecatedReferences(context.deprecatedReferences)
    ) {
      throw new FoundationError(
        'invalid-manifest-context',
        'Manifest context 必须声明有效的单事项预算、总预算、单产物索引上限和可选规则文件预算',
      );
    }
  }

  const seen = new Set();
  for (const integration of manifest.integrations) {
    const allowedKeys = new Set(['capability', 'adapterId', 'configRef']);
    if (
      !integration ||
      typeof integration !== 'object' ||
      Array.isArray(integration) ||
      Object.keys(integration).some((key) => !allowedKeys.has(key))
    ) {
      throw new FoundationError('invalid-integration', 'Integration 只能包含能力、Adapter ID 和不透明配置引用');
    }
    assertSimpleName(integration.capability, 'Integration capability');
    assertSimpleName(integration.adapterId, 'Integration adapterId');
    if (
      integration.configRef !== null &&
      (typeof integration.configRef !== 'string' || !/^[a-z][a-z0-9+.-]*:\/\/.+/iu.test(integration.configRef))
    ) {
      throw new FoundationError('invalid-integration', 'configRef 必须为空或使用 URI 形式的不透明引用', {
        capability: integration.capability,
        adapterId: integration.adapterId,
      });
    }
    const key = `${integration.capability}:${integration.adapterId}`;
    if (seen.has(key)) {
      throw new FoundationError('duplicate-integration', 'Integration 不能重复声明同一个 Adapter', {
        capability: integration.capability,
        adapterId: integration.adapterId,
      });
    }
    seen.add(key);
  }

  const hosts = manifest.integrations.filter((integration) => integration.capability === 'host');
  if (hosts.length !== 1) {
    throw new FoundationError('invalid-host-integration', 'Starter Manifest 必须且只能配置一个项目级 Host Adapter');
  }
  return manifest;
}

export async function governanceConfiguration(projectRoot) {
  const manifestPath = path.join(projectRoot, 'agent-foundation.json');
  const manifestStat = await statOrNull(manifestPath);
  if (!manifestStat) {
    return {
      directories: { specs: 'specs', knowledge: 'knowledge' },
      context: { ...DEFAULT_CONTEXT_POLICY },
    };
  }
  const manifest = await readProjectManifest(projectRoot);
  return {
    directories: manifest.directories,
    context: { ...DEFAULT_CONTEXT_POLICY, ...manifest.context },
  };
}
