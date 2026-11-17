import {expect,type Page} from '@playwright/test';
export async function navigate(page:Page,label:string){
 await expect(page.getByRole('navigation',{name:'Разделы',exact:true})).toBeVisible();
 const picker=page.getByRole('combobox',{name:'Раздел трекера',exact:true});
 if(await picker.isVisible())await picker.selectOption({label});
 else await page.getByRole('navigation',{name:'Разделы',exact:true}).getByRole('button',{name:label,exact:true}).click();
}
