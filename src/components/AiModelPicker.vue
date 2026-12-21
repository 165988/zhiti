<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Check, ChevronDown, Settings2 } from 'lucide-vue-next'
import { toast } from '../composables/toast'
import { aiCredentialMask, aiModelLabel, selectAiModel, state, ui } from '../store'
import { resolveSelection, selectionOptions } from '../ai'
import type { AiSelectionOption } from '../ai'

/**
 * 顶栏模型选择器：显示当前默认模型，下拉按服务商分组切换。
 * 与 DSH 的模型选择器语义一致：选中的模型成为新任务的默认值；
 * 未配置密钥的服务商仍然可选，但用圆点标出状态，点击后到设置弹窗补密钥。
 */

const open = ref(false)
const root = ref<HTMLElement | null>(null)

const options = computed(() => selectionOptions(state.settings.ai))
const current = computed(() => resolveSelection(state.settings.ai))

interface OptionGroup {
  provider: string
  providerName: string
  configured: boolean
  options: AiSelectionOption[]
}

const grouped = computed<OptionGroup[]>(() => {
  const groups: OptionGroup[] = []
  for (const option of options.value) {
    let group = groups.find((item) => item.provider === option.provider)
    if (!group) {
      group = {
        provider: option.provider,
        providerName: option.providerName,
        configured: !!aiCredentialMask(option.provider),
        options: []
      }
      groups.push(group)
    }
    group.options.push(option)
  }
  return groups
})

function isCurrent(option: AiSelectionOption): boolean {
  return current.value?.provider.id === option.provider && current.value?.model.id === option.model
}

async function choose(option: AiSelectionOption): Promise<void> {
  open.value = false
  if (isCurrent(option)) return
  const configured = !!aiCredentialMask(option.provider)
  try {
    await selectAiModel({ provider: option.provider, model: option.model })
    if (configured) toast(`已切换到 ${option.model}${option.vision ? '（识图）' : ''}`, 'success', 2400)
    else toast('该服务商未配置密钥，请到设置中补充。', 'warning', 4200)
  } catch (error) {
    toast('切换模型失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  }
}

function manage(): void {
  open.value = false
  ui.settingsOpen = true
}

function onDocumentPointerDown(event: MouseEvent): void {
  if (!root.value) return
  if (!root.value.contains(event.target as Node)) open.value = false
}

onMounted(() => document.addEventListener('mousedown', onDocumentPointerDown))
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocumentPointerDown))
</script>

<template>
  <div ref="root" class="model-picker">
    <button
      class="btn btn-ghost btn-sm picker-trigger"
      :title="current ? `${current.provider.displayName} · ${current.model.id}` : '尚未选择模型'"
      @click="open = !open"
    >
      <span class="picker-label">{{ aiModelLabel() }}</span>
      <span class="status-dot" :class="current ? 'ok' : 'missing'" />
      <ChevronDown :size="13" />
    </button>

    <div v-if="open" class="picker-pop">
      <div v-for="group in grouped" :key="group.provider" class="picker-group">
        <div class="group-label">
          <span>{{ group.providerName }}</span>
          <span v-if="!group.configured" class="group-warning">未配置密钥</span>
        </div>
        <button
          v-for="option in group.options"
          :key="option.model"
          class="pick-row"
          :class="{ active: isCurrent(option) }"
          :title="option.model"
          @click="choose(option)"
        >
          <span class="pick-text">
            <span class="pick-model">{{ option.modelName }}</span>
            <span v-if="option.modelName !== option.model" class="pick-id">{{ option.model }}</span>
          </span>
          <span v-if="option.vision" class="badge badge-teal">识图</span>
          <Check v-if="isCurrent(option)" :size="13" class="pick-check" />
        </button>
      </div>

      <div v-if="!options.length" class="pick-empty">请先在设置中添加服务商。</div>

      <button class="pick-manage" @click="manage"><Settings2 :size="13" /> 管理模型与密钥…</button>
    </div>
  </div>
</template>

<style scoped>
.model-picker {
  position: relative;
}
.picker-trigger {
  max-width: 220px;
}
.picker-label {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.status-dot.ok {
  background: var(--success);
}
.status-dot.missing {
  background: #cbd2e0;
}
.picker-pop {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  width: 300px;
  max-height: 60vh;
  overflow: auto;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 11px;
  box-shadow: 0 12px 32px rgba(20, 24, 45, 0.14);
  padding: 6px;
  z-index: 60;
}
.picker-group + .picker-group {
  border-top: 1px solid var(--border);
  margin-top: 4px;
  padding-top: 4px;
}
.group-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 3px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-3);
  letter-spacing: 0.2px;
}
.group-warning {
  color: var(--warning);
  font-weight: 500;
}
.pick-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border: 0;
  background: transparent;
  border-radius: 7px;
  text-align: left;
  font-size: 12.5px;
  color: var(--text-2);
}
.pick-row:hover {
  background: var(--surface-2);
}
.pick-row.active {
  background: var(--accent-soft);
  color: var(--accent-dark);
}
.pick-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.pick-model {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pick-id {
  font-family: ui-monospace, monospace;
  font-size: 10.5px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pick-check {
  flex-shrink: 0;
  color: var(--accent);
}
.pick-empty {
  padding: 14px 10px;
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.6;
}
.pick-manage {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 6px;
  padding: 7px;
  border: 1px dashed var(--border);
  background: transparent;
  border-radius: 8px;
  font-size: 12px;
  color: var(--text-2);
}
.pick-manage:hover {
  border-color: var(--accent);
  color: var(--accent-dark);
}
</style>
