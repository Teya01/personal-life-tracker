import {it,expect} from 'vitest';
import {parseOfficial} from '../../src/features/olympiads/source';
import {catalog} from '../../src/features/olympiads/catalog';
import {officialFixture} from '../fixtures/olympiads-source';
it('читает12 окон и специализированные ссылки с текущим сезоном, без базовых подмен',()=>{
 const f=officialFixture(),parsed=parseOfficial(f.timetable,f.materials,catalog,'2026-11-17T02:00:00Z');
 expect(parsed.directions.map(d=>[d.id,d.windows,d.durationMinutes,d.hardStop])).toEqual(catalog.directions.map(d=>[d.id,d.windows,d.durationMinutes,d.hardStop]));
 expect(parsed.checkedAt).toBe('2026-11-17T02:00:00Z');expect(parsed.directions.find(d=>d.id==='social')!.communities).toEqual([]);
});
it('не угадывает другой сезон, пропавшее направление или неоднозначное правило',()=>{
 const f=officialFixture();expect(()=>parseOfficial(f.timetable.replace('2026/27','2025/26'),f.materials,catalog,'2026-11-17T02:00:00Z')).toThrow();
 expect(()=>parseOfficial(f.timetable.replace('id="ai"','id="missing"'),f.materials,catalog,'2026-11-17T02:00:00Z')).toThrow();
 expect(()=>parseOfficial(f.timetable.replaceAll('У вас останется также полная длительность.',''),f.materials,catalog,'2026-11-17T02:00:00Z')).toThrow();
 expect(()=>parseOfficial(f.timetable,f.materials.replace(catalog.directions[0].specification.url,'https://127.0.0.1/private'),catalog,'2026-11-17T02:00:00Z')).toThrow();
});
