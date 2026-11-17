// Owner-confirmed on 16 November 2026. Server-only, never imported by the UI.
import type {Entity} from '../src/domain/contracts';
import type {StudyParsed} from '../src/features/study/types';
export function initialStudyState(parsed:StudyParsed,previous:Entity[]):StudyParsed{
  return {...parsed,homework:parsed.homework.map(homework=>{
    if(previous.some(e=>e.id===homework.sourceId)||!homework.provenance.sourceDate.startsWith('2026-11'))return homework;
    if(homework.kind==='team'&&homework.subject==='Автоматизация маркетинга')return {...homework,teamReady:true,remainingMinutes:0};
    if(/\d+/.exec(homework.title.normalize('NFKC'))?.[0]!=='1')return homework;
    if(homework.subject.startsWith('Нейросети')&&homework.kind==='homework')return {...homework,submitted:true,remainingMinutes:0,progressPercent:100};
    if(homework.subject==='Математика для анализа данных'&&homework.kind==='laboratory')return {...homework,submitted:false,remainingMinutes:60,progressPercent:50};
    if(homework.subject==='Автоматизация маркетинга'&&homework.kind==='homework')return {...homework,submitted:false,remainingMinutes:60,progressPercent:0,teamReady:true};
    return homework;
  })};
}
