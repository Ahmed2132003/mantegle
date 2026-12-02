import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

export { App };

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
