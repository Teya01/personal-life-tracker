import type {Entity,Json} from '../../domain/contracts';
import {validateApplicationEntities} from './validation';
export const MAX_BACKUP_BYTES=2_000_000,MAX_ENTITIES=2000;
export type SnapshotInput={ownerId:string;revision:number;entities:Entity[];pendingCount?:number};
export type PortableSnapshot={format:'moy-ritm-backup';schemaVersion:1;exportedAt:string;ownerId:string;revision:number;pendingCount:number;entities:Entity[];checksum:string};
export function canonical(value:unknown):string{
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical((value as Record<string,unknown>)[k])).join(',')+'}';
 return JSON.stringify(value);
}
export async function sha256(text:string){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,'0')).join('');}
function validJson(value:unknown,depth=0):value is Json{
 if(depth>16)return false;
 if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return true;
 if(Array.isArray(value))return value.every(v=>validJson(v,depth+1));
 return !!value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype&&Object.values(value).every(v=>validJson(v,depth+1));
}
function validateHeader(input:unknown):asserts input is PortableSnapshot{
 if(!input||typeof input!=='object')throw Error('invalid_backup');const f=input as PortableSnapshot;
 if(f.format!=='moy-ritm-backup'||f.schemaVersion!==1||typeof f.ownerId!=='string'||!/^[\w:-]{1,128}$/.test(f.ownerId)||!Number.isSafeInteger(f.revision)||f.revision<0||!Number.isSafeInteger(f.pendingCount)||f.pendingCount<0||typeof f.exportedAt!=='string'||!Number.isFinite(Date.parse(f.exportedAt))||!Array.isArray(f.entities)||!f.entities.length||f.entities.length>MAX_ENTITIES)throw Error('invalid_backup');
 const ids=new Set<string>();for(const e of f.entities){
  if(!e||typeof e.id!=='string'||!/^[\w:-]{1,128}$/.test(e.id)||ids.has(e.id)||typeof e.kind!=='string'||!/^[a-z][a-z0-9-]{0,48}$/.test(e.kind)||['session','credential','push-subscription','secret'].includes(e.kind)||typeof e.deleted!=='boolean'||!Number.isSafeInteger(e.revision)||e.revision<0||!validJson(e.data))throw Error('invalid_backup');ids.add(e.id);
 }
}
export async function exportSnapshot(input?:SnapshotInput):Promise<PortableSnapshot>{
 if(!input){const [identity,snapshot]=await Promise.all(['/auth/session','/api/snapshot'].map(path=>fetch(path,{credentials:'same-origin',cache:'no-store'})));if(!identity.ok||!snapshot.ok)throw Error('snapshot_unavailable');const auth=await identity.json() as {ownerId:string},data=await snapshot.json() as {revision:number;entities:Entity[]};input={ownerId:auth.ownerId,revision:data.revision,entities:data.entities};}
 if(!input)throw Error('snapshot_required');
 const body={format:'moy-ritm-backup' as const,schemaVersion:1 as const,exportedAt:new Date().toISOString(),ownerId:input.ownerId,revision:input.revision,pendingCount:input.pendingCount||0,entities:structuredClone(input.entities)};
 validateHeader(body);validateApplicationEntities(body.entities);const file={...body,checksum:await sha256(canonical(body))};
 if(new TextEncoder().encode(JSON.stringify(file)).length>MAX_BACKUP_BYTES)throw Error('backup_too_large');return file;
}
export async function validateSnapshot(input:unknown):Promise<PortableSnapshot>{
 validateHeader(input);if(new TextEncoder().encode(JSON.stringify(input)).length>MAX_BACKUP_BYTES)throw Error('backup_too_large');
 const {checksum,...body}=input;if(typeof checksum!=='string'||!/^[a-f0-9]{64}$/.test(checksum)||await sha256(canonical(body))!==checksum)throw Error('backup_checksum');validateApplicationEntities(input.entities);return input;
}
