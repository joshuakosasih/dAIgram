import React from 'react'
import ReactDOM from 'react-dom/client'
import Root from './Root.tsx'
import '@excalidraw/excalidraw/index.css'

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element not found');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
)