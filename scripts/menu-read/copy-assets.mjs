#!/usr/bin/env node
/**
 * Puts what the menu reading downloads into a dashboard's public folder:
 * the models from packages/menu-read/models, and the two runtimes from the
 * app's own node_modules, so they always match the code that calls them.
 *
 *   node ../../scripts/menu-read/copy-assets.mjs      (from the app's folder)
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const app = process.cwd();
const source = readFileSync(path.join(root, 'packages/menu-read/assets.ts'), 'utf8');
const folder = /folder: '\/(menu-read\/v\d+)'/.exec(source)?.[1];
const expected = Number(/bytes: ([\d_]+)/.exec(source)?.[1].replaceAll('_', ''));
if (!folder || !expected) throw new Error('packages/menu-read/assets.ts has no folder or size');

const out = path.join(app, 'public', folder);
rmSync(path.join(app, 'public', 'menu-read'), { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const models = path.join(root, 'packages/menu-read/models');
for (const name of readdirSync(models)) copyFileSync(path.join(models, name), path.join(out, name));
writeFileSync(path.join(out, 'runtime.wasm.gz'), gzipSync(readFileSync(path.join(app, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm')), { level: 9 }));
const bytes = readdirSync(out).reduce((sum, name) => sum + statSync(path.join(out, name)).size, 0);
if (Math.abs(bytes - expected) > expected * 0.05) throw new Error(`The reading downloads ${bytes} bytes. Put that number in packages/menu-read/assets.ts.`);
copyFileSync(path.join(app, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs'), path.join(out, 'pdf.worker.min.mjs'));
console.log(`menu-read assets: ${bytes} bytes in ${path.relative(root, out)}`);
