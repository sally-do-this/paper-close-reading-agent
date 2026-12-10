import {mkdir, readdir, readFile, writeFile, copyFile} from 'node:fs/promises';
const assets = {};
for (const name of await readdir('web')) assets['/' + name] = await readFile('web/' + name, 'utf8');
await mkdir('dist/server', {recursive:true});
await mkdir('dist/.openai', {recursive:true});
try {
  await copyFile('.openai/hosting.json', 'dist/.openai/hosting.json');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
await writeFile('dist/server/index.js', 'const assets = ' + JSON.stringify(assets) + ';\n' + await readFile('server/text-pdf.mjs', 'utf8') + '\n' + await readFile('server/worker.mjs', 'utf8'));
