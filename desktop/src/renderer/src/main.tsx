import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

export function App() {
  return (
    <main>
      <h1>Mantegle</h1>
    </main>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
