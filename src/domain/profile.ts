// Imported at runtime by the owner's backend only. The browser uses type imports.
const defaults={
  timezone:'Asia/Novosibirsk',studyTimezone:'Europe/Moscow',reserveMinutes:60,
  work:{days:[1,2,3,4,5],window:{start:'13:00',end:'22:00'},lunch:{start:'14:00',end:'15:00'},availableMinutes:450,dinnerCountsInsideDay:true,remote:true},
  sleep:{normal:{start:'01:00',end:'09:00'},afterLateSeminar:{start:'01:30',end:'09:30'},lateSeminarEnd:'01:00',windDownMinutes:30},
  meals:{breakfast:{start:'09:30',end:'10:00'},breakfastAfterLateSeminar:{start:'10:00',end:'10:30'},dinner:{start:'20:00',end:'20:30'},people:2,mealsPerDay:3,weeklyBudgetRub:5000,currency:'RUB',weekdayCookingMinutes:30,notTooFatty:true,excludedRaw:['яблоки','персики','груши'],excludedAllForms:['тыква','кабачки'],cookedFruitAllowed:true,equipment:['плита','духовка','микроволновка','морозилка'],repeatDays:3,priceMode:'average'},
  activity:{window:{start:'11:00',end:'11:30'},shower:{start:'11:30',end:'11:50'},kinds:['танцы','йога'],intensity:'moderate'},
  family:{window:{start:'22:00',end:'23:00'},minutes:60,onlineSeminarException:{start:'22:10',end:'23:30'}},
  study:{group:2,onlineSeminars:true,replayStartsMsk:['18:10'],replayFromMsk:'19:40',notesMinutes:10,splitReplay:true,replayBefore:'13:00'},
  household:{shoppingMinutes:60,cleaningMinutes:90,laundryActiveMinutes:[10,15,15],saturdayFreeMinutes:180,sundayPrepMinutes:180,weeklyReviewMinutes:30},
  olympiads:{priorities:['Продуктовый менеджмент в цифровом бизнесе','Управление цифровым продуктом и инноватика','Искусственный интеллект'],preparationBlockMinutes:[45,60],level:'beginner'},
  investing:{sessionsPerWeek:2,lessonMinutes:25,repeatDays:[1,3,7],repeatMinutes:5,minimumScore:80,level:'beginner'},
  notifications:{taskMinutesBefore:10,homeworkMinutesBefore:[4320,1440,180],attemptMinutesBefore:[1440,60],quietWithSleep:true},
  balanceAreas:['Карьера','Финансы','Здоровье и энергия','Семья и отношения','Друзья и окружение','Личностный рост и обучение','Отдых и впечатления','Дом и качество жизни'],
};
export type Profile=typeof defaults;
export function makeDefaultProfile():Profile{return structuredClone(defaults);}

function copyShape(value:unknown,shape:unknown,path:string):unknown{
  if(typeof shape==='number'){
    if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>1000000)throw Error('Недопустимое число: '+path);
    return value;
  }
  if(typeof shape==='boolean'){if(typeof value!=='boolean')throw Error('Нужен логический параметр: '+path);return value;}
  if(typeof shape==='string'){
    if(typeof value!=='string'||value.length>500)throw Error('Недопустимая строка: '+path);
    if(/^\d{2}:\d{2}$/.test(shape)&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))throw Error('Недопустимое время: '+path);
    return value;
  }
  if(Array.isArray(shape)){
    if(!Array.isArray(value)||value.length>32)throw Error('Недопустимый список: '+path);
    return value.map((v,i)=>copyShape(v,shape[0],path+'.'+i));
  }
  if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error('Недопустимый объект: '+path);
  const descriptors=Object.getOwnPropertyDescriptors(value),schema=shape as Record<string,unknown>;
  if(Object.keys(descriptors).some(k=>!Object.hasOwn(schema,k))||Object.keys(schema).some(k=>!descriptors[k]||!Object.hasOwn(descriptors[k],'value')))throw Error('Недопустимые поля: '+path);
  return Object.fromEntries(Object.entries(schema).map(([k,s])=>[k,copyShape(descriptors[k].value,s,path+'.'+k)]));
}
export function validateProfile(input:unknown):Profile{
  const p=copyShape(input,defaults,'profile') as Profile;
  for(const timezone of [p.timezone,p.studyTimezone]){try{new Intl.DateTimeFormat('ru',{timeZone:timezone});}catch{throw Error('Неизвестный часовой пояс');}}
  if(p.reserveMinutes>p.work.availableMinutes||p.work.days.some(d=>d<1||d>7)||new Set(p.work.days).size!==p.work.days.length)throw Error('Недопустимая рабочая доступность');
  if(p.meals.currency!=='RUB'||p.meals.people<1||p.meals.people>10||p.investing.minimumScore>100||!p.balanceAreas.length)throw Error('Недопустимые настройки');
  return p;
}
