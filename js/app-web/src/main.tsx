// First, before any other module runs: an emailed code leaves the address bar and the history (CLAUDE.md §4.9).
import './routing/capture';
// Before the router, which it keeps Back from while a dialog asks.
import './routing/hold-back';
import '@fontsource-variable/inter';
import './styles/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { keepTypedText } from './ui/typed-text';
import { keepNumbersFromTheWheel } from './ui/wheel';

keepNumbersFromTheWheel(document);
keepTypedText(document);

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  );
}
