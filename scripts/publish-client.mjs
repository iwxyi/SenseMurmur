// Run from the client workspace after a successful build on the same volume as dist.
import { access, cp, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';

const stage = 'tmp/production-build';
const manifest = 'tmp/production-assets.json';
const entries = ['index.html', 'sw.js'];
for (const name of entries) await access(`${stage}/${name}`);
const hashedAsset = /-[\w-]{8,}\.[\w]+$/;
const assets = (await readdir(`${stage}/assets`)).filter(name => hashedAsset.test(name));
if (!assets.length) throw new Error('Missing production assets');
const releases = JSON.parse(await readFile(manifest, 'utf8').catch(error => {
  if (error.code === 'ENOENT') return '{}';
  throw error;
}));

await mkdir('dist/assets', { recursive: true });
const previous = releases.current ?? (await readdir('dist/assets')).filter(name => hashedAsset.test(name));
for (const name of await readdir(stage)) {
  if (!entries.includes(name)) await cp(`${stage}/${name}`, `dist/${name}`, { recursive: true });
}
// Replace each entry atomically only after its dependencies are available.
for (const name of entries) await rename(`${stage}/${name}`, `dist/${name}`);

// Only retire files recorded in the older release, never unrelated files in dist.
const keep = new Set([...previous, ...assets]);
for (const name of await readdir('dist/assets')) {
  if (releases.previous?.includes(name) && !keep.has(name)) await unlink(`dist/assets/${name}`);
}
await writeFile(manifest, JSON.stringify({ current: assets, previous }));
