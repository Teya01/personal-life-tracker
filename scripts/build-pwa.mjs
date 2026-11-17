// Only public application shell assets. Personal API responses never enter CacheStorage.
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root=new URL('../dist/client/',import.meta.url);
const files=(await readdir(new URL('assets/',root))).filter(f=>/\.(js|css|woff2|png|webp|svg)$/.test(f)).map(f=>'/assets/'+f);
const shell=['/','/fonts-license.txt','/manifest.webmanifest','/icons/icon-180.png','/icons/icon-192.png','/icons/icon-512.png',...files];
const worker=await readFile(new URL('../public/sw.js',import.meta.url),'utf8');
const version=createHash('sha256').update(worker+JSON.stringify(shell)).digest('hex').slice(0,16);
await writeFile(new URL('shell-manifest.json',root),JSON.stringify(shell));
await writeFile(new URL('sw.js',root),worker.replace('__SHELL_VERSION__',version));
