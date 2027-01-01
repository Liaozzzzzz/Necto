import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from '@/App';
import { AppPreferencesProvider, applyPreferences, loadPreferences } from '@/preferences';
import '@/styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Necto root element is missing');

// Apply the stored theme before first paint so the shell does not flash the
// default palette on launch.
const initialPreferences = loadPreferences();
applyPreferences(initialPreferences);

createRoot(root).render(
  <StrictMode>
    <AppPreferencesProvider initial={initialPreferences}>
      <App />
    </AppPreferencesProvider>
  </StrictMode>,
);
