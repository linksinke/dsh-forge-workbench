import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from '@/app/App'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import '@/styles/global.css'

const root = document.getElementById('root')
if (!root) {
  throw new Error('缺少 #root 挂载点')
}

// 渲染工作台
createRoot(root).render(
  <StrictMode>
    <ErrorBoundary scope="工作台"><App /></ErrorBoundary>
  </StrictMode>,
)
