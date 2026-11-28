// An optional self-contained example. Keep the embedded worker outside the distribution bundles.
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
const dir = 'examples/stream-save';
const worker = await build({ entryPoints:[dir + '/worker.js'], bundle:true, platform:'browser',
  target:'es2022', format:'iife', minify:true, legalComments:'inline', write:false });
const [template, page] = await Promise.all(['index.html','app.js'].map(f => readFile(dir + '/' + f, 'utf8')));
const html = template.replace('/* WORKER_SOURCE */', () => worker.outputFiles[0].text.replace(/<\/script/gi,'<\\/script'))
  .replace('/* PAGE_SOURCE */', () => page);
await mkdir('dist/examples/stream-save', {recursive:true});
await writeFile('dist/examples/stream-save/index.html', html);
for (const [source,name] of [['LICENSE.md','LICENSE.md'],['node_modules/mediabunny/LICENSE','Mediabunny-MPL-2.0.txt'],['docs/SOURCES.md','SOURCES.md']]) {
  await copyFile(source,'dist/examples/stream-save/' + name);
}
