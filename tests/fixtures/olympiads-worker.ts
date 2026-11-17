import worker,{OwnerService as AppOwner} from '../../worker/index';
import {OlympiadService} from '../../worker/olympiad-source';
import {catalog} from '../../src/features/olympiads/catalog';
export class OwnerService extends AppOwner{
 private source:OlympiadService|undefined;
 async resetSourceThrottle(){await this.ctx.storage.put('olympiads:lastAttempt',0);}
 protected olympiads(){return this.source??=new OlympiadService(this.env.DB,this.ctx.storage,{...catalog,directions:catalog.directions.map(d=>({...d,specification:{...d.specification,sha256:'b7b7fc75ab3cebe6d16bc137aa81f43dd0f2a01d5d90061966a2fed20cd0829d'}}))});}
}
export default worker;
