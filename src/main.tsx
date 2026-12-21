import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { applyTheme, loadTheme } from './lib/theme';

applyTheme(loadTheme());

createRoot(document.getElementById('root')!).render(<App />);
