import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// GitHub Pages 배포 시 저장소 이름으로 바꾸세요. 예: '/fourcut-diary-bot/'
export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
  plugins: [react()],
  optimizeDeps: { exclude: ['onnxruntime-web'] },
})
