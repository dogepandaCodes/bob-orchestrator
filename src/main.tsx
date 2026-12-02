import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import AppErrorBoundary from './components/AppErrorBoundary'
import { watchHotUpdates } from './lib/devReload'
import './index.css'

// Development: a hot update that hangs, or one that leaves the app half
// updated, reloads the page instead of leaving it blank.
watchHotUpdates()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>,
)
