<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { FileText, Loader2, Plus, UploadCloud, X } from 'lucide-vue-next'
import AppModal from '../AppModal.vue'
import { createPaper } from '../../store'
import { toast } from '../../composables/toast'
import {
  disposePreparedEntry,
  isDocxFile,
  isImageFile,
  isPdfFile,
  openPreparedEntries,
  prepareEntry,
  type OpenedDocument,
  type PreparedEntry
} from '../../utils/source'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (event: 'update:open', value: boolean): void; (event: 'imported', paperId: number): void }>()

/** 一个已选文件：解析结果只算一次，之后增删文件都不再重新解析 */
interface SelectedItem {
  file: File
  preview: string
  prepared: PreparedEntry | null
  /** 只有 Word 需要解析（转换），解析期间在该文件格内显示转圈 */
  parsing: boolean
  /** 解析失败，汇总时剔除 */
  failed?: boolean
}

const fileInput = ref<HTMLInputElement>()
const items = shallowRef<SelectedItem[]>([])
const opened = shallowRef<OpenedDocument | null>(null)
const importing = ref(false)
const dragging = ref(false)
const subjectTouched = ref(false)
/** 创建成功后解析结果已交给试卷，关闭弹窗时不再释放 */
const consumed = ref(false)
/** 自动推导出的标题；用户手动改过之后不再覆盖 */
const autoTitle = ref('')

const form = reactive({
  title: '',
  year: new Date().getFullYear(),
  subject: '',
  grade: ''
})

