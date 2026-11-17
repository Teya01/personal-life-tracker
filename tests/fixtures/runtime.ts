import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {build} from 'esbuild';
import {readFile,readdir} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import path from 'node:path';
import type {PublicKeyCredentialCreationOptionsJSON} from '@simplewebauthn/server';
import {authenticator} from './authenticator';
export const origin='https://tracker.test';
export async function runtime(options:{outbound?:(request:Request)=>Promise<Response>;entryPoint?:string}={}){
  const output=await build({entryPoints:[path.resolve(options.entryPoint||'worker/index.ts')],bundle:true,write:false,format:'esm',platform:'browser',target:'es2022',external:['cloudflare:workers','node:*']});
  const mf=new Miniflare({...convertV4MiniflareOptions({name:'tracker-tests',host:'127.0.0.1',modules:true,script:output.outputFiles[0].text,compatibilityDate:'2026-11-16',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'foundation-tests'},durableObjects:{OWNER:{className:'OwnerService',useSQLite:true}},bindings:{APP_ORIGIN:origin,RP_ID:'tracker.test'},...(options.outbound?{outboundService:options.outbound}:{})}),unsafeInspectDurableObjects:true});
  const db=await mf.getD1Database('DB');for(const file of (await readdir('worker/migrations')).filter(f=>f.endsWith('.sql')).sort())await db.exec((await readFile('worker/migrations/'+file,'utf8')).replaceAll('\n',' '));
  const invitation=randomBytes(32).toString('base64url'),inviteHash=createHash('sha256').update(invitation).digest('hex');
  await db.prepare('INSERT INTO provisioning(id,token_hash) VALUES(1,?)').bind(inviteHash).run();
  function client(){
    const jar=new Map<string,string>();
    return {jar,async request<T=Record<string,unknown>>(method:string,p:string,body?:unknown,headers:Record<string,string>={}){
      const r=await mf.dispatchFetch(origin+p,{method,headers:{origin,'content-type':'application/json',cookie:Array.from(jar,([k,v])=>k+'='+v).join('; '),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
      for(const c of r.headers.getSetCookie()){const [pair]=c.split(';'),i=pair.indexOf('=');if(/Max-Age=0(?:;|$)/i.test(c))jar.delete(pair.slice(0,i));else jar.set(pair.slice(0,i),pair.slice(i+1));}
      return {status:r.status,headers:r.headers,body:await r.json() as T};
    }};
  }
  const enroll=async(c:ReturnType<typeof client>,key=authenticator(),grant:Record<string,string>={invitationCode:invitation})=>{
    const options=await c.request<{options:PublicKeyCredentialCreationOptionsJSON}>('POST','/auth/register/options',grant);
    if(options.status!==200)throw Error('Registration options failed: '+options.status);
    const verified=await c.request<{ownerId:string;recoveryCode?:string}>('POST','/auth/register/verify',{response:key.register(options.body.options)});
    if(verified.status!==200)throw Error('Real registration failed: '+verified.status+' '+JSON.stringify(verified.body));
    return {key,...verified.body};
  };
  return {mf,db,client,enroll,invitation,close:()=>mf.dispose()};
}
export type TestRuntime=Awaited<ReturnType<typeof runtime>>;
