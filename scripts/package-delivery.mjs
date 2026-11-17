// Explicit allowlist: no Git history, database state, invitations or local exports.
import {cp,mkdir,readFile,readdir,writeFile,lstat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url)),directory=path.join(root,'.local/delivery/personal-life-tracker');
await mkdir(directory,{recursive:true});if((await readdir(directory)).length)throw Error('Каталог поставки уже существует и не пуст. Сохрани его или выбери новое имя перед повторной подготовкой.');
const paths=['src','worker','public','content','tests','scripts','openspec','docs','README.md','.gitignore','.nvmrc','package.json','package-lock.json','tsconfig.json','vitest.config.ts','vite.config.ts','wrangler.jsonc','worker-configuration.d.ts','index.html','playwright.config.ts','playwright.accessibility.config.ts','playwright.planning.config.ts','playwright.olympiads.config.ts','playwright.meals.config.ts','playwright.learning.config.ts','playwright.pwa.config.ts','playwright.export.config.ts'];
for(const p of paths){const source=path.join(root,p);if((await lstat(source)).isSymbolicLink())throw Error('Symlink запрещён: '+p);await cp(source,path.join(directory,p),{recursive:true,filter:p=>!p.endsWith('.DS_Store')&&(!p.startsWith(path.join(root,'docs')+path.sep)||path.extname(p)!=='.json')});}
// Anonymize historical acceptance references in the copy; retain the original local evidence.
async function anonymize(dir){for(const d of await readdir(dir,{withFileTypes:true})){const p=path.join(dir,d.name);if(d.isDirectory())await anonymize(p);else if(d.name.endsWith('.md')){const text=await readFile(p,'utf8');await writeFile(p,text.replace(/\/Users\/[^/\s]+/g,'/Users/owner').replace(/https:\/\/tracker-(?:probe|pwa|style)-[a-z\d.-]+\.workers\.dev/gi,'https://temporary-tracker.example.invalid').replace(/teaadalinskaa|TeyaAdali|Teya01/g,'owner'));}}}await anonymize(path.join(directory,'docs'));
await writeFile(path.join(directory,'README.md'),await readFile(path.join(root,'docs/delivery-readme.md'),'utf8'));
const hashes=[];async function walk(dir){for(const d of await readdir(dir,{withFileTypes:true})){const p=path.join(dir,d.name);if(d.isSymbolicLink())throw Error('Symlink запрещён');if(d.isDirectory())await walk(p);else hashes.push(createHash('sha256').update(await readFile(p)).digest('hex')+'  '+path.relative(directory,p));}}await walk(directory);
await writeFile(path.join(directory,'DELIVERY.sha256'),hashes.sort().join('\n')+'\n');console.log(directory+'\nФайлов: '+hashes.length+'. История Git и локальные данные не включены.');
