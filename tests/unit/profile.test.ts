import {describe,it,expect} from 'vitest';
import {makeDefaultProfile,validateProfile} from '../../src/domain/profile';

describe('утверждённый профиль',()=>{
  it('сохраняет доступность и резерв независимо от номинального рабочего дня',()=>{
    const p=makeDefaultProfile();expect(p.reserveMinutes).toBe(60);expect(p.work.availableMinutes).toBe(450);
    expect(p.work.availableMinutes-p.reserveMinutes).toBe(390);expect(p.work.days).toEqual([1,2,3,4,5]);
  });
  it('хранит оба часовых пояса, утренний режим и московские пороги отдельно',()=>{
    const p=makeDefaultProfile();expect(p.timezone).toBe('Asia/Novosibirsk');expect(p.studyTimezone).toBe('Europe/Moscow');
    expect(p.study.group).toBe(2);expect(p.sleep.normal).toEqual({start:'01:00',end:'09:00'});
    expect(p.sleep.afterLateSeminar).toEqual({start:'01:30',end:'09:30'});
    expect(p.study.replayFromMsk).toBe('19:40');expect(p.study.replayStartsMsk).toEqual(['18:10']);
    expect(p.activity.window).toEqual({start:'11:00',end:'11:30'});
  });
  it('не теряет ограничения питания, выходных и повторов обучения',()=>{
    const p=makeDefaultProfile();expect(p.meals.weeklyBudgetRub).toBe(5000);expect(p.meals.people).toBe(2);
    expect(p.meals.excludedAllForms).toEqual(['тыква','кабачки']);expect(p.household.saturdayFreeMinutes).toBe(180);
    expect(p.investing.repeatDays).toEqual([1,3,7]);expect(p.investing.minimumScore).toBe(80);
  });
  it('отвергает неизвестный пояс и отрицательную длительность',()=>{
    expect(()=>validateProfile({...makeDefaultProfile(),timezone:'Nowhere/Invalid'})).toThrow();
    expect(()=>validateProfile({...makeDefaultProfile(),reserveMinutes:-1})).toThrow();
  });
  it('сохраняет строки как данные и не разделяет изменяемые значения между профилями',()=>{
    const p=makeDefaultProfile();p.balanceAreas[0]='globalThis.profileInjected = true';
    const q=validateProfile(p);expect(q.balanceAreas[0]).toBe(p.balanceAreas[0]);
    expect((globalThis as Record<string,unknown>).profileInjected).toBeUndefined();
    expect(makeDefaultProfile().balanceAreas[0]).toBe('Карьера');
  });
});
