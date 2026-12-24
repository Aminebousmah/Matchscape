import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/700.css';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './ui/App';

createRoot(document.getElementById('root')!).render(<App />);
