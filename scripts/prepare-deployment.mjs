// Writes local deployment settings and, optionally, a one-use invitation. Does not call a provider.
import {readFile,writeFile,mkdir,chmod} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes,createHash} from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url)),args=process.argv.slice(2);
function option(name){const n=args.indexOf(name);return n<0?undefined:args[n+1];}
const database=option('--database-id'),origin=option('--origin'),name=option('--name')||'personal-life-tracker';
if(!database||!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(database)||!origin||!/^https:\/\/[a-z\d-]+\.[a-z\d-]+\.workers\.dev$/.test(origin)||!/^https:\/\//.test(origin)||!new URL(origin).hostname.startsWith(name+'.')||!/^\w[\w-]{0,62}$/.test(name))throw Error('Нужны --database-id UUID и --origin https://personal-life-tracker.<поддомен>.workers.dev; необязательно --name.');
const directory=path.join(root,'.local/deployment');await mkdir(directory,{recursive:true,mode:0o700});await chmod(directory,0o700);
const config=JSON.parse(await readFile(path.join(root,'wrangler.jsonc'),'utf8'));
Object.assign(config,{name,main:'../../worker/index.ts',upload_source_maps:false,vars:{APP_ORIGIN:origin,RP_ID:new URL(origin).hostname},assets:{...config.assets,directory:'../../dist/client'},d1_databases:[{binding:'DB',database_name:name,database_id:database,migrations_dir:'../../worker/migrations'}]});
await writeFile(path.join(directory,'wrangler.json'),JSON.stringify(config,null,2)+'\n',{mode:0o600});
if(args.includes('--invitation')){
 const invitation=randomBytes(32).toString('base64url'),hash=createHash('sha256').update(invitation).digest('hex');
 await writeFile(path.join(directory,'invitation.txt'),invitation+'\n',{mode:0o600});
 await writeFile(path.join(directory,'provision.sql'),`INSERT INTO provisioning(id,token_hash) SELECT 1,'${hash}' WHERE NOT EXISTS(SELECT 1 FROM owners) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash WHERE provisioning.used_by IS NULL;\n`,{mode:0o600});
}
console.log('Подготовлен .local/deployment/wrangler.json. Облачные ресурсы не создавались.'+(args.includes('--invitation')?' Приглашение и SQL лежат рядом, содержимое скрыто.':''));
