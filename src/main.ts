import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { isTauri } from '@tauri-apps/api/core'
import App from './App.vue'
import BootFailure from './components/BootFailure.vue'
import UnsupportedEnvironment from './components/UnsupportedEnvironment.vue'
import { router } from './router'
import { toast } from './composables/toast'
// woff2-only 版本：WebView2 不需要 ttf/woff 副本，安装包少打包约 700KB 字体
import './assets/katex.woff2.min.css'
// mhchem 由各 KaTeX 使用方（mathText/layout/MathNodeView）自行注册，避免启动即加载 katex JS
import './styles/index.css'

// 应用只支持桌面端：存储、系统对话框与原始文件都依赖 Tauri。
if (!isTauri()) {
  createApp(UnsupportedEnvironment).mount('#app')
} else {
  const app = createApp(App)
  app.use(createPinia())
  app.use(router)

  // 路由懒加载失败时不要让界面停在纯白页，给出可操作的提示。
  router.onError((error) => {
    console.error('[router]', error)
    toast('页面资源加载失败，请重启应用或清理缓存后重试', 'error', 6200)
  })

  router
    .isReady()
    .then(() => app.mount('#app'))
    .catch((error: unknown) => {
      console.error('[boot] 路由初始化失败', error)
      createApp(BootFailure, { detail: String(error) }).mount('#app')
    })
}
