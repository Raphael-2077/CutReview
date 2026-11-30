// 浏览器从这里载入页面；界面布局在 App.tsx，全局字体和底色在 index.css 中调整。
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'

createRoot(document.getElementById('root')!).render(<App />)
