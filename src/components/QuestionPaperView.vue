<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Brain, Eye, ImagePlus, Loader2, RotateCcw, Save, Sparkles, Tag, X } from 'lucide-vue-next'
import RichContent from './RichContent.vue'
import AppModal from './AppModal.vue'
import PaperSourceViewer from './PaperSourceViewer.vue'
import AiFigureDialog from './AiFigureDialog.vue'
import type { AiFigureInsertPayload } from '../ai/figure'
import { compressImage } from '../utils/image'
import { hasContentDoc } from '../utils/layout'
import { blocksToDoc, blocksToText, clearDanglingSameRow, docToBlocks, moveFigureBlock } from '../utils/contentDoc'
import { renderMathText } from '../utils/mathText'
import { normalizeNumberedList } from '../utils/text'
import { toast } from '../composables/toast'
import {
  DIFFICULTY_LABELS,
  QUESTION_TYPES,
  type AnswerBlock,
  type AnswerImageBlock,
  type ContentDoc,
  type RichBlock,
  type RichImageBlock
} from '../types'

const props = defineProps<{
  modelValue: ContentDoc
  image: string
  title: string
  dirty: boolean
  answer: string
  answerBlocks: AnswerBlock[]
  answerImage: string
  analysis: string
  knowledge: string[]
  questionType: string
  difficulty: number
  aiBusy: '' | 'knowledge' | 'analysis'
  answerRecognizing: boolean
  answerGenerating: boolean
  recognizing: boolean
  recognizeStatus: string
  /** 后台识别任务正在处理这道题：题库卡片转圈时，文档里同步提示 */
  backgroundRecognizing: boolean
  /** 所属试卷的学科/年级（AI 配图提示词上下文，可空） */
  subject?: string
  grade?: string
}>()

const emit = defineEmits<{
  (event: 'update:modelValue', value: ContentDoc): void
  (event: 'save'): void
  (event: 'relayout'): void
  (event: 'close'): void
  (event: 'update:answer', value: string): void
  (event: 'update:answer-image', value: string): void
  (event: 'update:answer-blocks', value: AnswerBlock[]): void
  (event: 'update:analysis', value: string): void
  (event: 'update:knowledge', value: string[]): void
  (event: 'update:question-type', value: string): void
  (event: 'update:difficulty', value: number): void
  (event: 'recognize-answer', imageDataUrl: string): void
  (event: 'generate-answer'): void
  (event: 'ai', kind: 'knowledge' | 'analysis'): void
}>()

function onQuestionTypeChange(event: Event) {
  emit('update:question-type', (event.target as HTMLSelectElement).value)
}

function onDifficultyChange(event: Event) {
  emit('update:difficulty', Number((event.target as HTMLSelectElement).value))
}

const sourceOpen = ref(false)
/** 打开原图浮层时只展示哪个面板；导入/粘贴答案图后只弹「答案原图」 */
const viewerFocus = ref<'source' | 'answer' | undefined>(undefined)
const knowledgeInput = ref('')
const answerFileInput = ref<HTMLInputElement | null>(null)
const analysisBox = ref<HTMLTextAreaElement | null>(null)
const analysisEditing = ref(false)
const pendingImage = ref('')
/** 「生成答案」前的风险提示弹窗 */
const generateConfirmOpen = ref(false)
/** AI 配图弹窗 */
const aiFigureOpen = ref(false)

function confirmGenerateAnswer() {
  generateConfirmOpen.value = false
  emit('generate-answer')
}

const analysisHtml = computed(() => renderMathText(normalizeNumberedList(props.analysis)))
/** 文档内识别或后台识别进行中：空状态里的「AI识别」按钮直接转圈 */
const recognizingBusy = computed(() => props.recognizing || props.backgroundRecognizing)
const hasContent = computed(() => hasContentDoc(props.modelValue))

/** 题目区与答案区共用 RichContent：题目文档先转成图文块，展示与编辑都走同一套 */
const questionBlocks = computed(() => docToBlocks(props.modelValue))
const questionText = computed(() => blocksToText(questionBlocks.value))

function emitQuestionBlocks(blocks: RichBlock[]) {
  emit('update:modelValue', blocksToDoc(blocks))
}

