import {defineConfig} from '@playwright/test';
import base from './playwright.config';
export default defineConfig({...base,testIgnore:[],testMatch:'planning.spec.ts',use:{...base.use,actionTimeout:10000}});
