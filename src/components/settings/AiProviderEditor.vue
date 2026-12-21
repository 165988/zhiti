<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue'
import { ChevronRight, Eye, EyeOff, GripVertical, Loader2, Plus, RefreshCw, Search, Trash2 } from 'lucide-vue-next'
import AppModal from '../AppModal.vue'
import { toast } from '../../composables/toast'
import { aiCredentialMask, aiKeyFor, saveAiProvider, security } from '../../store'
import {
  PROTOCOL_CHOICES,
  addableCatalogProviders,
  apiKeyIssue,
  cloneModels,
  credentialRefFor,
  discoverModels,
  modelInputFromId,
  providerFromCatalog,
  providerIssues,
  sanitizeApiKey,
  testConnection
} from '../../ai'
import type { AiCatalogProvider } from '../../ai/catalog'
import type { AiCredentialChange, AiModel, AiProviderConfig, AiRoute } from '../../ai/types'

const props = defineProps<{
  mode: 'add' | 'edit'
  initial: AiProviderConfig
  existingIds: readonly string[]
}>()

const emit = defineEmits<{ close: []; saved: []; delete: [] }>()

const draft = reactive<AiProviderConfig>({
  id: props.initial.id,
  displayName: props.initial.displayName,
  api: props.initial.api,
  baseURL: props.initial.baseURL,
  credentialRef: props.initial.credentialRef,
  models: cloneModels(props.initial.models)
})

/** 新增模式的两种来源：采用内置目录，或自己声明一个模型 API。 */
const addMode = ref<'catalog' | 'custom'>('catalog')
const catalogChoices = computed<AiCatalogProvider[]>(() => addableCatalogProviders(props.existingIds))
const chosenCatalogId = ref('')

function applyCatalog(id: string): void {
  chosenCatalogId.value = id
  if (!id) return
  const entry = catalogChoices.value.find((item) => item.id === id)
  if (!entry) return
  const provider = providerFromCatalog(entry.id)
  draft.id = provider.id
  draft.displayName = provider.displayName
  draft.api = provider.api
  draft.baseURL = provider.baseURL
  // 内置目录只提供端点与协议：模型目录留空，等用户探测或手动添加
  draft.models = []
  testModelId.value = ''
}

function switchMode(mode: 'catalog' | 'custom'): void {
  if (addMode.value === mode) return
  addMode.value = mode
  chosenCatalogId.value = ''
  draft.id = ''
  draft.displayName = ''
  draft.baseURL = ''
  draft.models = []
  keyDraft.value = ''
  keyTouched.value = false
  keyRemoving.value = false
  discoveryOpen.value = false
  testResult.value = null
}

/** 已保存密钥的掩码预览；编辑已有服务商时才可能出现。 */
const savedMask = computed(() => (props.mode === 'edit' ? aiCredentialMask(props.initial.id) : null))
const keyDraft = ref('')
const keyRemoving = ref(false)
const showKey = ref(false)
/** 用户是否已经开始输入新密钥；没开始时输入框展示已保存密钥的掩码。 */
const keyTouched = ref(false)

const keyWarning = computed(() => {
  const value = sanitizeApiKey(keyDraft.value)
  return value ? apiKeyIssue(value) : null
})

/** 本次保存对凭据的动作：输入了新密钥 → 替换；点了清除 → 删除；否则保留。 */
const credentialChange = computed<AiCredentialChange>(() => {
  const value = sanitizeApiKey(keyDraft.value)
  if (value) return { kind: 'set', value }
  if (keyRemoving.value) return { kind: 'remove' }
  return { kind: 'keep' }
})

/** 输入框展示值：没改动时显示已保存密钥的掩码；开始输入后显示用户输入的内容。 */
const keyDisplayValue = computed(() => {
  if (keyRemoving.value) return ''
  if (!keyTouched.value && savedMask.value) return savedMask.value
  return keyDraft.value
})

/** 已保存的密钥永远以掩码显示；只有正在输入的新密钥才能点眼睛查看。 */
const keyInputType = computed(() =>
  savedMask.value && !keyTouched.value ? 'text' : showKey.value ? 'text' : 'password'
)