/** 手动编辑按纯文本保存：文字在前，原有图形保留为附图 */
function updateQuestionText(value: string) {
  const figures = questionBlocks.value.filter((block): block is RichImageBlock => block.type === 'image')
  emitQuestionBlocks(value.trim() ? [{ type: 'text', text: value }, ...figures] : figures)
}

function updateQuestionBlock(index: number, patch: Partial<RichImageBlock>) {
  const next = questionBlocks.value.map((block, position) => {
    if (position !== index || block.type !== 'image') return block
    return { ...block, ...patch }
  })
  emitQuestionBlocks(next)
}

function removeQuestionBlock(index: number) {
  emitQuestionBlocks(clearDanglingSameRow(questionBlocks.value.filter((_, position) => position !== index)))
}

/** 把图形挪到相邻两行之间（上移一行 / 下移一行） */
function moveQuestionBlock(index: number, direction: -1 | 1) {
  const next = moveFigureBlock(questionBlocks.value, index, direction)
  if (!next) return
  emitQuestionBlocks(next)
}

/** 答案图片块：只写回答案支持的字段 */
function updateAnswerBlock(index: number, patch: Partial<RichImageBlock>) {
  const next = props.answerBlocks.map((block, position) => {
    if (position !== index || block.type !== 'image') return block
    const updated: AnswerImageBlock = { ...block }
    if (patch.width !== undefined) updated.width = patch.width
    if (patch.align !== undefined) updated.align = patch.align
    if (patch.offsetX !== undefined) updated.offsetX = patch.offsetX
    if (patch.bbox) updated.bbox = patch.bbox
    return updated
  })
  emit('update:answer-blocks', next)
}

/** 答案区图片同样支持上移/下移一行，与题目区一致 */
function moveAnswerBlock(index: number, direction: -1 | 1) {
  const next = moveFigureBlock(props.answerBlocks as unknown as RichBlock[], index, direction)
  if (!next) return
  emit('update:answer-blocks', next as unknown as AnswerBlock[])
}

function removeAnswerBlock(index: number) {
  emit('update:answer-blocks', clearDanglingSameRow(props.answerBlocks.filter((_, position) => position !== index)))
}

/** AI 生成的数学示意图：追加到题目图形块末尾，按长宽比给一个合适的默认显示宽度 */
function onInsertAiFigure(payload: AiFigureInsertPayload) {
  const ratio = payload.width / Math.max(1, payload.height)
  const width = ratio >= 2.2 ? 0.86 : ratio >= 1.4 ? 0.72 : 0.56
  const figure: RichImageBlock = {
    type: 'image',
    src: payload.dataUrl,
    bbox: null,
    width,
    align: 'center',
    gapBefore: 1
  }
  emitQuestionBlocks([...questionBlocks.value, figure])
  toast('AI 配图已插入，记得点击「保存」写入题目文档', 'success', 3200)
}

function grow(element: HTMLTextAreaElement | null) {
  if (!element) return
  element.style.height = 'auto'
  element.style.height = `${element.scrollHeight}px`
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

/** 只把图片放进答案框供预览，不自动识别；识别由答案原图浮层里的「识图填答案」触发 */
async function useAnswerImage(file: Blob) {
  if (!file.type.startsWith('image/')) {
    toast('请选择图片文件', 'warning')
    return
  }
  try {
    const raw = await readAsDataUrl(file)
    if (!raw) throw new Error('图片读取失败')
    applyAnswerImage(await compressImage(raw))
  } catch {
    toast('图片读取失败，请重试', 'error')
  }
}

function openSourceViewer(focus?: 'source' | 'answer'): void {
  viewerFocus.value = focus
  sourceOpen.value = true
}

/** 答案图放好后直接弹出「答案原图」，识别入口就在浮层上 */
function showAnswerViewer(): void {
  openSourceViewer('answer')
}

function applyAnswerImage(dataUrl: string) {
  if (props.answer.trim() || props.answerBlocks.length) {
    pendingImage.value = dataUrl
    return
  }
  emit('update:answer-image', dataUrl)
  showAnswerViewer()
}

function confirmReplaceWithImage() {
  const dataUrl = pendingImage.value
  pendingImage.value = ''
  if (!dataUrl) return
  emit('update:answer-image', dataUrl)
  emit('update:answer', '')
  showAnswerViewer()
}

function recognizeAnswer() {
  if (props.answerRecognizing) return
  if (!props.answerImage) {
    toast('请先粘贴或导入答案图片，再点「识图填答案」', 'warning', 3600)
    return
  }
  emit('recognize-answer', props.answerImage)
}

function onAnswerFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void useAnswerImage(file)
}

