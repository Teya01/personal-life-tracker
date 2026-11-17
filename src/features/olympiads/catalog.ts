import raw from '../../../content/olympiads/catalog.json' with {type:'json'};
export type SourceLink={label:string;url:string};
export type Direction={id:string;name:string;category:string;organizer:string;priority:boolean;level:string;durationMinutes:number;multiDay:boolean;hardStop:string|null;finishAfterWindow:boolean;windows:{start:string;end:string}[];format:string;specification:{url:string;sha256:string;bytes:number};demo:SourceLink;communities:SourceLink[];additional:SourceLink[];courseUrl:string;pathway:{id:string;title:string;goal:string;minutes:number}[]};
export type Catalog={version:number;season:string;checkedAt:string;timezone:string;timetableUrl:string;materialsUrl:string;checklistUrl:string;directions:Direction[]};
export const catalog:Catalog=raw;
export const directionFingerprint=(d:Direction)=>JSON.stringify([d.windows,d.durationMinutes,d.hardStop,d.finishAfterWindow,d.specification.sha256]);
export const freshCatalog=(c:Catalog,now:string)=>{const age=Date.parse(now)-Date.parse(c.checkedAt);return Number.isFinite(age)&&age>=-300000&&age<=86400000;};
