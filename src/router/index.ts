import { createRouter, createWebHashHistory } from 'vue-router'

/** Tauri 自定义协议下没有服务端路由，使用 hash 模式最稳。 */
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/papers' },
    { path: '/papers', name: 'papers', component: () => import('../views/PapersView.vue') },
    { path: '/papers/:paperId/cut', name: 'cut', component: () => import('../views/CutView.vue') },
    { path: '/library', name: 'library', component: () => import('../views/BankView.vue') },
    { path: '/compose', name: 'compose', component: () => import('../views/ComposeView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/papers' }
  ]
})
