export const sections=[['today','Сегодня'],['week','Неделя'],['balance','Баланс'],['tasks','Задачи'],['schedule','Расписание'],['study','Учёба'],['olympiads','Олимпиады'],['meals','Питание и дом'],['activity','Активность'],['learning','Инвестиции'],['notifications','Уведомления'],['rhythm','Мой ритм']] as const;
export type Section=typeof sections[number][0];
export function Navigation({current,onSelect}:{current:Section;onSelect:(section:Section)=>void}){
 const groups=[['Мой день',sections.slice(0,5)],['Забота и развитие',sections.slice(5,10)],['Настройки',sections.slice(10)]] as const;
 const button=([key,label]:typeof sections[number])=><button type="button" key={key} aria-current={current===key?'page':undefined} onClick={()=>onSelect(key)}><span>{label}</span><span className="nav-marker" aria-hidden="true">↗</span></button>;
 return <nav id="section-navigation" tabIndex={-1} className="navigation" aria-label="Разделы"><div className="daily-shortcuts">{sections.slice(0,3).map(button)}</div><label className="section-picker"><span>Все разделы</span><select aria-label="Раздел трекера" value={current} onChange={e=>onSelect(e.target.value as Section)}>{groups.map(([title,items])=><optgroup key={title} label={title}>{items.map(([key,label])=><option key={key} value={key}>{label}</option>)}</optgroup>)}</select></label></nav>;
}
