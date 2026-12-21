import { defineStore } from 'pinia'
import { reactive, ref } from 'vue'
import { repository } from '../services/repository'
import type { ExportOptions } from '../types'
import type { ExportFormat } from '../utils/exporters'

const STORAGE_KEY = 'export.prefs'

/** 记住上一次的导出格式与排版设置，下次进入导出页直接恢复。 */
export const useExportPreferences = defineStore('exportPreferences', () => {
  const format = ref<ExportFormat>('pdf')
  const options = reactive<Partial<ExportOptions>>({})
  let loaded = false

  async function load(): Promise<void> {
    if (loaded) return
    loaded = true
    try {
      const saved = await repository.getSetting<{ format?: ExportFormat; options?: Partial<ExportOptions> }>(
        STORAGE_KEY
      )
      if (!saved) return
      // 旧版本存过已下线的格式（Word / PPT），只接受当前支持的
      if (saved.format === 'pdf' || saved.format === 'zip') format.value = saved.format
      if (saved.options) Object.assign(options, saved.options)
    } catch {
      /* 读取失败时使用默认值 */
    }
  }

  let saveTimer: ReturnType<typeof setTimeout> | null = null

  function writeNow(): void {
    void repository.setSetting(STORAGE_KEY, { format: format.value, options: { ...options } })
  }

  /** 防抖写盘：拖动滑块/连续输入时避免每个刻度都触发一次 IPC + SQLite 写入 */
  function save(): void {
    if (!loaded) return
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      writeNow()
    }, 400)
  }

  /** 立即落盘未保存的偏好（导出页卸载时调用） */
  function flush(): void {
    if (!saveTimer) return
    clearTimeout(saveTimer)
    saveTimer = null
    if (loaded) writeNow()
  }

  return { format, options, load, save, flush }
})
