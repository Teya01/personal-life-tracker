// Creates a one-use owner invitation in LOCAL D1 only. No provider credentials.
import {randomBytes,createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
const persistIndex=process.argv.indexOf('--persist-to');
if(persistIndex>=0&&!process.argv[persistIndex+1])throw Error('После --persist-to нужен каталог.');
const persistArgs=persistIndex>=0?['--persist-to',path.resolve(process.argv[persistIndex+1])]:[];
const invitation=randomBytes(32).toString('base64url'),hash=createHash('sha256').update(invitation).digest('hex');
const directory=await mkdtemp(path.join(tmpdir(),'tracker-local-'));
try{
  const files=(await readdir(path.join(root,'worker/migrations'))).filter(f=>f.endsWith('.sql')).sort();
  const schema=(await Promise.all(files.map(f=>readFile(path.join(root,'worker/migrations',f),'utf8')))).join('\n');
  const sql=schema+`\nINSERT INTO provisioning(id,token_hash) SELECT 1,'${hash}' WHERE NOT EXISTS(SELECT 1 FROM owners) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash WHERE provisioning.used_by IS NULL;\nSELECT count(*) AS initialized FROM owners;`;
  const file=path.join(directory,'setup.sql');await writeFile(file,sql,{mode:0o600});
  const result=spawnSync(process.execPath,[path.join(root,'node_modules/wrangler/bin/wrangler.js'),'d1','execute','DB','--local',...persistArgs,'--file',file,'--json'],{cwd:root,env:{...process.env,WRANGLER_SEND_METRICS:'false'},encoding:'utf8'});
  if(result.status!==0){console.error('Не удалось подготовить локальную базу. '+result.stderr);process.exitCode=1;}
  else{const rows=JSON.parse(result.stdout);const initialized=rows.flatMap(r=>r.results||[]).find(r=>'initialized' in r)?.initialized;if(initialized){console.log('Владелец уже создан. Используй passkey или код восстановления.');}else{console.log('Одноразовое приглашение для первого входа:\n'+invitation+'\nОткрой http://localhost:5173 после npm run dev.');}}
}finally{await rm(directory,{recursive:true,force:true});}
