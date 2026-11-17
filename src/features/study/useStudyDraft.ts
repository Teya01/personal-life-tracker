import {useEffect,useState} from 'react';

export function useStudyDraft(fields:Record<string,string>,revision:number){
  const [values,setValues]=useState(fields),[touched,setTouched]=useState<string[]>([]),[basis,setBasis]=useState<number|null>(null);
  const serialized=JSON.stringify(fields),dirty=JSON.stringify(touched);
  useEffect(()=>{
    const fresh=JSON.parse(serialized) as Record<string,string>,edited=JSON.parse(dirty) as string[];
    setValues(old=>Object.fromEntries(Object.entries(fresh).map(([key,value])=>[key,edited.includes(key)?old[key]:value])));
  },[serialized,dirty]);
  function edit(key:string,value:string){setBasis(old=>old??revision);setTouched(old=>old.includes(key)?old:[...old,key]);setValues(old=>({...old,[key]:value}));}
  function saved(){setTouched([]);setBasis(null);}
  return {values,edit,saved,viewRevision:basis??revision,outdated:basis!==null&&basis!==revision,acceptCurrent:()=>setBasis(revision)};
}
