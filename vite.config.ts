// 这里设置本地工作台的启动地址和打包方式。若要指定开发端口，可在 server 中添加 port。
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: './',
  // 运行 npm run dev 时直接使用本机 IPv4 地址，避免 localhost 指向无法连接的 IPv6 地址。
  server: { host: '127.0.0.1' },
})