const keyStatusText = computed(() => {
  if (keyRemoving.value) return '保存后删除密钥。'
  if (keyDraft.value) return savedMask.value ? '保存后覆盖原密钥。' : '保存后保存在本机。'
  if (savedMask.value) {
    return security.keyStorage === 'plain' ? '已保存（未加密）。' : '已保存，无法查看完整密钥。'
  }
  return '未填写。'
})

function onKeyFocus(): void {
  if (!savedMask.value || keyTouched.value) return
  keyTouched.value = true
  keyDraft.value = ''
  showKey.value = false
}

function onKeyInput(event: Event): void {
  keyTouched.value = true
  keyDraft.value = (event.target as HTMLInputElement).value
  keyRemoving.value = false
  if (!keyDraft.value) showKey.value = false
}

function onKeyBlur(): void {
  // 点进输入框但什么都没填：恢复显示掩码，避免看起来像没填过
  if (!keyTouched.value || keyDraft.value || keyRemoving.value) return
  keyTouched.value = false
}

function stageRemoveKey(): void {
  keyDraft.value = ''
  keyTouched.value = false
  keyRemoving.value = true
}

function undoRemoveKey(): void {
  keyRemoving.value = false
  keyTouched.value = false
  keyDraft.value = ''
}

/** 探测/测试用的密钥：草稿优先，其次已保存的密钥（只用于出站请求，不回填输入框）。 */
function draftKey(): string {
  if (keyDraft.value) return sanitizeApiKey(keyDraft.value)
  if (keyRemoving.value) return ''
  return props.mode === 'edit' ? aiKeyFor(props.initial.id) : ''
}

// ---------- 模型列表 ----------

const listRef = ref<HTMLElement | null>(null)
/** 展开态按行序号记录：编辑模型 ID 时不会因为 key 变化而重建输入框。 */
const expanded = reactive<Record<number, boolean>>({})

async function addModel(): Promise<void> {
  draft.models.push({ id: '', name: '', input: ['text'] })
  await nextTick()
  const inputs = listRef.value?.querySelectorAll<HTMLInputElement>('.model-id')
  inputs?.[inputs.length - 1]?.focus()
}

function removeModel(index: number): void {
  draft.models.splice(index, 1)
  delete expanded[index]
}

const dragIndex = ref<number | null>(null)
/** 只有按住手柄时才允许拖动，避免影响输入框里选中文字。 */
const dragEnabled = ref(false)

function onRowDragStart(index: number): void {
  dragIndex.value = index
}

function onRowDrop(index: number): void {
  const from = dragIndex.value
  dragIndex.value = null
  dragEnabled.value = false
  if (from === null || from === index) return
  const [moved] = draft.models.splice(from, 1)
  draft.models.splice(index, 0, moved)
}

function onRowDragEnd(): void {
  dragIndex.value = null
  dragEnabled.value = false
}

function toggleInput(model: AiModel, modality: 'text' | 'image', checked: boolean): void {
  const next = new Set(model.input)
  if (checked) next.add(modality)
  else next.delete(modality)
  if (!next.size) {
    toast('至少保留一种输入类型。', 'warning')
    return
  }
  model.input = (['text', 'image'] as const).filter((item) => next.has(item))
}

// ---------- 获取可用模型 ----------

const discoveryOpen = ref(false)
const discovery = reactive({
  loading: false,
  error: '',
  query: '',
  candidates: [] as AiModel[],
  checked: [] as string[]
})

const filteredCandidates = computed(() => {
  const keyword = discovery.query.trim().toLowerCase()
  const rows = keyword
    ? discovery.candidates.filter(
        (model) => model.id.toLowerCase().includes(keyword) || model.name.toLowerCase().includes(keyword)
      )
    : discovery.candidates
  return rows
})

async function openDiscovery(): Promise<void> {
  discoveryOpen.value = true
  discovery.loading = true
  discovery.error = ''
  discovery.query = ''
  try {
    const models = await discoverModels({
      provider: draft.id || undefined,
      api: draft.api,
      baseURL: draft.baseURL,
      apiKey: draftKey() || undefined
    })
    discovery.candidates = models
    discovery.checked = models.map((model) => model.id).filter((id) => draft.models.some((item) => item.id === id))
    if (!models.length) discovery.error = '服务商未返回模型，请手动添加模型 ID'
  } catch (error) {
    discovery.candidates = []
    discovery.checked = []
    discovery.error = (error as Error).message || '获取模型列表失败'
  } finally {
    discovery.loading = false
  }
}

