<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Archive, Eraser, FolderOpen, Loader2, Trash2 } from 'lucide-vue-next'
import { open } from '@tauri-apps/plugin-dialog'
import AppModal from '../../AppModal.vue'
import { reloadStore, state } from '../../../store'
import { repository } from '../../../services/repository'
import { backupData, changeDataDir, getDbInfo, getStorageState, openDataDir, type DbInfo } from '../../../utils/storage'
import { toast } from '../../../composables/toast'

/** 设置弹窗「本地数据」分区：统计、存放目录、备份与清理。 */

const emit = defineEmits<{ cleared: [] }>()

const dataDir = ref('')
const dbInfo = ref<DbInfo | null>(null)
const pendingDir = ref('')
const applyingDir = ref(false)
const backingUp = ref(false)
const cleaning = ref(false)
const confirmClear = ref(false)

async function loadStorageInfo() {
  try {
    const info = await getDbInfo()
    dataDir.value = info.dataDir
    dbInfo.value = info
  } catch {
    try {
      dataDir.value = (await getStorageState()).dataDir
    } catch (error) {
      toast('读取数据目录失败：' + ((error as Error).message || '未知错误'), 'error', 4200)
    }
  }
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

async function backupAll(): Promise<void> {
  const dir = await open({ directory: true, multiple: false, defaultPath: dataDir.value })
  if (typeof dir !== 'string') return
  backingUp.value = true
  try {
    const target = await backupData(dir)
    toast('备份完成：' + target, 'success', 6000)
  } catch (error) {
    toast('备份失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    backingUp.value = false
  }
}

async function cleanMedia(): Promise<void> {
  cleaning.value = true
  try {
    const result = await repository.mediaGc()
    toast(
      result.removed ? `已清理 ${result.removed} 张图片，释放 ${formatBytes(result.bytes)}` : '没有需要清理的图片',
      'success',
      3600
    )
    await loadStorageInfo()
  } catch (error) {
    toast('清理失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    cleaning.value = false
  }
}

async function openStorageDir() {
  try {
    await openDataDir()
  } catch (error) {
    toast('打开目录失败：' + ((error as Error).message || '未知错误'), 'error', 4200)
  }
}

async function pickStorageDir() {
  const dir = await open({ directory: true, multiple: false, defaultPath: dataDir.value })
  if (typeof dir === 'string' && dir !== dataDir.value) pendingDir.value = dir
}

async function applyDirChange() {
  if (!pendingDir.value) return
  applyingDir.value = true
  try {
    const info = await changeDataDir(pendingDir.value)
    dataDir.value = info.dataDir
    pendingDir.value = ''
    await reloadStore()
    await loadStorageInfo()
    toast('数据目录已切换到：' + info.dataDir, 'success', 4200)
  } catch (error) {
    toast('切换数据目录失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    applyingDir.value = false
  }
}

async function clearAllData() {
  await repository.clearLibrary()
  await reloadStore()
  confirmClear.value = false
  await loadStorageInfo()
  toast('题库已清空，模型设置保留', 'success', 3000)
  emit('cleared')
}

onMounted(() => {
  void loadStorageInfo()
})
</script>

<template>
  <div class="section">
    <div class="stat-grid">
      <div class="stat">
        <div class="stat-value">{{ state.papers.length }}</div>
        <div class="stat-label">份试卷</div>
      </div>
      <div class="stat">
        <div class="stat-value">{{ state.questions.length }}</div>
        <div class="stat-label">道题目</div>
      </div>
      <div class="stat">
        <div class="stat-value">{{ state.knowledge.length }}</div>
        <div class="stat-label">个知识点</div>
      </div>
    </div>
    <div v-if="dbInfo" class="data-size-line">
      数据库 {{ formatBytes(dbInfo.size.db) }} · 图片 {{ formatBytes(dbInfo.size.media) }} · 原始试卷
      {{ formatBytes(dbInfo.size.files) }}
    </div>
    <p class="hint">数据仅保存在本机，备份直接复制该文件夹。</p>

    <div class="row">
      <div class="row-main">
        <div class="row-title">数据存放目录</div>
        <div class="hint">题库、原始试卷文件与设置都保存在这里</div>
      </div>
      <div class="row-actions">
        <button class="btn btn-sm" @click="openStorageDir"><FolderOpen :size="13" /> 打开目录</button>
        <button class="btn btn-sm" @click="pickStorageDir">更改位置</button>
      </div>
    </div>
    <div class="dir-box">{{ dataDir || '—' }}</div>

    <div class="row">
      <div class="row-main">
        <div class="row-title">备份与清理</div>
        <div class="hint">导出备份，或清理不再使用的图片</div>
      </div>
      <div class="row-actions">
        <button class="btn btn-sm" :disabled="backingUp" @click="backupAll">
          <Loader2 v-if="backingUp" :size="13" class="spin" />
          <Archive v-else :size="13" />
          导出备份
        </button>
        <button class="btn btn-sm" :disabled="cleaning" @click="cleanMedia">
          <Loader2 v-if="cleaning" :size="13" class="spin" />
          <Eraser v-else :size="13" />
          清理无用图片
        </button>
      </div>
    </div>

    <div class="row">
      <div class="row-main">
        <div class="row-title">清空题库数据</div>
        <div class="hint">删除全部试卷，题目和知识点（谨慎使用）</div>
      </div>
      <button
        class="btn btn-danger btn-sm"
        :disabled="!state.questions.length && !state.papers.length && !state.knowledge.length"
        @click="confirmClear = true"
      >
        <Trash2 :size="13" /> 清空
      </button>
    </div>

    <AppModal v-if="pendingDir" title="更改数据存放位置？" :z-index="1100" @close="pendingDir = ''">
      <template #description>切换后重新加载新文件夹中的数据。</template>
      <div class="hint" style="line-height: 1.8">
        新文件夹：<strong style="word-break: break-all">{{ pendingDir }}</strong
        ><br />
        新文件夹为空则复制当前数据；已有数据则直接加载，原数据保留。
      </div>
      <template #actions>
        <button class="btn" :disabled="applyingDir" @click="pendingDir = ''">取消</button>
        <button class="btn btn-primary" :disabled="applyingDir" @click="applyDirChange">
          <Loader2 v-if="applyingDir" :size="14" class="spin" />
          {{ applyingDir ? '正在切换…' : '确认切换' }}
        </button>
      </template>
    </AppModal>

    <AppModal v-if="confirmClear" title="清空全部题库数据？" :z-index="1100" @close="confirmClear = false">
      <template #description>此操作不可撤销。</template>
      <div class="hint">
        将删除 {{ state.papers.length }} 份试卷、{{ state.questions.length }} 道题目、{{ state.knowledge.length }}
        个知识点，模型设置保留。
      </div>
      <template #actions>
        <button class="btn" @click="confirmClear = false">取消</button>
        <button class="btn btn-danger" @click="clearAllData"><Trash2 :size="14" /> 确认清空</button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.section {
  display: flex;
  flex-direction: column;
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.stat {
  background: var(--zt-bg-module-platform);
  border: var(--zt-hairline) solid var(--zt-border-l1);
  border-radius: var(--zt-radius-md);
  padding: 10px;
  text-align: center;
}

.stat-value {
  font-size: 18px;
  font-weight: 600;
  color: var(--zt-label-primary);
  letter-spacing: -0.3px;
}

.stat-label {
  font-size: 11px;
  color: var(--zt-label-tertiary);
  margin-top: 2px;
}

.data-size-line {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--zt-label-tertiary);
}

.hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--zt-label-tertiary);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-top: var(--zt-hairline) solid var(--zt-border-l2);
}

.row:first-of-type {
  margin-top: 12px;
}

.row-main {
  min-width: 0;
}

.row-title {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--zt-label-primary);
}

.row-actions {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}

.dir-box {
  margin-bottom: 12px;
  padding: 9px 11px;
  border: var(--zt-hairline) solid var(--zt-border-l3);
  background: var(--zt-bg-module-platform);
  border-radius: var(--zt-radius-sm);
  font-family: var(--zt-font-code);
  font-size: 11.5px;
  color: var(--zt-label-secondary);
  line-height: 1.6;
  word-break: break-all;
}

.spin {
  animation: spin 0.8s linear infinite;
}
</style>
