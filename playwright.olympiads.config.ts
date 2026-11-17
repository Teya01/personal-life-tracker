import {defineConfig} from '@playwright/test';
import base from './playwright.config';
export default defineConfig({...base,testIgnore:[],testMatch:'olympiads.spec.ts',use:{...base.use,actionTimeout:10000}});
