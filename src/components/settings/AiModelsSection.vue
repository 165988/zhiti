<script setup lang="ts">
import { computed, ref } from 'vue'
import { CircleAlert, Loader2, Pencil, Plus, Trash2 } from 'lucide-vue-next'
import AppModal from '../AppModal.vue'
import AiProviderEditor from './AiProviderEditor.vue'
import { toast } from '../../composables/toast'
import { aiCredentialMask, removeAiProvider, saveAiTemperature, security, selectAiModel, state } from '../../store'
import { cloneProvider, resolveSelection, selectionOptions } from '../../ai'
import type { AiCredentialState, AiProviderConfig } from '../../ai/types'

/**
 * 设置页「模型」区：提供商卡片 + 添加/编辑/删除 + 默认模型与温度。
 *
 * 对齐 DSH 的模型页结构：每一行是一位 provider（端点、模型数、密钥状态），
 * 添加流程在一张卡片里分「内置服务商 / 自定义模型 API」两种模式，
 * 保存前不会写入任何设置或凭据。
 */

const providers = computed(() => Object.values(state.settings.ai.providers))
const options = computed(() => selectionOptions(state.settings.ai))
const selected = computed(() => resolveSelection(state.settings.ai))
const selectedLacksVision = computed(() => !!selected.value && !selected.value.model.input.includes('image'))

/** 第一个可用的识图模型：模型不支持图片时给出「一键改用」的去处。 */
const visionAlternative = computed(() => {
  for (const provider of providers.value) {
    const model = provider.models.find((item) => item.input.includes('image'))
    if (model) return { provider, model }
  }
  return null
})

