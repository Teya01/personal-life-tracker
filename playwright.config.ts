import {defineConfig} from '@playwright/test';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
process.env.TRACKER_E2E_STATE_DIR??=path.resolve('.local/e2e/'+randomUUID());
mkdirSync(process.env.TRACKER_E2E_STATE_DIR,{recursive:true});
export default defineConfig({
  testDir:'tests/e2e',testIgnore:['accessibility.spec.ts','planning.spec.ts','olympiads.spec.ts','meals.spec.ts','learning.spec.ts','export.spec.ts'],workers:1,timeout:90000,expect:{timeout:15000},
  globalSetup:'./tests/e2e/setup.ts',
  use:{locale:'ru-RU',browserName:'chromium',baseURL:'http://localhost:5173',viewport:{width:1280,height:900},trace:'off'},
  webServer:{command:'npm run dev',url:'http://localhost:5173',reuseExistingServer:false,timeout:60000,env:{TRACKER_LOCAL_STATE_DIR:process.env.TRACKER_E2E_STATE_DIR,WRANGLER_SEND_METRICS:'false'}},
});
