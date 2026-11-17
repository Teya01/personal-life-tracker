import type {Entity} from '../../domain/contracts';
import {object} from '../planner/persistence';
const defaultAreas:Record<string,string>={career:'Карьера',finance:'Финансы',health:'Здоровье и энергия',family:'Семья и отношения',friends:'Друзья и окружение',growth:'Обучение',rest:'Отдых',home:'Дом'};
export function describeEntity(entity:Entity|undefined,timezone='Asia/Novosibirsk',entities:Entity[]=[]):string{
 if(!entity)return 'Записи ещё нет';if(entity.deleted)return 'Удалено';const d=object(entity.data);
 const settings=entity.kind==='balance-settings'?d:object(entities.find(e=>e.id==='balance-settings'&&!e.deleted)?.data||null);
 const areas=Array.isArray(settings.areas)?settings.areas.map(v=>object(v)):[];
 const area=(id:unknown)=>String(areas.find(a=>a.id===id)?.name||defaultAreas[String(id)]||id||'Без сферы');
 const state=({todo:'Не завершено',doing:'Начато',done:'Завершено',submitted:'Сдано','needs-review':'Требует уточнения'} as Record<string,string>)[String(d.state)]||String(d.state||'');
 const title=String(d.title||'Без названия');
 if(entity.kind==='task')return `${title} · ${state}\nОсталось: ${Number(d.remaining)||0} мин. · Факт: ${Number(d.actualMinutes)||0} мин.`;
 if(entity.kind==='balance-settings')return areas.map(a=>`${String(a.name)}: ${String(a.desired||'желаемое состояние не задано')}`).join('\n')+'\nПриоритеты: '+(Array.isArray(d.priorities)&&d.priorities.length?d.priorities.map(area).join(', '):'не выбраны');
 if(entity.kind==='balance-rating')return `${area(d.areaId)}: ${String(d.score)} / 10 · ${String(d.date)}`;
 if(entity.kind==='time-labels')return `${String(d.targetId).replace('breakfast:','Завтрак ')} · ${Array.isArray(d.labels)&&d.labels.includes('family')?'С семьёй':'Без семейной метки'}`;
 if(entity.kind==='goal')return `${title} · ${area(d.areaId)} · ${state}`;
 if(entity.kind==='progress')return `Факт: ${String(d.actualMinutes)} мин. · Осталось: ${String(d.remaining)} мин. · ${String(d.at||'')}`;
 if(entity.kind==='plan'){
  const result=object(d.result),blocks=Array.isArray(result.blocks)?result.blocks:[];
  const time=(value:unknown)=>Number.isFinite(Date.parse(String(value)))?new Intl.DateTimeFormat('ru-RU',{timeZone:timezone,day:'numeric',month:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(String(value))):String(value);
  return `Неделя ${String(d.weekStart)}\n`+blocks.map(raw=>{const b=object(raw),task=entities.find(e=>e.id===b.taskId);return `${task?String(object(task.data).title||'Задача'):'Задача'}: ${time(b.start)}–${time(b.end)}${b.locked?' · закреплено':''}`;}).join('\n');
 }
 if(entity.kind==='olympiad-attempt')return `${title} · участие: ${String(d.participation)} · план: ${String(d.status)}\nПлановый старт: ${String(d.plannedStart||'не задан')} · фактический: ${String(d.actualStart||'не отмечен')}\nКонец: ${String(d.plannedEnd||'не задан')} · результат: ${String(d.officialResult||'не внесён')}`;
 if(entity.kind==='olympiad-chat')return `Учебный чат ${String(d.olympiadId)}\n${String(d.url||d.service)}`;
 if(entity.kind==='olympiad-session')return `Учебный итог ${String(d.olympiadId)} / ${String(d.topicId)}\n${String(d.summary)}\nОшибки: ${String(d.errors||'нет')} · оценка: ${d.score===null?'не задана':String(d.score)+'%'} · ${d.mastered?'освоено по моей отметке':'в работе'}`;
 if(entity.kind==='plan-history')return `История плана · ${String(d.cause||'пересчёт')} · ${d.reverted?'Отменён':'Сохранён'}`;
 return JSON.stringify(d,null,2);
}
