export {OwnerService} from './OwnerService';
const common={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY'};
const reply=(error:string,status:number)=>Response.json({error},{status,headers:common});
async function boundedBody(request:Request,limit=262144){
  if(Number(request.headers.get('content-length'))>limit)throw Error('body_limit');
  if(!request.body)return '';
  const reader=request.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();throw Error('body_limit');}chunks.push(value);}}finally{reader.releaseLock();}
  const all=new Uint8Array(size);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.byteLength;}return new TextDecoder('utf-8',{fatal:true}).decode(all);
}
export default {
  async fetch(request:Request,env:Env):Promise<Response>{
    const url=new URL(request.url),api=url.pathname.startsWith('/api/')||url.pathname.startsWith('/auth/');
    if(!api)return env.ASSETS?env.ASSETS.fetch(request):new Response('Not found',{status:404});
    if(url.origin!==env.APP_ORIGIN)return reply('origin_mismatch',403);
    if(!['GET','POST'].includes(request.method))return reply('method_not_allowed',405);
    if(request.method==='POST'&&request.headers.get('origin')!==env.APP_ORIGIN)return reply('origin_mismatch',403);
    let text='';try{if(request.method==='POST')text=await boundedBody(request,url.pathname==='/api/study/import'?2200000:262144);}catch{return reply('invalid_or_oversized_body',413);}
    try{
      const r=await env.OWNER.getByName('single-owner').handle(request.method,url.pathname,text,request.headers.get('cookie')||'',url.search);
      const headers=new Headers({...common,'content-type':'application/json'});for(const cookie of r.cookies||[])headers.append('set-cookie',cookie);
      return new Response(r.body,{status:r.status,headers});
    }catch{return reply('temporarily_unavailable',503);}
  }
} satisfies ExportedHandler<Env>;
