import {it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
it('готовит только локальную БД и не заменяет приглашение после создания владельца',async()=>{
  const persist=await mkdtemp(path.join(tmpdir(),'tracker-setup-test-'));
  const execute=(args:string[])=>spawnSync(process.execPath,args,{encoding:'utf8',env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
  try{
    const first=execute(['scripts/setup-local.mjs','--persist-to',persist]);expect(first.status,first.stderr).toBe(0);expect(/^([\w-]{43})$/m.test(first.stdout)).toBe(true);
    const owner=execute(['node_modules/wrangler/bin/wrangler.js','d1','execute','DB','--local','--persist-to',persist,'--command',"INSERT INTO owners(id,user_id,recovery_hash) VALUES('test-owner','test-user','test-hash')",'--json']);expect(owner.status,owner.stderr).toBe(0);
    const again=execute(['scripts/setup-local.mjs','--persist-to',persist]);expect(again.status,again.stderr).toBe(0);expect(again.stdout).toContain('Владелец уже создан');expect(/^([\w-]{43})$/m.test(again.stdout)).toBe(false);
  }finally{await rm(persist,{recursive:true,force:true});}
},30000);
