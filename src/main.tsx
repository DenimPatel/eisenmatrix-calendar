import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { openNewTaskFromHash } from './pwa/newTaskShortcut';
import './styles/index.css';

// Consume the PWA "New task" shortcut (?new=1) before first render: a child
// effect (ReminderRuntime) strips the whole hash query on mount, which would
// otherwise swallow the param before App's own effect could read it.
openNewTaskFromHash();

const rootElement =
  document.getElementById('root') ?? document.body.appendChild(document.createElement('div'));

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
