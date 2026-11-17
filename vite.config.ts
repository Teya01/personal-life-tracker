import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {cloudflare} from '@cloudflare/vite-plugin';
export default defineConfig({plugins:[react(),cloudflare({...(process.env.TRACKER_DEPLOY_CONFIG?{configPath:process.env.TRACKER_DEPLOY_CONFIG}:{}),remoteBindings:false,persistState:{path:process.env.TRACKER_LOCAL_STATE_DIR||'.wrangler/state/v3'}})],server:{host:'localhost',port:5173,strictPort:true}});
