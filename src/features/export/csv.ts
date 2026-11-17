import type {Entity} from '../../domain/contracts';
import {object} from '../planner/persistence';
// Text prefixes protect the initial opening; use JSON for lossless re-import.
export function csvCell(value:unknown){const s=String(value??''),safe=/^[\s\u0000-\u0020\ufeff]*[=+\-@＝＋－＠]/u.test(s)||/^[\t\r\n]/.test(s)?"'"+s:s;return '"'+safe.replaceAll('"','""')+'"';}
export function exportCsv(entities:Entity[]):string{
 const rows=[['ID','Раздел','Название','Статус','Длительность, мин.','Срок','Данные']];
 for(const e of entities.filter(e=>!e.deleted)){const d=object(e.data);rows.push([e.id,e.kind,String(d.title??d.name??d.label??''),String(d.state??d.status??''),String(d.minutes??''),String(d.deadline??''),JSON.stringify(e.data)]);}
 return '\ufeff'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