function onAnswerPaste(event: ClipboardEvent) {
  const items = event.clipboardData?.items
  if (!items) return
  const imageItem = Array.from(items).find((item) => item.kind === 'file' && item.type.startsWith('image/'))
  const file = imageItem?.getAsFile()
  if (!file) return
  event.preventDefault()
  void useAnswerImage(file)
}

function onAnalysisInput(event: Event) {
  const element = event.target as HTMLTextAreaElement
  emit('update:analysis', element.value)
  grow(element)
}

function addKnowledge() {
  const name = knowledgeInput.value.trim()
  if (!name) return
  if (!props.knowledge.includes(name)) emit('update:knowledge', [...props.knowledge, name])
  knowledgeInput.value = ''
}

function removeKnowledge(name: string) {
  emit(
    'update:knowledge',
    props.knowledge.filter((item) => item !== name)
  )
}

watch(
  () => props.analysis,
  () => nextTick(() => grow(analysisBox.value))
)
watch(analysisEditing, (editing) => {
  if (!editing) return
  nextTick(() => {
    const box = analysisBox.value
    box?.focus()
    box?.setSelectionRange(box.value.length, box.value.length)
    grow(box)
  })
})
onMounted(() =>
  nextTick(() => {
    grow(analysisBox.value)
  })
)
</script>

