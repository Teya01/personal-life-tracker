import {useState} from 'react';
import type {Entity} from '../../domain/contracts';
import {object} from '../planner/persistence';
import {dateAt} from '../planner/time';
import {useViewedDraft,type DraftCache} from '../sync/useDraft';
import {completeReview,reopenReview,moveReview} from './model';
import type {LearningProps} from './Learning';
export function RecallCard({task,cache,...props}:LearningProps&{task:Entity;cache:DraftCache}){
 const d=object(task.data),s=props.entities.find(e=>e.id===d.sessionId&&!e.deleted),closed=d.state==='done',draft=useViewedDraft({date:String(d.reviewDate),note:''},props.revision,cache,'recall:'+task.id),[working,setWorking]=useState(false),[error,setError]=useState('');
 async function run(action:'done'|'undo'|'move'){setWorking(true);setError('');try{const now=new Date().toISOString(),rows=action==='done'?completeReview(props.entities,props.profile,task.id,draft.values.note,now):action==='undo'?reopenReview(props.entities,props.profile,task.id,now):moveReview(props.entities,props.profile,task.id,draft.values.date,now);await props.onSave(rows,false,draft.viewRevision);draft.saved();}catch{setError('Не удалось сохранить повторение. Нужна подходящая дата после занятия; проверь конфликт версий.');}finally{setWorking(false);}}
 return <li className="paper stack" data-recall-id={task.id}><p>{String(d.reviewDate)} · 5 мин. · {String(d.title)}</p>{closed?<><p>Выполнено</p><button className="secondary" disabled={props.busy||working} onClick={()=>run('undo')}>Отменить отметку повторения</button></>:<><label>Итог повторения<textarea value={draft.values.note} maxLength={3000} onChange={e=>draft.edit('note',e.target.value)}/></label><button className="secondary" disabled={props.busy||working||!object(s?.data||{}).completedAt||String(d.reviewDate)>dateAt(new Date().toISOString(),props.profile.timezone)} onClick={()=>run('done')}>Отметить повторение</button><details><summary>Перенести это повторение</summary><fieldset className="meal-fields" disabled={props.busy||working}><label>Новая дата повторения<input type="date" value={draft.values.date} onChange={e=>draft.edit('date',e.target.value)}/></label><button className="secondary" onClick={()=>run('move')}>Сохранить перенос повторения</button></fieldset></details></>}{error&&<p className="message" role="alert">{error}</p>}</li>;
}
