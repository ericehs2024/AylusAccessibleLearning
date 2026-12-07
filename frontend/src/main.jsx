import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import './index.css'
import { AuthProvider } from './context/AuthContext.jsx'
import { AdminProvider } from './context/AdminContext.jsx'
import { FeedbackProvider } from './context/FeedbackContext.jsx'
import { ToastProvider } from './components/Toast.jsx'
import { initClarity } from './utils/clarity.js'

initClarity()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <AdminProvider>
          <FeedbackProvider>
            <ToastProvider>
              <App />
            </ToastProvider>
          </FeedbackProvider>
        </AdminProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
)
