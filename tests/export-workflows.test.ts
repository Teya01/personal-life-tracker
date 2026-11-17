import {it,expect} from 'vitest';
import type {Entity} from '../src/domain/contracts';
import {makeDefaultProfile} from '../src/domain/profile';
import {exportSnapshot,validateSnapshot} from '../src/features/export/json';
import {applyMenu,readMealState,defaultEquipment} from '../src/features/meals/model';
import {buildMenu} from '../src/features/meals/menu';
import {createLearningWeek,finishSession,sessionRows} from '../src/features/learning/model';
import {lessons} from '../src/features/learning/progress';
import {catalog as olympiads} from '../src/features/olympiads/catalog';
it('round-trips actual meal, learning and catalog structures with their plan histories',async()=>{
 const profile=makeDefaultProfile(),now='2026-11-17T02:00:00Z',week='2026-11-23';
 let entities:Entity[]=[{id:'profile',kind:'profile',revision:0,deleted:false,data:JSON.parse(JSON.stringify(profile))}];
 const merge=(rows:Entity[])=>{entities=[...new Map([...entities,...rows].map(e=>[e.id,e])).values()];};
 merge(applyMenu(entities,profile,buildMenu(week),defaultEquipment,now));merge(createLearningWeek(entities,profile,'2026-11-16',now));
 const session=sessionRows(entities,'2026-11-16')[0];merge(finishSession(entities,profile,session.id,lessons[0].id,lessons[0].questions.map(q=>q.correct),'Мой пример','Итог',now,25,now));
 merge([{id:'olympiad-catalog',kind:'olympiad-catalog',revision:0,deleted:false,data:JSON.parse(JSON.stringify(olympiads))}]);
 const file=await exportSnapshot({ownerId:'test-owner',revision:0,entities}),restored=await validateSnapshot(JSON.parse(JSON.stringify(file)));expect(restored.entities).toEqual(entities);expect(readMealState(restored.entities,week).menu?.meals).toHaveLength(21);
});
