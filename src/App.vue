<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { listen } from '@tauri-apps/api/event'
import { ArrowLeft, FilePlus2, Layers, Library, ListChecks, Search, Settings } from 'lucide-vue-next'
import ToastHost from './components/ToastHost.vue'
import CommandPalette from './components/CommandPalette.vue'
import ShortcutsDialog from './components/ShortcutsDialog.vue'
import AiModelPicker from './components/AiModelPicker.vue'
import SettingsDialog from './components/settings/SettingsDialog.vue'
import OnboardingDialog from './components/OnboardingDialog.vue'
import { initStore, PENDING_ANSWER_FLAG, refreshStore, state, ui } from './store'
import { useComposeStore } from './stores/compose'
import { usePaperRegionStore } from './stores/paperRegions'
import { composeTotalScore } from './utils/compose'
import { repository } from './services/repository'
import { changeDataDir, getStorageState, migrateData } from './utils/storage'
import { toast } from './composables/toast'
import { subjectName } from './utils/label'
import { isTypingTarget } from './utils/dom'
import logoUrl from './assets/logo.png'

const route = useRoute()
const router = useRouter()
const composeStore = useComposeStore()
const paperRegionStore = usePaperRegionStore()
const bootError = ref('')
const bootStatus = ref('正在加载本地题库…')
const onboardingOpen = ref(false)
let unlistenMcp: (() => void) | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null

/** agent 通过 MCP 写入后刷新题库；连续写入合并成一次刷新 */
function scheduleRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    void refreshStore().catch(() => {})
  }, 300)
}

const navItems: { path: string; label: string; icon: typeof FilePlus2 }[] = [
  { path: '/papers', label: '试卷库', icon: FilePlus2 },
  { path: '/library', label: '题库', icon: Library },
  { path: '/compose', label: '组卷', icon: Layers }
]

const activePaper = computed(() => state.papers.find((paper) => paper.id === ui.activePaperId))

const topbar = computed<{ title: string; subtitle: string }>(() => {
  const path = route.path
  if (path.startsWith('/papers/')) {
    return {
      title: activePaper.value?.title || '题目切割',
      subtitle: activePaper.value
        ? `${subjectName(activePaper.value.subject)} · ${activePaper.value.grade} · 共 ${activePaper.value.page_count} 页 · 已切割 ${state.questions.filter((q) => q.paper_id === activePaper.value!.id).length} 题`
        : '请先导入一份 PDF、Word 或图片试卷'
    }
  }
  if (path === '/library') {
    return {
      title: '题库',
      subtitle: `共 ${state.questions.length} 道题 · 来自 ${state.papers.length} 份试卷 · 覆盖 ${new Set(state.questions.flatMap((q) => q.knowledge)).size} 个知识点`
    }
  }
  if (path === '/compose') {
    const active = composeStore.activePaper
    return {
      title: '组卷',
      subtitle: active
        ? `${active.title || '未命名组卷'} · 共 ${active.items.length} 题 · 总分 ${composeTotalScore(active)} 分 · 共 ${composeStore.papers.length} 份草稿`
        : '按分卷、大题与分值组装试卷，导出 PDF / Word'
    }
  }
  return { title: '试卷库', subtitle: `共 ${state.papers.length} 份试卷 · 导入试卷后即可开始切割` }
})

function isActive(path: string): boolean {
  if (path === '/papers') return route.path === '/papers' || route.path.startsWith('/papers/')
  return route.path === path
}

function go(path: string): void {
  // 已进入切题页后，从其它页面点回「试卷库」直接回到切题页
  if (path === '/papers' && ui.cutViewActive && ui.activePaperId) {
    void router.push(`/papers/${ui.activePaperId}/cut`)
    return
  }
  void router.push(path)
}

/** 显式回到试卷库列表（logo / 切题页返回按钮） */
function backToPapers(): void {
  ui.cutViewActive = false
  void router.push('/papers')
}

/** 取消选择：退出选择模式并清空已选题目，选择块随之关闭 */
function toggleSelectMode(): void {
  if (ui.selectMode) {
    ui.selectMode = false
    ui.exportIds = []
  } else {
    ui.selectMode = true
  }
}

function badgeFor(path: string): number | string | null {
  if (path === '/library') return state.questions.length || null
  if (path === '/papers') return state.papers.length || null
  if (path === '/compose') return composeStore.papers.length || null
  return null
}