const selectedFiles = computed(() => items.value.map((item) => item.file))
const parsing = computed(() => items.value.some((item) => item.parsing))
const subjectMissing = computed(() => !form.subject.trim())
const canImport = computed(
  () => !!opened.value && form.title.trim().length > 0 && !subjectMissing.value && !parsing.value && !importing.value
)
const selectedName = computed(() => {
  if (!selectedFiles.value.length) return ''
  if (selectedFiles.value.length === 1) return selectedFiles.value[0].name
  return `${selectedFiles.value[0].name} 等 ${selectedFiles.value.length} 个文件`
})
const fileSizeText = computed(() => {
  if (!selectedFiles.value.length) return ''
  const size = selectedFiles.value.reduce((sum, file) => sum + file.size, 0)
  const mb = size / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(size / 1024)} KB`
})

function revokePreviewsOf(list: SelectedItem[]): void {
  list.forEach((item) => {
    if (item.preview) URL.revokeObjectURL(item.preview)
  })
}

function disposeItems(list: SelectedItem[]): void {
  revokePreviewsOf(list)
  list.forEach((item) => {
    if (item.prepared) void disposePreparedEntry(item.prepared)
  })
}

function clearSelection(): void {
  opened.value = null
  if (!consumed.value) disposeItems(items.value)
  items.value = []
  autoTitle.value = ''
  if (fileInput.value) fileInput.value.value = ''
}

function reset(): void {
  clearSelection()
  importing.value = false
  dragging.value = false
  subjectTouched.value = false
  consumed.value = false
  form.title = ''
  form.year = new Date().getFullYear()
  form.subject = ''
  form.grade = ''
}

onBeforeUnmount(() => {
  if (!consumed.value) disposeItems(items.value)
})

watch(
  () => props.open,
  (open) => {
    if (!open) reset()
  }
)

function close(): void {
  if (importing.value) return
  emit('update:open', false)
}

function deriveTitle(files: File[]): void {
  const next =
    files[0].name
      .replace(/\.(pdf|docx|png|jpe?g|gif|webp|bmp)$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim() || '未命名试卷'
  if (!form.title || form.title === autoTitle.value) form.title = next
  autoTitle.value = next
}

function fileKindLabel(file: File): string {
  if (isImageFile(file)) return '图片'
  return isDocxFile(file) ? 'Word' : 'PDF'
}

/** 用已解析的文件重新汇总页数与下拉清单：纯计算，不触发任何解析 */
function refresh(): void {
  const ready = items.value.map((item) => item.prepared).filter((entry): entry is PreparedEntry => !!entry)
  opened.value = ready.length ? openPreparedEntries(ready) : null
}

/** 只解析新加入的文件；失败的文件单独移除并提示，不影响其他已选文件 */
async function prepareItems(additions: SelectedItem[]): Promise<void> {
  await Promise.all(
    additions.map(async (item) => {
      try {
        item.prepared = await prepareEntry(item.file)
        // 解析期间被移除的文件：结果直接释放
        if (!items.value.includes(item)) {
          await disposePreparedEntry(item.prepared)
          item.prepared = null
          return
        }
      } catch (error) {
        const message = (error as Error).message || ''
        if (/password|加密/i.test(message)) toast(`「${item.file.name}」已加密，暂不支持导入`, 'error')
        else toast(`「${item.file.name}」解析失败：${message || '文件可能已损坏或格式不支持'}`, 'error')
        if (item.preview) URL.revokeObjectURL(item.preview)
        item.prepared = null
        item.failed = true
      } finally {
        item.parsing = false
        items.value = [...items.value]
      }
    })
  )
  items.value = items.value.filter((item) => !item.failed)
  refresh()
}

/** 主入口：空态点选 / 拖拽 / 追加文件 */
async function handleFiles(list: FileList | File[] | undefined | null, append = false): Promise<void> {
  const picked = Array.from(list ?? [])
  if (!picked.length) return
  const files = picked.filter((file) => isImageFile(file) || isPdfFile(file) || isDocxFile(file))
  if (files.length !== picked.length) toast('已忽略不支持的文件（仅支持 PDF、Word、图片）', 'warning')
  if (!files.length) return
  const mergedSize = [...(append ? selectedFiles.value : []), ...files].reduce((sum, file) => sum + file.size, 0)
  if (mergedSize > 120 * 1024 * 1024) {
    toast('文件超过 120 MB，请压缩后再导入', 'error')
    return
  }
  const additions: SelectedItem[] = files.map((file) => ({
    file,
    preview: isImageFile(file) ? URL.createObjectURL(file) : '',
    prepared: null,
    parsing: isDocxFile(file)
  }))
  if (append) {
    items.value = [...items.value, ...additions]
  } else {
    if (!consumed.value) disposeItems(items.value)
    items.value = additions
    opened.value = null
  }
  if (!append || !form.title) deriveTitle(items.value.map((item) => item.file))
  await prepareItems(additions)
  if (append) toast(`已加入 ${files.length} 个文件，共 ${items.value.length} 个`, 'success')
  else if (opened.value)
    toast(`已解析 ${opened.value.pageCount} 页，共 ${files.length} 个文件，请确认试卷信息`, 'success')
  if (fileInput.value) fileInput.value.value = ''
}

function removeFile(index: number): void {
  const removed = items.value[index]
  if (!removed) return
  items.value = items.value.filter((_, i) => i !== index)
  if (!consumed.value) disposeItems([removed])
  refresh()
}

function onDrop(event: DragEvent): void {
  dragging.value = false
  const files = Array.from(event.dataTransfer?.files ?? [])
  if (!files.length) return
  void handleFiles(files, selectedFiles.value.length > 0)
}

async function doImport(): Promise<void> {
  if (!opened.value) return
  if (subjectMissing.value) {
    subjectTouched.value = true
    toast('请填写学科，题目编号会以「学科 + 序号」展示', 'warning')
    return
  }
  importing.value = true
  try {
    const paper = await createPaper({
      title: form.title.trim(),
      year: Number(form.year) || new Date().getFullYear(),
      subject: form.subject.trim(),
      grade: form.grade.trim(),
      page_count: opened.value.pageCount,
      source_name: selectedName.value,
      source_type: opened.value.kind,
      file: opened.value.buildBytes()
    })
    consumed.value = true
    opened.value.cache(paper.id)
    emit('imported', paper.id)
    toast(`「${paper.title}」创建成功，共 ${paper.page_count} 页`, 'success')
    emit('update:open', false)
  } catch (error) {
    toast('创建失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    importing.value = false
  }
}
</script>

<template>
  <AppModal v-if="open" title="导入试卷" :width="720" :z-index="1050" @close="close">
    <template #description>
      支持 PDF、Word（.docx）与图片，可一次多选或混合导入；按选择顺序组成一份试卷，在切题页顶部下拉切换文件。
    </template>

    <input
      ref="fileInput"
      type="file"
      multiple
      accept="application/pdf,.pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx,image/*"
      hidden
      @change="handleFiles(($event.target as HTMLInputElement).files, selectedFiles.length > 0)"
    />

    <!-- 空态：整块可点选 / 拖拽 -->
    <div
      v-if="!selectedFiles.length"
      class="upload-area is-empty"
      :class="{ dragging }"
      @click="fileInput?.click()"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <div class="drop-icon"><UploadCloud :size="22" /></div>
      <div class="drop-title">拖拽 PDF / Word / 图片到此处，或点击选择文件</div>
      <div class="hint">最大 120 MB，仅保存在本机；可多选、可混合</div>
    </div>

    <!-- 已选态：每个文件一格，带 × 可移除，末尾「+」继续添加 -->
    <div
      v-else
      class="upload-area is-files"
      :class="{ dragging }"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <div class="area-head">
        <span class="area-title">已选 {{ selectedFiles.length }} 个文件</span>
        <span class="hint">
          {{ fileSizeText }}
          <template v-if="opened"> · 共 {{ opened.pageCount }} 页</template>
        </span>
      </div>
      <div class="file-grid">
        <div v-for="(item, index) in items" :key="`${item.file.name}-${item.file.size}-${index}`" class="file-tile">
          <img v-if="item.preview" :src="item.preview" :alt="item.file.name" draggable="false" />
          <div v-else class="file-tile-doc">
            <FileText :size="20" />
            <span class="file-tile-kind">{{ fileKindLabel(item.file) }}</span>
          </div>
          <span class="file-index">{{ index + 1 }}</span>
          <button
            v-if="!item.parsing"
            class="file-remove"
            :title="`移除第 ${index + 1} 个文件`"
            @click="removeFile(index)"
          >
            <X :size="12" />
          </button>
          <div v-if="item.parsing" class="file-parsing"><Loader2 :size="14" class="spin" /> 解析中</div>
          <div class="file-name" :title="item.file.name">{{ item.file.name }}</div>
        </div>
        <button class="file-add" title="继续添加文件" @click="fileInput?.click()">
          <Plus :size="18" />
          <span>添加文件</span>
        </button>
      </div>
    </div>

    <div class="field">
      <label class="label">试卷标题<span class="req">*</span></label>
      <input v-model="form.title" class="input" placeholder="例如：2024 年上海市初三物理一模试卷" />
    </div>
    <div class="row-3">
      <div class="field">
        <label class="label">年份</label>
        <input v-model.number="form.year" type="number" class="input" min="1990" max="2100" />
      </div>
      <div class="field">
        <label class="label">学科<span class="req">*</span></label>
        <input
          v-model="form.subject"
          class="input"
          :class="{ invalid: subjectMissing && subjectTouched }"
          placeholder="例如：数学"
          @blur="subjectTouched = true"
        />
        <div v-if="subjectMissing && subjectTouched" class="field-error">请填写学科</div>
        <div v-else class="hint" style="margin-top: 4px">必填，将作为题目编号前缀</div>
      </div>
      <div class="field">
        <label class="label">年级</label>
        <input v-model="form.grade" class="input" placeholder="例如：九年级" />
      </div>
    </div>

    <template #actions>
      <button class="btn" :disabled="importing" @click="close">取消</button>
      <button class="btn btn-primary" :disabled="!canImport" @click="doImport">
        <Loader2 v-if="importing" :size="14" class="spin" />
        {{ importing ? '正在创建…' : '创建' }}
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.upload-area {
  border: 1.5px dashed var(--zt-border-l4);
  border-radius: 12px;
  background: var(--zt-bg-skeleton);
  margin-bottom: 14px;
  transition:
    border-color 0.15s,
    background 0.15s;
}
.upload-area.dragging {
  border-color: var(--zt-state-business-primary);
  background: var(--zt-state-business-tertiary);
}

.drop-icon {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--zt-state-business-tertiary);
  color: var(--zt-state-business-primary);
}

/* ---------- 空态 ---------- */
.upload-area.is-empty {
  padding: 22px 16px;
  text-align: center;
  cursor: pointer;
}
.upload-area.is-empty:hover {
  border-color: var(--zt-state-business-primary);
}
.upload-area.is-empty .drop-title {
  margin-top: 8px;
}
.drop-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--zt-label-primary);
}

/* ---------- 已选文件：缩略图网格 + 末尾「+」 ---------- */
.upload-area.is-files {
  padding: 11px 12px 12px;
  border-style: solid;
  border-color: var(--zt-border-l3);
  background: var(--zt-bg-layer-1);
}
.area-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 9px;
}
.area-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--zt-label-primary);
}
.file-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, 92px);
  justify-content: start;
  gap: 8px;
}
.file-tile {
  position: relative;
  width: 92px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--zt-border-l3);
  background: var(--zt-bg-layer-1);
}
.file-tile img {
  display: block;
  width: 100%;
  height: 74px;
  object-fit: cover;
}
.file-tile-doc {
  height: 74px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  color: var(--zt-label-tertiary);
  background: var(--zt-bg-skeleton);
}
.file-tile-kind {
  font-size: 11px;
  color: var(--zt-label-secondary);
}
.file-name {
  padding: 3px 5px;
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--zt-label-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.file-index {
  position: absolute;
  left: 4px;
  top: 4px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 10px;
  line-height: 16px;
  text-align: center;
}
.file-remove {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.file-remove:hover {
  background: var(--zt-state-error);
}
.file-add {
  width: 92px;
  height: 96px;
  padding: 0;
  border: 1.5px dashed var(--zt-border-l4);
  border-radius: 8px;
  background: transparent;
  color: var(--zt-label-tertiary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 11px;
  cursor: pointer;
}
.file-add:hover {
  border-color: var(--zt-state-business-primary);
  color: var(--zt-state-business-primary);
  background: var(--zt-state-business-tertiary);
}
.file-parsing {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 74px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-size: 11px;
  color: var(--zt-label-secondary);
  background: var(--zt-bg-layer-1);
}
</style>
