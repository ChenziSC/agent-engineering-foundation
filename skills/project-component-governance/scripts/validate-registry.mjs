import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LOCAL_OWNER_URL = new URL('../../../packages/harness/src/component/validate-registry.mjs', import.meta.url);
const PACKAGE_SPECIFIER = 'agent-engineering-foundation/packages/harness/src/component/validate-registry.mjs';

async function loadValidateRegistryOwner() {
  if (existsSync(fileURLToPath(LOCAL_OWNER_URL))) {
    return import(LOCAL_OWNER_URL.href);
  }
  try {
    const require = createRequire(import.meta.url);
    return await import(pathToFileURL(require.resolve(PACKAGE_SPECIFIER)).href);
  } catch {
    throw new Error(
      '无法解析 agent-engineering-foundation 的组件 Registry 校验实现；在消费项目中请直接通过 CLI 执行 `agent-foundation component check --target <project-root>`，或安装 agent-engineering-foundation 包。',
    );
  }
}

const owner = await loadValidateRegistryOwner();

export const { checkComponentRegistry } = owner;
