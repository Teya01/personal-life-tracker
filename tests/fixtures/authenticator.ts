// A real signed WebAuthn fixture, not a stub of the verification library.
import {createHash,generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import type {RegistrationResponseJSON,AuthenticationResponseJSON,PublicKeyCredentialCreationOptionsJSON} from '@simplewebauthn/server';
const hash=(v:Uint8Array|string)=>createHash('sha256').update(v).digest();
const b64=(v:Uint8Array)=>Buffer.from(v).toString('base64url');
function head(type:number,n:number){if(n<24)return Buffer.from([type*32+n]);if(n<256)return Buffer.from([type*32+24,n]);const b=Buffer.alloc(3);b[0]=type*32+25;b.writeUInt16BE(n,1);return b;}
function cbor(v:unknown):Buffer{
  if(typeof v==='number')return head(v<0?1:0,v<0?-1-v:v);
  if(typeof v==='string'){const b=Buffer.from(v);return Buffer.concat([head(3,b.length),b]);}
  if(v instanceof Uint8Array)return Buffer.concat([head(2,v.byteLength),Buffer.from(v)]);
  if(v instanceof Map)return Buffer.concat([head(5,v.size),...Array.from(v).flatMap(([k,v])=>[cbor(k),cbor(v)])]);
  throw Error('Unsupported test CBOR value');
}
export function authenticator(){
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=publicKey.export({format:'jwk'});
  const id=randomBytes(32),credentialID=b64(id);let counter=0,userHandle='';
  return {
    id:credentialID,
    register(options:PublicKeyCredentialCreationOptionsJSON,origin='https://tracker.test'):RegistrationResponseJSON{
      userHandle=options.user.id;
      const client=Buffer.from(JSON.stringify({type:'webauthn.create',challenge:options.challenge,origin,crossOrigin:false}));
      const cose=new Map<number,unknown>([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x!,'base64url')],[-3,Buffer.from(jwk.y!,'base64url')]]);
      const size=Buffer.alloc(2);size.writeUInt16BE(id.length);const auth=Buffer.concat([hash('tracker.test'),Buffer.from([0x45]),Buffer.alloc(4),Buffer.alloc(16),size,id,cbor(cose)]);
      return {id:credentialID,rawId:credentialID,type:'public-key',clientExtensionResults:{},response:{clientDataJSON:b64(client),attestationObject:b64(cbor(new Map<string,unknown>([['fmt','none'],['attStmt',new Map()],['authData',auth]]))),transports:['internal']}};
    },
    authenticate(challenge:string,origin='https://tracker.test'):AuthenticationResponseJSON{
      counter++;const client=Buffer.from(JSON.stringify({type:'webauthn.get',challenge,origin,crossOrigin:false}));
      const n=Buffer.alloc(4);n.writeUInt32BE(counter);const auth=Buffer.concat([hash('tracker.test'),Buffer.from([0x05]),n]);
      return {id:credentialID,rawId:credentialID,type:'public-key',clientExtensionResults:{},response:{clientDataJSON:b64(client),authenticatorData:b64(auth),signature:b64(sign('sha256',Buffer.concat([auth,hash(client)]),privateKey)),userHandle}};
    }
  };
}