function onKeydown(event: KeyboardEvent): void {
  const modifier = event.ctrlKey || event.metaKey
  if (modifier && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    ui.paletteOpen = !ui.paletteOpen
    return
  }
  if (modifier && event.key === ',') {
    event.preventDefault()
    ui.settingsOpen = !ui.settingsOpen
    return
  }
  if (event.key === 'Escape') {
    if (ui.paletteOpen) {
      ui.paletteOpen = false
      return
    }
    if (ui.settingsOpen) {
      ui.settingsOpen = false
      return
    }
    if (ui.helpOpen) {
      ui.helpOpen = false
      return
    }
  }
  if (event.key === '?' && !isTypingTarget(event.target)) {
    event.preventDefault()
    ui.helpOpen = true
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  try {
    unlistenMcp = await listen('mcp:changed', scheduleRefresh)
  } catch {
    unlistenMcp = null
  }
  try {
    let storage = await getStorageState()
    // 首次启动不再弹窗询问，直接以默认目录作为数据目录（静默写入配置，便于后续在设置中切换时迁移数据）
    if (!storage.configured) storage = await changeDataDir(storage.defaultDir)
    if (storage.needsMigration) {
      bootStatus.value = '正在升级数据格式，请勿关闭应用…'
      const report = await migrateData()
      if (report.migrated && report.papers + report.questions > 0) {
        const skipped = report.skipped.length ? `，${report.skipped.length} 条记录已跳过` : ''
        toast(
          `数据格式已升级：${report.papers} 份试卷、${report.questions} 道题、${report.media} 张图片${skipped}`,
          report.skipped.length ? 'warning' : 'success',
          6000
        )
      }
      bootStatus.value = '正在加载本地题库…'
    }
    await initStore()
    void paperRegionStore.load()
    if (!ui.activePaperId) ui.activePaperId = state.papers[0]?.id ?? null
    if (!(await repository.getSetting<boolean>('onboarding.done'))) onboardingOpen.value = true
    if (sessionStorage.getItem(PENDING_ANSWER_FLAG) && !ui.pendingAnswers.length) {
      sessionStorage.removeItem(PENDING_ANSWER_FLAG)
      toast('答案区域信息已丢失（页面刷新或数据重置），请回到「题目切割」重新框选', 'warning', 6000)
    }
    if (route.path === '/') void router.replace('/papers')
  } catch (error) {
    bootError.value = (error as Error).message || '数据库初始化失败'
    toast('本地数据库初始化失败：' + bootError.value, 'error')
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  unlistenMcp?.()
  unlistenMcp = null
  if (refreshTimer) clearTimeout(refreshTimer)
})
</script>

<template>
  <div v-if="!state.ready" class="boot-screen">
    <img class="brand-mark" :src="logoUrl" alt="知题" style="width: 46px; height: 46px" />
    <div>
      <div style="font-size: 16px; font-weight: 650">知题 · AI 智能题库</div>
      <div class="hint" style="margin-top: 4px">{{ bootError || bootStatus }}</div>
    </div>
  </div>

  <div v-else class="app-shell">
    <aside class="sidebar">
      <div class="sidebar-brand" title="返回试卷库" @click="backToPapers">
        <img class="brand-mark" :src="logoUrl" alt="知题" style="width: 30px; height: 30px" />
        <div>
          <div class="brand-name">知题</div>
          <div class="brand-sub">AI 智能题库</div>
        </div>
      </div>

      <div class="nav-section-label">工作台</div>
      <nav>
        <button
          v-for="item in navItems"
          :key="item.path"
          class="nav-item"
          :class="{ active: isActive(item.path) }"
          @click="go(item.path)"
        >
          <component :is="item.icon" :size="17" />
          <span>{{ item.label }}</span>
          <span v-if="badgeFor(item.path)" class="nav-badge">{{ badgeFor(item.path) }}</span>
        </button>
      </nav>

      <div class="sidebar-footer">
        <button
          class="nav-item"
          :class="{ active: ui.settingsOpen }"
          title="设置（Ctrl+,）"
          @click="ui.settingsOpen = true"
        >
          <Settings :size="17" />
          <span>设置</span>
        </button>
      </div>
    </aside>

    <div class="main-area">
      <header class="topbar">
        <div class="topbar-main">
          <div class="topbar-title">{{ topbar.title }}</div>
          <div class="topbar-sub">{{ topbar.subtitle }}</div>
        </div>
        <div class="topbar-actions">
          <AiModelPicker />
          <button class="btn btn-ghost btn-sm" title="搜索与跳转（Ctrl+K）" @click="ui.paletteOpen = true">
            <Search :size="14" />
            <span>搜索</span>
            <span class="kbd">Ctrl K</span>
          </button>
          <button
            v-if="route.path.startsWith('/papers/')"
            class="btn btn-sm btn-select"
            title="返回试卷库"
            @click="backToPapers"
          >
            <ArrowLeft :size="14" /> 返回
          </button>
          <button
            v-if="route.path === '/library'"
            class="btn btn-sm"
            :class="ui.selectMode ? 'btn-select-cancel' : 'btn-select'"
            :title="ui.selectMode ? '退出选择模式' : '选择要导出的题目'"
            @click="toggleSelectMode"
          >
            <ListChecks :size="14" /> {{ ui.selectMode ? '取消选择' : '选择题目' }}
          </button>
        </div>
      </header>

      <RouterView />
    </div>
  </div>

  <CommandPalette />
  <ShortcutsDialog />
  <SettingsDialog />
  <OnboardingDialog v-if="onboardingOpen" @done="onboardingOpen = false" />
  <ToastHost />
</template>

<style scoped>
.boot-screen {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  color: var(--zt-label-secondary);
}
.sidebar-brand {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 2px 8px 14px;
  cursor: pointer;
}
.sidebar-brand:hover .brand-name {
  color: var(--accent);
}
.brand-name {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--zt-label-primary);
}
.brand-sub {
  font-size: 10.5px;
  color: var(--zt-label-tertiary);
  margin-top: 1px;
}
.topbar-main {
  min-width: 0;
}
/* 选择题目：黑底白字；取消选择：白底描边 */
.btn-select {
  background: #111827;
  box-shadow: none;
  color: #fff;
}
.btn-select:hover:not(:disabled) {
  background: #000;
}
.btn-select-cancel {
  background: #fff;
  color: var(--zt-label-primary);
}
.btn-select-cancel:hover:not(:disabled) {
  background: #fff;
}
</style>
