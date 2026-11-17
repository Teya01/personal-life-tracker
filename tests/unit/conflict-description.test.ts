import {it,expect} from 'vitest';
import {describeEntity} from '../../src/features/sync/describe';
import type {Entity} from '../../src/domain/contracts';
it('конфликт сфер раскрывает названия, желаемое состояние и приоритеты',()=>{
 const row:Entity={id:'balance-settings',kind:'balance-settings',revision:1,deleted:false,data:{areas:[{id:'career',name:'Работа спокойно',desired:'Без авралов'}],priorities:['career']}};
 const value=describeEntity(row);expect(value).toContain('Работа спокойно');expect(value).toContain('Без авралов');expect(value).toContain('Приоритеты');
 expect(describeEntity({...row,data:{areas:[{id:'career',name:'Карьера',desired:'Повышение'}],priorities:[]}})).not.toBe(value);
});
it('оценка, факт и семейная метка понятны без выбора вслепую',()=>{
 const e=(kind:string,data:Entity['data']):Entity=>({id:'x',kind,data,revision:1,deleted:false});
 expect(describeEntity(e('balance-rating',{areaId:'career',score:7,date:'2026-11-23'}))).toContain('7 / 10');
 expect(describeEntity(e('progress',{actualMinutes:20,remaining:30}))).toContain('Осталось: 30');
 expect(describeEntity(e('time-labels',{targetId:'breakfast:2026-11-23',labels:['family']}))).toContain('С семьёй');
});
