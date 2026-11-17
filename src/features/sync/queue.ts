import type {Mutation} from '../../domain/contracts';
import type {LocalDatabase} from './db';
// The outbox is the durable source of pending work, never a window-memory array.
export class OfflineQueue{
  constructor(private db:LocalDatabase){}
  enqueue(op:Mutation):Promise<void>{return this.db.enqueue(op);}
  async first(){return (await this.db.read()).pending[0]||null;}
  acknowledge(opId:string,revision:number){return this.db.acknowledge(opId,revision);}
}
