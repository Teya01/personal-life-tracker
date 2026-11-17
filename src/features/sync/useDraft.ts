import {useEffect,useState,useRef} from 'react';
export type DraftCache=Map<string,{values:Record<string,string>;touched:string[];basis:number|null}>;
export function useViewedDraft(fields:Record<string,string>,revision:number,cache:DraftCache,key:string){
 const cached=cache.get(key),[values,setValues]=useState(cached?.values||fields),[touched,setTouched]=useState(cached?.touched||[]),[basis,setBasis]=useState<number|null>(cached?.basis??null);
 const touchedRef=useRef(touched),basisRef=useRef(basis);
 const serialized=JSON.stringify(fields),dirty=JSON.stringify(touched);
 useEffect(()=>{const fresh=JSON.parse(serialized) as Record<string,string>;setValues(old=>Object.fromEntries(Object.entries(fresh).map(([k,v])=>[k,touchedRef.current.includes(k)?old[k]:v])));},[serialized,dirty]);
 useEffect(()=>{cache.set(key,{values,touched,basis});},[cache,key,values,touched,basis]);
 function edit(name:string,value:string){if(basisRef.current===null){basisRef.current=revision;setBasis(revision);}if(!touchedRef.current.includes(name))touchedRef.current=[...touchedRef.current,name];setTouched(touchedRef.current);setValues(old=>({...old,[name]:value}));}
 function saved(fields?:string[],nextRevision?:number){if(!fields){touchedRef.current=[];basisRef.current=null;setTouched([]);setBasis(null);return;}const remaining=touchedRef.current.filter(k=>!fields.includes(k));touchedRef.current=remaining;setTouched(remaining);basisRef.current=remaining.length?nextRevision??basisRef.current:null;setBasis(basisRef.current);}
 function rebase(expected:number,next:number){if(basisRef.current===expected){basisRef.current=next;setBasis(next);}}
 return {values,edit,saved,rebase,viewRevision:basis??revision,outdated:basis!==null&&basis!==revision};
}