<template>
  <teleport to="body">
    <div class="paper-mask" role="dialog" aria-modal="true">
      <div class="paper-panel">
        <header class="paper-head">
          <div class="paper-title">
            <span>{{ props.title }}</span>
            <span v-if="props.dirty" class="badge badge-amber">未保存</span>
          </div>
          <div class="paper-actions">
            <label class="paper-attr">
              <span>题型</span>
              <select class="select" :value="props.questionType" @change="onQuestionTypeChange">
                <option v-for="type in QUESTION_TYPES" :key="type" :value="type">{{ type }}</option>
              </select>
            </label>
            <label class="paper-attr">
              <span>难度</span>
              <select class="select" :value="props.difficulty" @change="onDifficultyChange">
                <option v-for="(label, level) in DIFFICULTY_LABELS" :key="level" :value="level">{{ label }}</option>
              </select>
            </label>
            <span class="paper-actions-divider" />
            <button class="btn btn-sm" title="用 AI 生成数学示意图并插入题目" @click="aiFigureOpen = true">
              <Sparkles :size="13" /> AI 配图
            </button>
            <button
              class="btn btn-ghost btn-icon"
              :disabled="!props.image && !props.answerImage"
              title="查看原图裁剪与答案原图"
              @click="openSourceViewer()"
            >
              <Eye :size="16" />
            </button>
            <button
              class="btn btn-ghost btn-icon"
              :disabled="props.recognizing"
              :title="hasContent ? '重新识别' : 'AI识别'"
              @click="emit('relayout')"
            >
              <Loader2 v-if="props.recognizing" :size="16" class="spin" />
              <RotateCcw v-else :size="16" />
            </button>
            <button class="btn btn-primary btn-sm" :disabled="!props.dirty" @click="emit('save')">
              <Save :size="14" /> 保存
            </button>
            <button class="btn btn-ghost btn-icon" title="关闭" @click="emit('close')">
              <X :size="16" />
            </button>
          </div>
        </header>

        <div class="paper-body">
          <div class="paper-stage">
            <article class="paper-sheet">
              <div v-if="!hasContent" class="paper-doc-empty">
                <div class="paper-doc-empty-title">尚未生成题目文档</div>
                <div class="paper-doc-empty-desc">点击「AI识别」把原图转成可编辑的排版，也可以直接在下方手动录入。</div>
                <button type="button" class="paper-ai-btn" :disabled="recognizingBusy" @click="emit('relayout')">
                  <Loader2 v-if="recognizingBusy" :size="12" class="spin" />
                  <Sparkles v-else :size="12" />
                  {{ recognizingBusy ? '正在识别…' : 'AI识别' }}
                </button>
              </div>
              <div v-if="props.recognizing && props.recognizeStatus" class="paper-recognize-status">
                <Loader2 :size="12" class="spin" /> {{ props.recognizeStatus }}
              </div>

              <div class="paper-question-body">
                <RichContent
                  :text="questionText"
                  :blocks="questionBlocks"
                  :source-image="props.image"
                  :crop-to-data-url="true"
                  placeholder="尚未填写，可点击上方「AI识别」或直接在此输入"
                  figure-label="题目图形"
                  figure-caption="题目附图"
                  @update:text="updateQuestionText"
                  @update:block="updateQuestionBlock"
                  @move:block="moveQuestionBlock"
                  @remove:block="removeQuestionBlock"
                />
              </div>

              <div class="paper-divider"><span>教师参考</span></div>

              <section class="paper-section">
                <header class="paper-section-head">
                  <h3 class="paper-section-title">参考答案</h3>
                  <div class="paper-answer-block-actions">
                    <button
                      type="button"
                      class="paper-ai-btn"
                      :disabled="props.answerGenerating"
                      @click="generateConfirmOpen = true"
                    >
                      <Loader2 v-if="props.answerGenerating" :size="12" class="spin" />
                      <Sparkles v-else :size="12" />
                      {{ props.answerGenerating ? '正在生成…' : '生成答案' }}
                    </button>
                    <button
                      type="button"
                      class="paper-ai-btn"
                      :disabled="props.answerRecognizing"
                      @click="answerFileInput?.click()"
                    >
                      <ImagePlus :size="12" /> {{ props.answerImage ? '替换图片' : '导入答案' }}
                    </button>
                    <input
                      ref="answerFileInput"
                      type="file"
                      accept="image/*"
                      class="paper-file-input"
                      @change="onAnswerFileChange"
                    />
                  </div>
                </header>
                <div v-if="props.answerRecognizing" class="paper-answer-status">
                  <Loader2 :size="12" class="spin" /> 正在识别图片中的文字与公式…
                </div>
                <div v-else-if="props.answerGenerating" class="paper-answer-status">
                  <Loader2 :size="12" class="spin" /> 正在用 AI 生成答案…
                </div>
                <div class="paper-answer-body" tabindex="0" @paste="onAnswerPaste">
                  <RichContent
                    :text="props.answer"
                    :blocks="props.answerBlocks"
                    :source-image="props.answerImage"
                    placeholder="尚未填写，可直接输入；粘贴截图会保存为答案原图"
                    figure-label="答案图"
                    figure-caption="答案附图"
                    @update:text="(value) => emit('update:answer', value)"
                    @update:block="updateAnswerBlock"
                    @move:block="moveAnswerBlock"
                    @remove:block="removeAnswerBlock"
                  />
                </div>
              </section>

              <section class="paper-section">
                <header class="paper-section-head">
                  <h3 class="paper-section-title">知识点</h3>
                  <button
                    type="button"
                    class="paper-ai-btn"
                    :disabled="!!props.aiBusy"
                    @click="emit('ai', 'knowledge')"
                  >
                    <Loader2 v-if="props.aiBusy === 'knowledge'" :size="12" class="spin" />
                    <Tag v-else :size="12" />
                    {{ props.knowledge.length ? '重新推荐' : '推荐知识点' }}
                  </button>
                </header>
                <div class="paper-knowledge">
                  <span v-for="name in props.knowledge" :key="name" class="paper-knowledge-chip">
                    {{ name }}
                    <button type="button" class="paper-chip-remove" @click="removeKnowledge(name)">
                      <X :size="10" />
                    </button>
                  </span>
                  <span v-if="!props.knowledge.length" class="paper-empty">尚未标注知识点</span>
                </div>
                <div class="paper-knowledge-add">
                  <input
                    v-model="knowledgeInput"
                    class="paper-knowledge-input"
                    placeholder="输入知识点，回车添加"
                    @keydown.enter.prevent="addKnowledge"
                  />
                  <button type="button" class="paper-add-btn" @click="addKnowledge">添加</button>
                </div>
              </section>

              <section class="paper-section">
                <header class="paper-section-head">
                  <h3 class="paper-section-title">题目理解</h3>
                  <button type="button" class="paper-ai-btn" :disabled="!!props.aiBusy" @click="emit('ai', 'analysis')">
                    <Loader2 v-if="props.aiBusy === 'analysis'" :size="12" class="spin" />
                    <Brain v-else :size="12" />
                    {{ props.analysis ? '重新分析' : 'AI 分析' }}
                  </button>
                </header>
                <div
                  v-if="!analysisEditing"
                  class="paper-answer-view"
                  :class="{ 'is-empty': !props.analysis.trim() }"
                  title="点击可编辑"
                  @click="analysisEditing = true"
                >
                  <div v-if="props.analysis.trim()" class="paper-richtext" v-html="analysisHtml" />
                  <span v-else class="paper-placeholder">尚未生成，可手动填写或点击 AI 分析</span>
                </div>
                <textarea
                  v-else
                  ref="analysisBox"
                  class="paper-textarea"
                  :value="props.analysis"
                  rows="3"
                  spellcheck="false"
                  placeholder="尚未生成，可手动填写或点击 AI 分析"
                  @input="onAnalysisInput"
                  @blur="analysisEditing = false"
                />
              </section>
            </article>
          </div>
        </div>

        <AiFigureDialog
          v-if="aiFigureOpen"
          :question-text="questionText"
          :subject="props.subject"
          :grade="props.grade"
          @close="aiFigureOpen = false"
          @insert="onInsertAiFigure"
        />

        <PaperSourceViewer
          v-if="sourceOpen"
          :image="props.image"
          :answer-image="props.answerImage"
          :initial="viewerFocus"
          @close="sourceOpen = false"
        >
          <template #answer-actions>
            <button class="btn btn-primary btn-sm" :disabled="props.answerRecognizing" @click="recognizeAnswer">
              <Loader2 v-if="props.answerRecognizing" :size="13" class="spin" />
              识图填答案
            </button>
          </template>
        </PaperSourceViewer>

        <AppModal
          v-if="generateConfirmOpen"
          title="生成答案"
          :width="400"
          :z-index="1060"
          @close="generateConfirmOpen = false"
        >
          <template #description>用 AI 生成答案可能有误，请仔细检查。</template>
          <template #actions>
            <button class="btn" @click="generateConfirmOpen = false">取消</button>
            <button class="btn btn-primary" @click="confirmGenerateAnswer">确认</button>
          </template>
        </AppModal>

        <AppModal
          v-if="pendingImage"
          title="用图片替换答案文字？"
          :width="440"
          :z-index="1060"
          @close="pendingImage = ''"
        >
          <template #description>参考答案文字将被该图片替换，可在答案原图里点「识图填答案」转回文字。</template>
          <div class="paper-answer-preview">
            <img :src="pendingImage" alt="待替换的答案图片" />
          </div>
          <template #actions>
            <button class="btn" @click="pendingImage = ''">取消</button>
            <button class="btn btn-primary" @click="confirmReplaceWithImage">替换为图片</button>
          </template>
        </AppModal>
      </div>
    </div>
  </teleport>
