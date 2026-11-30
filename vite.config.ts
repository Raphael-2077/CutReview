// 开发时启动本地工作台，构建时把 React 页面打包到 dist 目录。
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({ plugins: [react()], base: './' })
