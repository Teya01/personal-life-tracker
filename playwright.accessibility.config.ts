import {defineConfig} from '@playwright/test';
import base from './playwright.config';
export default defineConfig({...base,testIgnore:[],testMatch:'accessibility.spec.ts',timeout:180000,use:{...base.use,actionTimeout:10000}});
