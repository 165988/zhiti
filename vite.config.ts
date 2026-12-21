import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  base: './',
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      // 避免监听 cargo 正在写入的构建产物，以及编辑器/Agent 原子写入产生的临时目录，
      // 否则 Windows 上会因文件被锁定触发 EBUSY，导致 Vite 退出、桌面端只剩白屏。
      ignored: ['**/src-tauri/**', '**/*.tmpdir/**', '**/*.tmpdir', '**/*.tmp', '**/*.swp']
    }
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 1600
  }
})