function toggleCandidate(id: string): void {
  discovery.checked = discovery.checked.includes(id)
    ? discovery.checked.filter((item) => item !== id)
    : [...discovery.checked, id]
}

/**
 * 采用勾选结果：
 * - 接口未列出的已配置模型保持不变；
 * - 勾选的保留/追加（已有条目沿用原来的容量与模态）；
 * - 取消勾选的移除。保存前不落盘。
 */
function applyDiscovery(): void {
  const listed = new Set(discovery.candidates.map((model) => model.id))
  const checked = new Set(discovery.checked)
  const next: AiModel[] = []
  for (const existing of draft.models) {
    if (!listed.has(existing.id)) next.push(existing)
    else if (checked.has(existing.id)) next.push(existing)
  }
  for (const candidate of discovery.candidates) {
    if (!checked.has(candidate.id)) continue
    if (next.some((model) => model.id === candidate.id)) continue
    next.push({ ...candidate, input: candidate.input.length ? candidate.input : modelInputFromId(candidate.id) })
  }
  if (!next.length) {
    toast('至少保留一个模型。', 'warning')
    return
  }
  draft.models = next
  for (const key of Object.keys(expanded)) delete expanded[Number(key)]
  discoveryOpen.value = false
}

// ---------- 测试连接 ----------

const testing = ref(false)
const testableModels = computed(() => draft.models.filter((model) => model.id.trim()))
const testModelId = ref(props.initial.models[0]?.id ?? '')
const testResult = ref<{ ok: boolean; text: string } | null>(null)
const testModel = computed(
  () => testableModels.value.find((model) => model.id === testModelId.value) ?? testableModels.value[0]
)

async function runTest(): Promise<void> {
  const model = testModel.value
  if (!model) {
    toast('请先填写模型 ID。', 'warning')
    return
  }
  const key = draftKey()
  if (!key) {
    toast('请先填写 API 密钥。', 'warning')
    return
  }
  if (keyWarning.value) {
    testResult.value = { ok: false, text: keyWarning.value }
    return
  }
  const route: AiRoute = {
    provider: draft.id || 'draft',
    displayName: draft.displayName || draft.id || '草稿',
    api: draft.api,
    baseURL: draft.baseURL,
    model: model.id,
    input: [...model.input],
    apiKey: key,
    temperature: 0.2
  }
  testing.value = true
  testResult.value = null
  try {
    const result = await testConnection(route)
    testResult.value = {
      ok: true,
      text:
        result.modelCount !== null
          ? `连接成功 · ${result.latencyMs} ms · ${result.modelCount} 个模型`
          : `连接成功 · ${result.latencyMs} ms`
    }
  } catch (error) {
    testResult.value = { ok: false, text: (error as Error).message || '连接失败' }
  } finally {
    testing.value = false
  }
}

// ---------- 保存 ----------

const saving = ref(false)
const showIssues = ref(false)
const protocolLabel = computed(() => PROTOCOL_CHOICES.find((choice) => choice.id === draft.api)?.label ?? 'OpenAI 兼容')

const issues = computed(() => {
  const id = draft.id.trim()
  const provider: AiProviderConfig = {
    id: id || '0',
    displayName: draft.displayName,
    api: draft.api,
    baseURL: draft.baseURL,
    credentialRef: credentialRefFor(id || '0'),
    models: draft.models
  }
  return providerIssues(provider)
})

async function save(): Promise<void> {
  const id = draft.id.trim()
  if (props.mode === 'add' && props.existingIds.includes(id)) {
    toast(`服务商代号「${id}」已存在。`, 'warning', 5200)
    return
  }
  // 数字输入清空后会变成空串：保存前剔除无效容量，避免误报校验错误
  const models = draft.models.map((model) => {
    const cleaned: AiModel = {
      id: model.id.trim(),
      name: model.name.trim() || model.id.trim(),
      input: [...model.input]
    }
    if (typeof model.contextWindow === 'number' && Number.isInteger(model.contextWindow) && model.contextWindow > 0) {
      cleaned.contextWindow = model.contextWindow
    }
    if (typeof model.maxTokens === 'number' && Number.isInteger(model.maxTokens) && model.maxTokens > 0) {
      cleaned.maxTokens = model.maxTokens
    }
    return cleaned
  })
  const provider: AiProviderConfig = {
    id,
    displayName: draft.displayName.trim(),
    api: draft.api,
    baseURL: draft.baseURL.trim(),
    credentialRef: credentialRefFor(id),
    models
  }
  showIssues.value = true
  const problem = providerIssues(provider)[0]
  if (problem) {
    toast(problem, 'warning', 5600)
    return
  }
  if (keyWarning.value) {
    toast(keyWarning.value, 'warning', 5600)
    return
  }
  saving.value = true
  try {
    await saveAiProvider(provider, credentialChange.value)
    toast('已保存', 'success')
    emit('saved')
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error', 5600)
  } finally {
    saving.value = false
  }
}

