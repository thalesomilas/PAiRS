// Writes the package.json `languageModelTools` block (and the
// `pairs.disabledTools` enum) from the agent tools in src/core/tools/tools.ts,
// via src/adapters/vscode/lmManifest.ts, so the modelDescription/inputSchema
// strings can't drift from the VS Code LM registration. lmManifest.test.ts
// fails when package.json is stale.
//
// Run via `npm run sync-lm-tools`; scripts/build-full.sh runs it before packaging.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.join(fileURLToPath(new URL('.', import.meta.url)), '..');
const require = createRequire(import.meta.url);

async function loadManifestModule() {
  const result = await esbuild.build({
    entryPoints: [path.join(root, 'src/adapters/vscode/lmManifest.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

const { lmToolManifest } = await loadManifestModule();
const entries = lmToolManifest();

const pkgPath = path.join(root, 'package.json');
const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
pkg.contributes.languageModelTools = entries;
// Wire names (not pairs_-prefixed), in lockstep with the registered tools.
const disabledTools = pkg.contributes.configuration?.properties?.['pairs.disabledTools'];
if (disabledTools?.items) disabledTools.items.enum = entries.map((e) => e.name.replace(/^pairs_/, ''));
await fs.writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

const desc = entries.reduce((n, e) => n + e.modelDescription.length, 0);
const schema = entries.reduce((n, e) => n + JSON.stringify(e.inputSchema).length, 0);
console.log(
  `sync-lm-tools: wrote ${entries.length} tools, ${desc} description + ${schema} schema chars (~${Math.ceil((desc + schema) / 4)} tokens)`
);
