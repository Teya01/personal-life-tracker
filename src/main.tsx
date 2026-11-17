import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './app/App';
import './styles/tokens.css';
import './styles/app.css';
import './styles/global.css';
import {preparePwa,watchPushPermission} from './features/notifications/pwa';
void preparePwa().catch(()=>{});watchPushPermission();
createRoot(document.getElementById('root')!).render(<StrictMode><App/></StrictMode>);
