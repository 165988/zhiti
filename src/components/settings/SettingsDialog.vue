<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Database, Info, Plug, Sparkles, X } from 'lucide-vue-next'
import AiModelsSection from './AiModelsSection.vue'
import DataSection from './sections/DataSection.vue'
import McpSection from './sections/McpSection.vue'
import AboutSection from './sections/AboutSection.vue'
import { ui } from '../../store'
import { isTopOverlay, popOverlay, pushOverlay } from '../../utils/dom'

/**
 * 设置弹窗：全屏遮罩 + 824×800 面板，左侧分区导航、右侧内容各自滚动。
 * 结构对齐 DeepSeek Harness 的 SettingsRoot（title/header + nav/options 网格）。
 */

type SectionKey = 'models' | 'data' | 'mcp' | 'about'

const sections: { key: SectionKey; label: string; icon: typeof Sparkles }[] = [
  { key: 'models', label: '模型', icon: Sparkles },
  { key: 'data', label: '本地数据', icon: Database },
  { key: 'mcp', label: 'MCP 使用说明', icon: Plug },
  { key: 'about', label: '关于', icon: Info }
]

const active = ref<SectionKey>(ui.settingsSection)
const panelRef = ref<HTMLElement>()
const router = useRouter()
const token = Symbol('settings')
let restoreTarget: HTMLElement | null = null
let previousOverflow = ''

function close(): void {
  ui.settingsOpen = false
}

/** 清空题库后回到试卷库（原设置页的行为：回到导入视图） */
function onDataCleared(): void {
  close()
  void router.push('/papers')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !isTopOverlay(token)) return
  event.stopPropagation()
  close()
}

function lockScroll(): void {
  previousOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
}

watch(
  () => ui.settingsOpen,
  async (open) => {
    if (open) {
      active.value = ui.settingsSection
      restoreTarget = document.activeElement as HTMLElement | null
      lockScroll()
      pushOverlay(token)
      document.addEventListener('keydown', onKeydown, true)
      await nextTick()
      panelRef.value?.focus()
      return
    }
    document.removeEventListener('keydown', onKeydown, true)
    popOverlay(token)
    document.body.style.overflow = previousOverflow
    restoreTarget?.focus?.()
    restoreTarget = null
  },
  { immediate: true }
)

onMounted(() => {
  if (ui.settingsOpen) active.value = ui.settingsSection
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true)
  popOverlay(token)
})
</script>

<template>
  <teleport to="body">
    <div v-if="ui.settingsOpen" class="settings-overlay">
      <div class="settings-mask" @mousedown.self="close" />
      <div ref="panelRef" class="settings-panel" role="dialog" aria-modal="true" aria-label="设置" tabindex="-1">
        <div class="settings-nav-title">设置</div>

        <div class="settings-header">
          <div class="settings-actions">
            <button class="settings-close" type="button" aria-label="关闭设置" @click="close"><X :size="16" /></button>
          </div>
        </div>

        <nav class="settings-nav">
          <div class="settings-nav-list">
            <button
              v-for="section in sections"
              :key="section.key"
              class="nav-cell"
              :class="{ active: active === section.key }"
              type="button"
              @click="active = section.key"
            >
              <component :is="section.icon" :size="16" class="nav-icon" />
              <span class="nav-label">{{ section.label }}</span>
            </button>
          </div>
        </nav>

        <div class="settings-options">
          <AiModelsSection v-if="active === 'models'" />
          <DataSection v-else-if="active === 'data'" @cleared="onDataCleared" />
          <McpSection v-else-if="active === 'mcp'" />
          <AboutSection v-else />
        </div>
      </div>
    </div>
  </teleport>
</template>

<style scoped>
.settings-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
}

.settings-mask {
  position: absolute;
  inset: 0;
  background: var(--zt-mask-1);
  backdrop-filter: var(--zt-mask-blur);
}

.settings-panel {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: 212px minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  grid-template-areas:
    'title header'
    'nav options';
  width: min(824px, calc(100vw - 48px));
  height: min(800px, calc(100vh - 48px));
  border-radius: var(--zt-radius-panel);
  overflow: hidden;
  background: var(--zt-bg-layer-2);
  box-shadow: var(--zt-shadow-prominent);
}

.settings-panel:focus {
  outline: none;
}

.settings-nav-title {
  grid-area: title;
  padding: 22px 12px 8px 24px;
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
  color: var(--zt-label-primary);
}

.settings-header {
  grid-area: header;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  height: 54px;
  padding: 20px 14px 8px 10px;
}

.settings-actions {
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-left: auto;
}

.settings-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--zt-radius-sm);
  background: transparent;
  color: var(--zt-label-primary);
  transition: background var(--zt-transition-fast);
}

.settings-close:hover {
  background: var(--zt-interactive-bg-hover);
}

.settings-nav {
  grid-area: nav;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 10px 12px 0;
}

.settings-nav-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 0;
  overflow-y: auto;
}

.nav-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 9px 16px 9px 12px;
  border: 0;
  border-radius: var(--zt-radius-md);
  background: transparent;
  color: var(--zt-label-primary);
  text-align: left;
  font-size: 14px;
  line-height: 22px;
  font-weight: 400;
  transition: background var(--zt-transition-fast);
}

.nav-cell:hover {
  background: var(--zt-interactive-bg-hover);
}

.nav-cell.active {
  background: var(--zt-sidebar-nav-item-active);
}

.nav-icon {
  display: flex;
  flex: none;
  color: var(--zt-label-secondary);
}

.nav-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.settings-options {
  grid-area: options;
  min-width: 0;
  min-height: 0;
  padding: 0 24px 24px;
  overflow-y: auto;
}

/* 窄窗口：面板铺满，导航转为横向可滚动条 */
@media (max-width: 767px) {
  .settings-panel {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-rows: auto auto minmax(0, 1fr);
    grid-template-areas:
      'title header'
      'nav nav'
      'options options';
    width: 100%;
    height: 100%;
    border-radius: 0;
  }

  .settings-nav-title {
    padding: 22px 0 0 16px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .settings-header {
    height: auto;
    padding: 20px 16px 0 10px;
  }

  .settings-nav {
    padding: 0;
  }

  .settings-nav-list {
    flex-direction: row;
    gap: 4px;
    padding: 12px 16px 14px;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior: none;
    scrollbar-width: none;
  }

  .settings-nav-list::-webkit-scrollbar {
    display: none;
  }

  .nav-cell {
    flex: 1 0 auto;
    justify-content: center;
    min-width: 108px;
    padding: 0 14px;
  }

  .nav-label {
    flex: none;
  }

  .settings-options {
    padding: 0 16px 24px;
  }
}
</style>