</template>

<style scoped>
.paper-mask {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  place-items: center;
  padding: 18px;
  background: rgba(15, 23, 42, 0.36);
  backdrop-filter: blur(2px);
}
.paper-panel {
  width: min(1280px, 100%);
  height: min(900px, 100%);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  border-radius: 16px;
  box-shadow: var(--shadow-lg);
}
.paper-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  background: #fff;
}
.paper-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 14px;
  font-weight: 650;
  color: var(--text);
}
.paper-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.paper-actions-divider {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: var(--border);
}
.paper-attr {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-2);
  font-size: 12px;
}
.paper-attr .select {
  height: 28px;
  padding-top: 0;
  padding-bottom: 0;
  font-size: 12.5px;
}
.paper-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  overflow: hidden;
  background: #eceef4;
}
.paper-stage {
  min-height: 0;
  overflow: auto;
  padding: 22px;
  display: flex;
  align-items: flex-start;
  justify-content: center;
}
.paper-sheet {
  width: 100%;
  max-width: 860px;
  min-height: 640px;
  padding: 40px 48px;
  background: #fff;
  border-radius: 3px;
  box-shadow: 0 8px 28px rgba(15, 23, 42, 0.12);
  font-family: 'SimSun', 'Songti SC', 'Noto Serif CJK SC', 'Source Han Serif SC', serif;
  --paper-base-size: 17px;
  --paper-line-height: 1.95;
}
.paper-divider {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 34px 0 16px;
  color: var(--text-3);
  font-size: 12px;
}
.paper-divider::before,
.paper-divider::after {
  content: '';
  flex: 1;
  border-top: 1px dashed var(--border-strong);
}
.paper-section {
  margin-bottom: 20px;
}
.paper-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}
.paper-section-title {
  margin: 0;
  color: #1a1a1a;
  font-size: 15px;
  font-weight: 600;
}
.paper-ai-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid #d7d5fb;
  border-radius: 6px;
  background: #f5f3ff;
  color: #5145cd;
  font-size: 11.5px;
  cursor: pointer;
}
.paper-ai-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.paper-doc-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  margin-bottom: 14px;
  padding: 16px;
  border: 1px dashed var(--border-strong);
  border-radius: 8px;
  background: #fafbfe;
}
.paper-doc-empty-title {
  color: #1a1a1a;
  font-size: 14px;
  font-weight: 600;
}
.paper-doc-empty-desc {
  color: var(--text-3);
  font-size: 12px;
  line-height: 1.6;
}
.paper-recognize-status {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 10px;
  color: #5145cd;
  font-size: 12px;
}
.paper-answer-status {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 0;
  color: #5145cd;
  font-size: 11.5px;
}
.paper-answer-block-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.paper-file-input {
  display: none;
}
/* 题目区与答案区共用 RichContent：字号行高在这里统一给出，组件内只继承 */
.paper-question-body,
.paper-answer-body {
  font-size: 15px;
  line-height: 1.9;
}
.paper-answer-body {
  outline: none;
}
.paper-answer-preview img {
  display: block;
  width: 100%;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: #fff;
}
.paper-textarea {
  display: block;
  width: 100%;
  min-height: 3em;
  padding: 2px 4px;
  border: 1px dashed transparent;
  border-radius: 6px;
  background: transparent;
  color: #1a1a1a;
  font-family: inherit;
  font-size: 15px;
  line-height: 1.9;
  resize: none;
  overflow: hidden;
  outline: none;
}
.paper-textarea:focus {
  border-color: var(--border-strong);
  background: #fafbfe;
}
.paper-textarea::placeholder {
  color: #a2a9b8;
}
.paper-answer-view {
  min-height: 3em;
  padding: 2px 4px;
  border: 1px dashed transparent;
  border-radius: 6px;
  cursor: text;
}
.paper-answer-view:hover {
  border-color: var(--border-strong);
}
.paper-richtext {
  color: #1a1a1a;
  font-size: 15px;
  line-height: 1.9;
  word-break: break-word;
}
.paper-richtext :deep(.katex) {
  font-size: 1.05em;
}
.paper-richtext :deep(.katex-display) {
  margin: 0.35em 0;
  overflow-x: auto;
  overflow-y: hidden;
}
.paper-placeholder {
  color: #a2a9b8;
  font-size: 15px;
  line-height: 1.9;
}
.paper-knowledge {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 22px;
}
.paper-knowledge-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px;
  border: 1px solid #d7d5fb;
  border-radius: 999px;
  background: #f5f3ff;
  color: #5145cd;
  font-size: 12px;
}
.paper-chip-remove {
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.paper-empty {
  color: var(--text-3);
  font-size: 12px;
}
.paper-knowledge-add {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}
.paper-knowledge-input {
  flex: 1;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: #fff;
  font-size: 12.5px;
  outline: none;
}
.paper-knowledge-input:focus {
  border-color: #a5a0f5;
}
.paper-add-btn {
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: #fff;
  font-size: 12px;
  cursor: pointer;
}
.spin {
  animation: paper-spin 0.8s linear infinite;
}
@keyframes paper-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 980px) {
  .paper-sheet {
    min-height: 480px;
    padding: 24px;
  }
}
</style>
