export async function armEarlier(storage:DurableObjectStorage,when:number){
 await storage.transaction(async tx=>{await tx.put('alarm:generation',(await tx.get<number>('alarm:generation')||0)+1);const current=await tx.getAlarm();if(current===null||current>when)await tx.setAlarm(Math.max(Date.now()+50,when));});
}
