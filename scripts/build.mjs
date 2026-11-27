import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const web = process.argv.includes('--web');
const output = join(root, web ? 'dist-web' : 'dist');
const assets = join(output, 'assets');
const cache = join(root, '.cache');
const packages = join(root, 'node_modules');
const modelName = 'gesture_recognizer.task';
const modelUrl = 'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';
const modelHash = '97952348cf6a6a4915c2ea1496b4b37ebabc50cbbf80571435643c455f2b0482';
const poseModelName = 'pose_landmarker_lite.task';
const poseModelUrl = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

async function loadCachedFile(name, url, expectedHash = null) {
  const path = join(cache, name);
  let data = await readFile(path).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!data) {
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error('MediaPipe model download failed (' + name + '): HTTP ' + response.status);
    data = Buffer.from(await response.arrayBuffer());
  }
  if (expectedHash && createHash('sha256').update(data).digest('hex') !== expectedHash) {
    throw new Error('Unexpected MediaPipe model checksum: ' + path);
  }
  await writeFile(path, data);
  return data;
}

async function loadNodeLicense() {
  try {
    return await readFile(join(dirname(process.execPath), 'LICENSE'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const filename = join(cache, 'node-license-' + process.version + '.txt');
  return readFile(filename).catch(async error => {
    if (error.code !== 'ENOENT') throw error;
    const url = 'https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE';
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error('Node.js license download failed: HTTP ' + response.status);
    const data = await response.text();
    await writeFile(filename, data);
    return data;
  });
}

const portable = process.argv.includes('--portable-windows');
if (web && portable) throw new Error('Choose either the web or the portable Windows target.');
if (portable && process.platform !== 'win32') throw new Error('The portable target requires Windows.');

await Promise.all([mkdir(assets, { recursive: true }), mkdir(cache, { recursive: true })]);
const [model, poseModel] = await Promise.all([
  loadCachedFile(modelName, modelUrl, modelHash),
  loadCachedFile(poseModelName, poseModelUrl),
]);
const wasmSource = join(packages, '@mediapipe/tasks-vision/wasm');
const wasmDestination = join(assets, 'wasm');
const fontDestination = join(assets, 'fonts');
await Promise.all([mkdir(wasmDestination, { recursive: true }), mkdir(fontDestination, { recursive: true })]);

const fontsets = [
  ['inter', ['latin', 'cyrillic'].flatMap(subset => [400, 500, 600, 700].map(weight => subset + '-' + weight))],
  ['ibm-plex-mono', ['latin', 'cyrillic'].flatMap(subset => [400, 500].map(weight => subset + '-' + weight))],
];
const fontCopies = fontsets.flatMap(([family, styles]) => styles.map(style => {
  const filename = family + '-' + style + '-normal.woff2';
  return copyFile(join(packages, '@fontsource', family, 'files', filename), join(fontDestination, filename));
}));
const wasmFiles = (await readdir(wasmSource)).filter(name => /^vision_wasm_.*\.(wasm|js)$/.test(name));
if (wasmFiles.length === 0) throw new Error('MediaPipe WebAssembly runtime is missing.');

await Promise.all([
  build({
    entryPoints: [join(root, 'src/main.js')],
    outfile: join(assets, 'main.js'),
    bundle: true,
    minify: true,
    legalComments: 'inline',
    format: 'esm',
    target: 'chrome109',
  }),
  build({
    entryPoints: [join(root, 'src/vision.worker.js')],
    outfile: join(assets, 'vision-worker.js'),
    bundle: true,
    minify: true,
    legalComments: 'inline',
    format: 'iife',
    target: 'chrome109',
  }),
  build({
    entryPoints: [join(root, 'src/pose.worker.js')],
    outfile: join(assets, 'pose-worker.js'),
    bundle: true,
    minify: true,
    legalComments: 'inline',
    format: 'iife',
    target: 'chrome109',
  }),
  cp(join(root, 'public/art'), join(assets, 'art'), { recursive: true }),
  copyFile(join(root, 'src/styles.css'), join(assets, 'styles.css')),
  copyFile(join(root, 'index.html'), join(output, 'index.html')),
  writeFile(join(assets, modelName), model),
  writeFile(join(assets, poseModelName), poseModel),
  ...wasmFiles.map(name => copyFile(join(wasmSource, name), join(wasmDestination, name))),
  ...fontCopies,
]);

if (!web) {
  await Promise.all([
    copyFile(join(root, 'scripts/serve.mjs'), join(output, 'serve.mjs')),
    copyFile(join(root, 'scripts/Start.cmd'), join(output, 'Start.cmd')),
  ]);
}

const notices = join(output, 'licenses');
await mkdir(notices, { recursive: true });
const licensePackages = ['@fontsource/ibm-plex-mono', '@fontsource/inter', '@mediapipe/tasks-vision', 'jsqr'];
for (const name of licensePackages) {
  const directory = join(packages, name);
  const license = (await readdir(directory)).find(file => /^license(?:[.]|$)/i.test(file));
  if (license) await copyFile(join(directory, license), join(notices, name.replace(/^@/, '').replace('/', '-') + '.txt'));
}
await copyFile(join(root, 'scripts/asset-credits.txt'), join(notices, 'assets.txt'));
await copyFile(join(root, 'scripts/licenses/MediaPipe-Apache-2.0.txt'), join(notices, 'mediapipe-apache-2.0.txt'));
if (portable) {
  await writeFile(join(notices, 'node.txt'), await loadNodeLicense());
  await copyFile(process.execPath, join(output, 'node.exe'));
}
console.log('MF Interactive: ' + (web ? 'web' : 'offline') + ' build ready in ' + output);
