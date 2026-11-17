import {beforeEach,afterEach,describe,it,expect} from 'vitest';
import {runtime,type TestRuntime} from '../fixtures/runtime';
import type {Entity,CommitResult,Mutation} from '../../src/domain/contracts';
let app:TestRuntime,c:ReturnType<TestRuntime['client']>,owner:string;
beforeEach(async()=>{app=await runtime();c=app.client();owner=(await app.enroll(c)).ownerId;});afterEach(async()=>{if(app)await app.close();});
const task=(id:string,title='Задача',deleted=false):Entity=>({id,kind:'task',revision:0,deleted,data:{title,minutes:30}});
const op=(opId:string,baseRevision:number,changes:Entity[]):Mutation=>({opId,baseRevision,changes});
const commit=(m:Mutation)=>c.request<CommitResult>('POST','/api/commit',m);
const snapshot=()=>c.request<{revision:number;entities:Entity[]}>('GET','/api/snapshot');
describe('атомарные ревизии владельца',()=>{
  it('повтор операции после потери ответа возвращает прежнюю ревизию',async()=>{
    const a=op('operation-a',0,[task('a')]);expect((await commit(a)).body).toEqual({ok:true,revision:1});
    await commit(op('operation-b',1,[task('b')]));expect((await commit(a)).body).toEqual({ok:true,revision:1});
    const s=await snapshot();expect(s.body.revision).toBe(2);expect(s.body.entities.filter(e=>e.kind==='task')).toHaveLength(2);
  });
  it('один opId не может применить другое содержимое',async()=>{
    await commit(op('same',0,[task('a')]));const r=await commit(op('same',0,[task('a','Другое')]));expect(r.status).toBe(409);
    expect((await snapshot()).body.entities.find(e=>e.id==='a')?.data).toEqual({title:'Задача',minutes:30});
  });
  it('порядок ключей JSON не превращает повтор в новую операцию',async()=>{
    const change=task('a');await commit(op('same',0,[change]));change.data={minutes:30,title:'Задача'};
    expect((await commit(op('same',0,[change]))).body).toEqual({ok:true,revision:1});
  });
  it('две конкурентные партии от одной базы не применяются частично',async()=>{
    const a=op('first',0,[task('a1'),task('a2')]),b=op('second',0,[task('b1'),task('b2')]);
    const results=await Promise.all([commit(a),commit(b)]);expect(results.map(r=>r.status).sort()).toEqual([200,409]);
    const s=(await snapshot()).body;expect(s.revision).toBe(1);const ids=s.entities.filter(e=>e.kind==='task').map(e=>e.id).sort();expect([['a1','a2'],['b1','b2']]).toContainEqual(ids);
    const conflict=results.find(r=>r.status===409)!.body;expect(conflict.ok).toBe(false);if(!conflict.ok){expect(conflict.revision).toBe(1);expect(conflict.conflict.filter(e=>e.kind==='task')).toHaveLength(2);}
  });
  it('ошибка одной записи не оставляет первую часть партии в хранилище',async()=>{
    const r=await c.request('POST','/api/commit',{opId:'invalid',baseRevision:0,changes:[task('a'),{...task('b'),id:'invalid id'}]});expect(r.status).toBe(400);
    const s=(await snapshot()).body;expect(s.revision).toBe(0);expect(s.entities.filter(e=>e.kind==='task')).toHaveLength(0);
  });
  it('старое устройство не восстанавливает удалённую запись',async()=>{
    await commit(op('create',0,[task('a')]));await commit(op('delete',1,[task('a','Задача',true)]));
    const r=await commit(op('stale-edit',1,[task('a','Старая версия')]));expect(r.status).toBe(409);
    const tombstone=(await snapshot()).body.entities.find(e=>e.id==='a');expect(tombstone?.deleted).toBe(true);expect(tombstone?.revision).toBe(2);
    const changes=await c.request<{revision:number;entities:Entity[]}>('GET','/api/changes?cursor=1');expect(changes.body.entities).toContainEqual(tombstone);
  });
  it('owner из тела запроса не меняет область данных',async()=>{
    expect((await c.request('POST','/api/commit',{...op('owner-body',0,[task('a')]),ownerId:'someone-else'})).status).toBe(200);
    const rows=await app.db.prepare('SELECT DISTINCT owner_id FROM entities').all<{owner_id:string}>();expect(rows.results).toEqual([{owner_id:owner}]);
    expect((await app.client().request('GET','/api/snapshot')).status).toBe(401);
  });
  it('устаревший cursor требует снимок, а не тихую потерю удалений',async()=>{
    await commit(op('create',0,[task('a')]));await commit(op('delete',1,[task('a','Задача',true)]));
    await app.db.prepare('UPDATE owners SET min_revision=2').run();expect((await c.request('GET','/api/changes?cursor=1')).status).toBe(410);
    expect((await snapshot()).body.entities.find(e=>e.id==='a')?.deleted).toBe(true);
  });
});
