<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { ImagePlus, Loader2, Sparkles } from 'lucide-vue-next'
import AppModal from './AppModal.vue'
import { aiRoute } from '../store'
import { generateMathFigure, type AiFigureInsertPayload } from '../ai/figure'
import { svgToPngDataUrl } from '../utils/svgFigure'

const props = defineProps<{
  questionText: string
  subject?: string
  grade?: string
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'insert', payload: AiFigureInsertPayload): void
}>()

const route = computed(() => aiRoute())
const requirement = ref('')
const busy = ref(false)
const stage = ref('')
const error = ref('')
const result = ref<AiFigureInsertPayload | null>(null)
let disposed = false

onBeforeUnmount(() => {
  disposed = true
})

const presets = [
  {
    label: '线段图',
    text: '画一条线段图，按题目中的数量关系分段，并标出每一段的名称与数值'
  },
  {
    label: '数轴',
    text: '画一条数轴，标出原点、正方向、单位长度以及题目需要的刻度与点'
  },
  {
    label: '长方形 / 正方形',
    text: '画一个长方形（或正方形），按题目长度比例绘制，标出长和宽（或边长）并画直角标记'
  },
  {
    label: '条形统计图',
    text: '画一幅条形统计图，标出标题、横轴类别与纵轴刻度，直条高度与题目数据一致'
  },
  {
    label: '角的示意图',
    text: '画一个角，标出顶点、两条边和题目给出的度数，需要时加直角或角度弧线标记'
  }
]

function applyPreset(text: string): void {
  requirement.value = text
}

async function generate(): Promise<void> {
  if (busy.value) return
  error.value = ''
  const current = route.value
  if (!current) {
    error.value = '尚未配置 AI 模型：请先在「设置 → AI 模型」中添加服务商并填写密钥。'
    return
  }
  if (!requirement.value.trim() && !props.questionText.trim()) {
    error.value = '请填写作图要求（例如：画一个长 6 厘米、宽 4 厘米的长方形）。'
    return
  }
  busy.value = true
  stage.value = 'AI 正在绘制示意图…'
  result.value = null
  try {
    const output = await generateMathFigure(current, {
      questionText: props.questionText,
      requirement: requirement.value.trim(),
      subject: props.subject,
      grade: props.grade
    })
    if (disposed) return
    stage.value = '正在渲染高清图片…'
    const dataUrl = await svgToPngDataUrl(output)
    if (disposed) return
    result.value = { dataUrl, alt: output.alt, width: output.width, height: output.height }
  } catch (err) {
    if (!disposed) error.value = (err as Error).message || '生成失败，请稍后重试'
  } finally {
    if (!disposed) {
      busy.value = false
      stage.value = ''
    }
  }
}

function insert(): void {
  if (!result.value || busy.value) return
  emit('insert', result.value)
  emit('close')
}

function close(): void {
  emit('close')
}
</script>

<template>
  <AppModal title="AI 配图 · 数学示意图" :width="680" :z-index="1080" @close="close">
    <template #description> 用 AI 生成精确的 SVG 示意图并插入题目；生成后请核对数值、角度与标注是否正确。 </template>

    <div class="ai-figure">
      <div v-if="questionText.trim()" class="ai-figure-question">
        <span class="ai-figure-question-label">当前题目</span>
        <span class="ai-figure-question-text">{{ questionText.trim().slice(0, 160) }}</span>
      </div>

      <div class="field">
        <label class="label" for="ai-figure-requirement">作图要求</label>
        <textarea
          id="ai-figure-requirement"
          v-model="requirement"
          class="textarea"
          rows="3"
          placeholder="例如：画一个长 6 厘米、宽 4 厘米的长方形，标出长和宽，并画直角标记"
          @keydown.ctrl.enter.prevent="generate"
        />
        <div class="ai-figure-presets">
          <span class="hint">常用：</span>
          <button
            v-for="preset in presets"
            :key="preset.label"
            type="button"
            class="btn btn-sm"
            :disabled="busy"
            @click="applyPreset(preset.text)"
          >
            {{ preset.label }}
          </button>
        </div>
      </div>

      <div v-if="!route" class="ai-figure-warning">
        尚未配置 AI 模型：请先在「设置 → AI 模型」中添加服务商并填写密钥，再回来生成配图。
      </div>
      <div v-else class="ai-figure-model">
        当前模型：{{ route.displayName }} · {{ route.model }}
        <span class="hint">（生成 SVG，不消耗图片模型额度）</span>
      </div>

      <div v-if="busy" class="ai-figure-busy">
        <Loader2 :size="15" class="spin" />
        <span>{{ stage }}</span>
      </div>

      <div v-else-if="error" class="ai-figure-error">{{ error }}</div>

      <div v-if="result" class="ai-figure-result">
        <div class="ai-figure-preview">
          <img :src="result.dataUrl" :alt="result.alt" />
        </div>
        <div class="ai-figure-meta">{{ result.alt }} · 原图 {{ result.width }} × {{ result.height }}</div>
      </div>
      <div v-else-if="!busy && !error" class="ai-figure-empty">
        描述想要的图形后点击「生成配图」；不填要求则直接按当前题目内容自动配图。生成结果会先预览，确认后再插入题目。
      </div>
    </div>

    <template #actions>
      <button class="btn" @click="close">取消</button>
      <button class="btn" :disabled="busy || !route" @click="generate">
        <Loader2 v-if="busy" :size="13" class="spin" />
        <Sparkles v-else :size="13" />
        {{ result ? '重新生成' : '生成配图' }}
      </button>
      <button class="btn btn-primary" :disabled="busy || !result" @click="insert">
        <ImagePlus :size="13" /> 插入题目
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.ai-figure {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ai-figure-question {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-soft, #f6f7fb);
  font-size: 12px;
  line-height: 1.6;
}
.ai-figure-question-label {
  flex-shrink: 0;
  font-weight: 600;
  color: var(--text-2);
}
.ai-figure-question-text {
  color: var(--text);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.ai-figure .textarea {
  width: 100%;
  resize: vertical;
  font-size: 13px;
  line-height: 1.6;
}
.ai-figure-presets {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 6px;
}
.ai-figure-model {
  font-size: 12px;
  color: var(--text-2);
}
.ai-figure-warning,
.ai-figure-error {
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.6;
}
.ai-figure-warning {
  background: var(--warning-soft, #fffbeb);
  border: 1px solid #fde68a;
  color: #92400e;
}
.ai-figure-error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #b91c1c;
}
.ai-figure-busy {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 28px 12px;
  border: 1px dashed var(--border);
  border-radius: 10px;
  color: var(--text-2);
  font-size: 13px;
  background: #fafbff;
}
.ai-figure-result {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ai-figure-preview {
  display: flex;
  justify-content: center;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: #fff;
  min-height: 150px;
}
.ai-figure-preview img {
  max-width: 100%;
  max-height: 320px;
  object-fit: contain;
  display: block;
}
.ai-figure-meta {
  text-align: center;
  font-size: 11.5px;
  color: var(--text-3);
}
.ai-figure-empty {
  padding: 16px 12px;
  border: 1px dashed var(--border);
  border-radius: 10px;
  font-size: 12px;
  line-height: 1.8;
  color: var(--text-3);
  text-align: center;
}
.spin {
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
