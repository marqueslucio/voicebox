import React from 'react';
import ReactDOM from 'react-dom/client';
import App from '@/App';
import '@/i18n';
// Import CSS from app directory using alias so Tailwind can scan the source files
import '@/index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
