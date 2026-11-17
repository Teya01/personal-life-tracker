import type {CommitResult} from '../../domain/contracts';
import {request,ApiError} from '../auth/client';
import {validateSnapshot} from './json';
export async function restoreSnapshot(input:unknown,options:{baseRevision:number;transfer?:boolean}):Promise<CommitResult>{
 const file=await validateSnapshot(input),{id}=await request<{id:string}>('/api/restore/begin',{transfer:options.transfer===true});
 const text=JSON.stringify(file);for(let offset=0,index=0;offset<text.length;index++){let end=Math.min(text.length,offset+32000);if(end<text.length&&text.charCodeAt(end-1)>=0xd800&&text.charCodeAt(end-1)<=0xdbff)end--;await request('/api/restore/chunk',{id,index,text:text.slice(offset,end)});offset=end;}
 try{return await request('/api/restore/apply',{id,baseRevision:options.baseRevision});}catch(e){if(e instanceof ApiError&&e.status===409)throw Error('restore_conflict');throw e;}
}
