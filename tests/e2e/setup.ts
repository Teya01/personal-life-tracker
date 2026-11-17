import {spawnSync} from 'node:child_process';
export default function setup(){
  const state=process.env.TRACKER_E2E_STATE_DIR;if(!state)throw Error('Missing isolated test state');
  const r=spawnSync(process.execPath,['scripts/setup-local.mjs','--persist-to',state],{encoding:'utf8',env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
  if(r.status!==0)throw Error('Local bootstrap command failed: '+r.stderr);
  const invitation=/^([\w-]{43})$/m.exec(r.stdout)?.[1];if(!invitation)throw Error('One-use test invitation was not created');
  // The test invitation stays in process memory, never a fixture file or log.
  process.env.TRACKER_TEST_INVITATION=invitation;
}