function useVisionModel(): void {
  const target = visionAlternative.value
  if (!target) return
  void selectAiModel({ provider: target.provider.id, model: target.model.id }).catch((error: unknown) => {
    toast('切换默认模型失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  })
}

const configuredCount = computed(() => providers.value.filter((provider) => !!aiCredentialMask(provider.id)).length)

/** 凭据状态只读取掩码，界面拿不到明文。 */
function credentialState(provider: AiProviderConfig): AiCredentialState {
  const masked = aiCredentialMask(provider.id)
  return masked ? { configured: true, masked } : { configured: false }
}

const storageText = computed(() => {
  if (security.keyStorage === 'keyring') return '已加密保存在本机'
  if (security.keyStorage === 'plain') return '未加密保存在本机'
  if (security.keyStorage === 'none') return '未保存密钥'
  return '读取中…'
})

// ---------- 默认模型 ----------

const selectedValue = computed({
  get: () => {
    const selection = state.settings.ai.defaultModel
    return selection ? `${selection.provider}::${selection.model}` : ''
  },
  set: (value: string) => {
    const index = value.indexOf('::')
    if (index < 0) return
    const provider = value.slice(0, index)
    const model = value.slice(index + 2)
    void selectAiModel({ provider, model }).catch((error: unknown) => {
      toast('切换默认模型失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
    })
  }
})

const temperature = ref(state.settings.ai.temperature)

async function commitTemperature(): Promise<void> {
  try {
    await saveAiTemperature(temperature.value)
  } catch (error) {
    toast('保存温度失败：' + ((error as Error).message || '未知错误'), 'error', 4200)
  }
}

// ---------- 编辑器与删除 ----------

const editor = ref<{ mode: 'add' | 'edit'; initial: AiProviderConfig } | null>(null)
const deleting = ref<AiProviderConfig | null>(null)
const removing = ref(false)

function openAdd(): void {
  editor.value = {
    mode: 'add',
    initial: { id: '', displayName: '', api: 'openai-completions', baseURL: '', credentialRef: '', models: [] }
  }
}

function openEdit(provider: AiProviderConfig): void {
  editor.value = { mode: 'edit', initial: cloneProvider(provider) }
}

function closeEditor(): void {
  editor.value = null
}

/** 编辑器里点「删除提供商」：先关编辑器，再弹确认，避免两层弹窗叠加。 */
function requestDeleteFromEditor(): void {
  const current = editor.value
  editor.value = null
  if (!current) return
  deleting.value = state.settings.ai.providers[current.initial.id] ?? null
}

async function confirmDelete(): Promise<void> {
  const provider = deleting.value
  if (!provider) return
  removing.value = true
  try {
    await removeAiProvider(provider.id)
    deleting.value = null
    toast(`已删除「${provider.displayName}」`, 'success', 3600)
  } catch (error) {
    toast('删除失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    removing.value = false
  }
}
</script>

<template>
  <div class="models-section">
    <div class="hint section-intro">用于答案生成、知识点推荐、题目理解与图片识别。密钥仅保存在本机。</div>

    <div class="default-row">
      <div class="field" style="flex: 1; min-width: 240px">
        <label class="label">默认模型</label>
        <select v-model="selectedValue" class="select" :disabled="!options.length">
          <option value="" disabled>{{ options.length ? '选择模型' : '请先添加服务商' }}</option>
          <option
            v-for="option in options"
            :key="`${option.provider}::${option.model}`"
            :value="`${option.provider}::${option.model}`"
          >
            {{ option.providerName }} · {{ option.modelName }}{{ option.vision ? '（识图）' : '' }}
          </option>
        </select>
        <div class="hint" style="margin-top: 4px">新任务使用；识别题目需带「识图」标记。</div>
      </div>
      <div class="field" style="width: 210px">
        <label class="label">温度 · {{ temperature.toFixed(2) }}</label>
        <input
          v-model.number="temperature"
          type="range"
          min="0"
          max="1"
          step="0.05"
          class="temperature"
          @change="commitTemperature"
        />
        <div class="hint" style="margin-top: 2px">越低越稳定，建议 0.2。</div>
      </div>
    </div>

    <div v-if="selectedLacksVision" class="vision-warning">
      <CircleAlert :size="14" />
      <span>当前模型不支持图片，题目识别会失败。</span>
      <button v-if="visionAlternative" class="btn btn-sm vision-switch" @click="useVisionModel">
        改用 {{ visionAlternative.model.id }}
      </button>
    </div>

    <div class="provider-list">
      <div v-for="provider in providers" :key="provider.id" class="provider-row">
        <span
          class="status-dot"
          :class="credentialState(provider).configured ? 'ok' : 'missing'"
          :title="credentialState(provider).configured ? '已配置密钥' : '未配置密钥'"
        />
        <div class="provider-main">
          <div class="provider-name">
            {{ provider.displayName }}
            <span class="provider-id">{{ provider.id }}</span>
          </div>
          <div class="provider-meta">
            <span class="mono">{{ provider.baseURL }}</span>
            <span class="sep">·</span>
            {{ provider.models.length }} 个模型
            <span class="sep">·</span>
            {{ credentialState(provider).configured ? `密钥 ${credentialState(provider).masked}` : '未配置密钥' }}
          </div>
        </div>
        <div class="provider-actions">
          <button class="btn btn-sm" @click="openEdit(provider)"><Pencil :size="13" /> 编辑</button>
          <button class="btn btn-ghost btn-icon" title="删除提供商" @click="deleting = provider">
            <Trash2 :size="14" />
          </button>
        </div>
      </div>

      <div v-if="!providers.length" class="provider-empty">还没有服务商。</div>
    </div>

    <div class="provider-footer">
      <button class="btn btn-sm" @click="openAdd"><Plus :size="13" /> 添加模型提供商</button>
      <span class="hint">{{ providers.length }} 个提供商 · {{ configuredCount }} 个已配置密钥</span>
    </div>

    <div class="hint storage-line">密钥状态：{{ storageText }}</div>

    <AiProviderEditor
      v-if="editor"
      :mode="editor.mode"
      :initial="editor.initial"
      :existing-ids="providers.map((provider) => provider.id)"
      @close="closeEditor"
      @saved="closeEditor"
      @delete="requestDeleteFromEditor"
    />

    <AppModal v-if="deleting" title="删除模型提供商？" :z-index="1100" @close="deleting = null">
      <template #description>默认模型会退回其他可用模型。</template>
      <div class="hint" style="line-height: 1.8">
        将删除「{{ deleting.displayName }}」及其 {{ deleting.models.length }} 个模型和密钥，不可恢复。
      </div>
      <template #actions>
        <button class="btn" :disabled="removing" @click="deleting = null">取消</button>
        <button class="btn btn-danger" :disabled="removing" @click="confirmDelete">
          <Loader2 v-if="removing" :size="14" class="spin" />
          {{ removing ? '正在删除…' : '确认删除' }}
        </button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.models-section {
  display: flex;
  flex-direction: column;
}
.section-intro {
  margin-bottom: 14px;
  line-height: 1.7;
}
.default-row {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
  align-items: flex-start;
  padding-bottom: 12px;
  border-bottom: var(--zt-hairline) solid var(--zt-border-l2);
}
.temperature {
  width: 100%;
  margin-top: 10px;
  accent-color: var(--zt-state-business-primary);
}
.vision-warning {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  padding: 9px 11px;
  border-radius: var(--zt-radius-sm);
  background: var(--zt-state-warn-tertiary);
  border: var(--zt-hairline) solid var(--zt-c-amber-500);
  color: var(--zt-state-warn-label);
  font-size: 12.5px;
  line-height: 1.6;
}
.vision-warning svg {
  flex-shrink: 0;
  margin-top: 2px;
}
.vision-switch {
  margin-left: auto;
  flex-shrink: 0;
  align-self: center;
}
.provider-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}
.provider-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: var(--zt-hairline) solid var(--zt-border-l3);
  border-radius: var(--zt-radius-md);
  background: var(--zt-bg-layer-2);
}
.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}
.status-dot.ok {
  background: var(--zt-state-success);
  box-shadow: 0 0 0 3px var(--zt-state-success-tertiary);
}
.status-dot.missing {
  background: var(--zt-c-neutral-300);
  box-shadow: 0 0 0 3px var(--zt-bg-module-platform);
}
.provider-main {
  flex: 1;
  min-width: 0;
}
.provider-name {
  font-size: 13px;
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--zt-label-primary);
}
.provider-id {
  font-family: var(--zt-font-code);
  font-size: 11px;
  font-weight: 500;
  color: var(--zt-label-tertiary);
  background: var(--zt-bg-module-platform);
  border: var(--zt-hairline) solid var(--zt-border-l3);
  padding: 0 6px;
  border-radius: 999px;
}
.provider-meta {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--zt-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.provider-meta .sep {
  margin: 0 4px;
}
.provider-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.provider-empty {
  padding: 16px;
  text-align: center;
  font-size: 12.5px;
  color: var(--zt-label-tertiary);
  border: var(--zt-hairline) dashed var(--zt-border-l4);
  border-radius: var(--zt-radius-md);
}
.provider-footer {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 10px;
}
.storage-line {
  margin-top: 8px;
}
.mono {
  font-family: var(--zt-font-code);
}
.spin {
  animation: spin 0.8s linear infinite;
}
</style>