const title = computed(() =>
  props.mode === 'add' ? '添加模型提供商' : `编辑 ${props.initial.displayName || props.initial.id}`
)
const description = computed(() =>
  props.mode === 'add' ? '选择内置服务商，或填写自己的接口地址。' : '服务商代号创建后不可更改。'
)
</script>

<template>
  <AppModal :title="title" :width="720" :z-index="1100" @close="emit('close')">
    <template #description>{{ description }}</template>

    <div class="editor">
      <div v-if="mode === 'add'" class="field">
        <label class="label">添加方式</label>
        <div class="segmented" style="width: 100%">
          <button
            :class="{ active: addMode === 'catalog' }"
            :disabled="!catalogChoices.length"
            @click="switchMode('catalog')"
          >
            内置服务商
          </button>
          <button :class="{ active: addMode === 'custom' }" @click="switchMode('custom')">自定义接口</button>
        </div>
      </div>

      <div v-if="mode === 'add' && addMode === 'catalog'" class="field">
        <label class="label">服务商</label>
        <select
          :value="chosenCatalogId"
          class="select"
          @change="applyCatalog(($event.target as HTMLSelectElement).value)"
        >
          <option value="">选择内置服务商…</option>
          <option v-for="entry in catalogChoices" :key="entry.id" :value="entry.id">
            {{ entry.displayName }}（{{ entry.id }}）
          </option>
        </select>
        <div class="hint" style="margin-top: 4px">模型需点「获取可用模型」或手动添加。</div>
      </div>

      <template v-if="mode === 'edit' || addMode === 'custom' || chosenCatalogId">
        <div class="field-row">
          <div class="field">
            <label class="label">服务商代号</label>
            <input
              v-model="draft.id"
              class="input mono"
              :disabled="mode === 'edit'"
              placeholder="例如 my-gateway"
              spellcheck="false"
            />
            <div class="hint" style="margin-top: 4px">创建后不可修改。</div>
          </div>
          <div class="field">
            <label class="label">显示名称</label>
            <input v-model="draft.displayName" class="input" placeholder="例如 学校网关" spellcheck="false" />
          </div>
        </div>

        <div class="field-row">
          <div class="field">
            <label class="label">接口地址</label>
            <input
              v-model="draft.baseURL"
              class="input mono"
              placeholder="https://gateway.example.com/v1"
              spellcheck="false"
            />
            <div class="hint" style="margin-top: 4px">
              只需填到根地址，路径会自动补全；需以 https 开头（本机服务除外）。
            </div>
          </div>
          <div class="field">
            <label class="label">接口类型</label>
            <div class="protocol-chip">{{ protocolLabel }}</div>
          </div>
        </div>

        <div class="field">
          <label class="label">API 密钥</label>
          <div class="key-box">
            <input
              :value="keyDisplayValue"
              class="input mono"
              :type="keyInputType"
              spellcheck="false"
              @focus="onKeyFocus"
              @input="onKeyInput"
              @blur="onKeyBlur"
            />
            <button
              v-if="keyTouched && keyDraft"
              class="key-toggle"
              :title="showKey ? '隐藏密钥' : '显示密钥'"
              @click="showKey = !showKey"
            >
              <EyeOff v-if="showKey" :size="15" />
              <Eye v-else :size="15" />
            </button>
          </div>
          <div v-if="keyWarning" class="hint" style="color: var(--zt-state-error); margin-top: 6px">
            {{ keyWarning }}
          </div>
          <div class="key-status" :class="{ warning: security.keyStorage === 'plain' }">{{ keyStatusText }}</div>
          <div v-if="savedMask && !keyDraft && !keyRemoving" class="key-actions">
            <button class="btn btn-ghost btn-sm" @click="stageRemoveKey">清除已保存的密钥</button>
          </div>
          <div v-else-if="keyRemoving" class="key-actions">
            <button class="btn btn-ghost btn-sm" @click="undoRemoveKey">撤销删除</button>
          </div>
        </div>

        <div class="field">
          <div class="label-row">
            <label class="label">模型目录</label>
            <button class="btn btn-ghost btn-sm" :disabled="discovery.loading" @click="openDiscovery">
              <Loader2 v-if="discovery.loading" :size="12" class="spin" />
              <RefreshCw v-else :size="12" /> 获取可用模型
            </button>
          </div>

          <div ref="listRef" class="model-list">
            <div
              v-for="(model, index) in draft.models"
              :key="index"
              class="model-row"
              :class="{ dragging: dragIndex === index }"
              :draggable="dragEnabled"
              @dragstart="onRowDragStart(index)"
              @dragover.prevent
              @drop.prevent="onRowDrop(index)"
              @dragend="onRowDragEnd"
            >
              <div
                class="drag-handle"
                title="拖动调整顺序"
                @mousedown="dragEnabled = true"
                @mouseup="dragEnabled = false"
              >
                <GripVertical :size="15" />
              </div>
              <input v-model="model.id" class="input mono model-id" placeholder="模型 ID" spellcheck="false" />
              <input v-model="model.name" class="input model-name" placeholder="显示名称" spellcheck="false" />
              <button
                class="btn btn-ghost btn-icon"
                :title="expanded[index] ? '收起选项' : '展开选项'"
                @click="expanded[index] = !expanded[index]"
              >
                <ChevronRight :size="14" :class="{ open: expanded[index] }" />
              </button>
              <button class="btn btn-ghost btn-icon" title="删除模型" @click="removeModel(index)">
                <Trash2 :size="14" />
              </button>
              <div v-if="expanded[index]" class="model-options">
                <label class="mini-field">
                  上下文长度
                  <input v-model.number="model.contextWindow" type="number" min="1" class="input" placeholder="可选" />
                </label>
                <label class="mini-field">
                  最大输出
                  <input v-model.number="model.maxTokens" type="number" min="1" class="input" placeholder="可选" />
                </label>
                <div class="mini-field">
                  输入类型
                  <div class="modality-row">
                    <label class="check">
                      <input
                        type="checkbox"
                        :checked="model.input.includes('text')"
                        @change="toggleInput(model, 'text', ($event.target as HTMLInputElement).checked)"
                      />
                      文本
                    </label>
                    <label class="check">
                      <input
                        type="checkbox"
                        :checked="model.input.includes('image')"
                        @change="toggleInput(model, 'image', ($event.target as HTMLInputElement).checked)"
                      />
                      图片
                    </label>
                  </div>
                  <div class="hint">识别题目需勾选「图片」。</div>
                </div>
              </div>
            </div>
          </div>

          <button class="btn btn-sm add-model" @click="addModel"><Plus :size="13" /> 添加模型</button>
          <div v-if="!draft.models.length" class="hint">还没有模型。</div>
        </div>

        <div v-if="discoveryOpen" class="discovery">
          <div class="discovery-head">
            <strong>可用模型</strong>
            <button class="btn btn-ghost btn-sm" @click="discoveryOpen = false">收起</button>
          </div>
          <div class="hint" style="margin-top: 2px">「识图」为推断结果，可在选项中修改。</div>
          <div v-if="discovery.loading" class="hint"><Loader2 :size="12" class="spin" /> 正在获取…</div>
          <div v-else-if="discovery.error" class="hint" style="color: var(--zt-state-error)">{{ discovery.error }}</div>
          <template v-else>
            <div class="discovery-search">
              <Search :size="13" />
              <input v-model="discovery.query" class="input" placeholder="搜索模型" spellcheck="false" />
            </div>
            <div class="candidate-list">
              <label v-for="candidate in filteredCandidates" :key="candidate.id" class="candidate">
                <input
                  type="checkbox"
                  :checked="discovery.checked.includes(candidate.id)"
                  @change="toggleCandidate(candidate.id)"
                />
                <span class="mono">{{ candidate.id }}</span>
                <span v-if="candidate.input.includes('image')" class="badge badge-teal">识图</span>
              </label>
              <div v-if="!filteredCandidates.length" class="hint">没有匹配的模型。</div>
            </div>
            <div class="discovery-actions">
              <span class="hint">已选 {{ discovery.checked.length }} 个</span>
              <button class="btn btn-sm btn-primary" @click="applyDiscovery">更新列表</button>
            </div>
          </template>
        </div>

        <div class="test-row">
          <select v-if="testableModels.length" v-model="testModelId" class="select" style="max-width: 240px">
            <option v-for="model in testableModels" :key="model.id" :value="model.id">{{ model.id }}</option>
          </select>
          <button class="btn btn-sm" :disabled="testing" @click="runTest">
            <Loader2 v-if="testing" :size="13" class="spin" />
            <RefreshCw v-else :size="13" /> 测试连接
          </button>
          <span v-if="testResult" class="test-result" :class="testResult.ok ? 'ok' : 'err'">{{ testResult.text }}</span>
        </div>

        <div v-if="showIssues && issues.length" class="issues">
          <div v-for="issue in issues" :key="issue">{{ issue }}</div>
        </div>
      </template>
    </div>

    <template #actions>
      <button v-if="mode === 'edit'" class="btn btn-danger btn-sm" style="margin-right: auto" @click="emit('delete')">
        <Trash2 :size="13" /> 删除提供商
      </button>
      <button class="btn" :disabled="saving" @click="emit('close')">取消</button>
      <button class="btn btn-primary" :disabled="saving" @click="save">
        <Loader2 v-if="saving" :size="14" class="spin" />
        保存
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 62vh;
  overflow: auto;
  padding-right: 2px;
}
.field-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.mono {
  font-family: var(--zt-font-code);
  font-size: 12.5px;
}
.protocol-chip {
  padding: 8px 11px;
  border: var(--zt-hairline) solid var(--zt-border-l3);
  background: var(--zt-bg-module-platform);
  border-radius: var(--zt-radius-sm);
  font-size: 12.5px;
  color: var(--zt-label-secondary);
}
.key-box {
  position: relative;
}
.key-box .input {
  padding-right: 36px;
}
.key-toggle {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  border: 0;
  background: transparent;
  color: var(--text-3);
  padding: 4px;
  border-radius: 5px;
  display: grid;
  place-items: center;
}
.key-toggle:hover {
  background: var(--zt-interactive-bg-hover);
}
.key-status {
  margin-top: 5px;
  font-size: 12px;
  color: var(--text-3);
}
.key-status.warning {
  color: var(--warning);
}
.key-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
.label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.model-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 2px;
}
.model-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: var(--zt-hairline) solid var(--zt-border-l3);
  border-radius: var(--zt-radius-md);
  background: var(--zt-bg-layer-2);
  flex-wrap: wrap;
}
.model-row.dragging {
  opacity: 0.5;
}
.drag-handle {
  display: flex;
  align-items: center;
  cursor: grab;
  color: var(--zt-label-tertiary);
}
.drag-handle:active {
  cursor: grabbing;
}
.model-id {
  flex: 1 1 160px;
  min-width: 0;
}
.model-name {
  flex: 1 1 160px;
  min-width: 0;
}
.model-options {
  flex-basis: 100%;
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 4px 6px 2px 24px;
}
.mini-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-3);
}
.mini-field .input {
  width: 130px;
}
.modality-row {
  display: flex;
  gap: 10px;
  padding-top: 6px;
}
.check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-2);
}
.add-model {
  margin-top: 8px;
}
.btn-icon.open {
  transform: rotate(90deg);
}
.discovery {
  margin-top: 6px;
  border: var(--zt-hairline) solid var(--zt-border-l3);
  border-radius: var(--zt-radius-md);
  background: var(--zt-bg-layer-2);
  padding: 10px 12px;
}
.discovery-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.discovery-search {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 8px 0;
  color: var(--text-3);
}
.candidate-list {
  max-height: 180px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.candidate {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  padding: 2px 0;
}
.discovery-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 8px;
}
.test-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 4px;
  flex-wrap: wrap;
}
.test-result {
  font-size: 12px;
  line-height: 1.5;
}
.test-result.ok {
  color: var(--success);
}
.test-result.err {
  color: var(--zt-state-error);
}
.issues {
  margin-top: 6px;
  font-size: 12px;
  color: var(--zt-state-warn-label);
  line-height: 1.6;
}
.spin {
  animation: spin 0.8s linear infinite;
}
</style>
