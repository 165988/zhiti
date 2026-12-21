import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { PaperTitleOverride } from '../types'
import { repository } from '../services/repository'
import {
  PAPER_TITLE_STORAGE_KEY,
  PAPER_TITLE_STORAGE_VERSION,
  normalizeTitleOverride,
  normalizeTitleOverrideMap
} from '../utils/paperTitle'

/**
 * 原卷大标题替换：按试卷 id 保存在现有 settings 表（key = paper.titleOverrides），
 * 不改动数据库结构；应用内预览、切题页渲染与整卷 PDF 导出共用同一份配置。
 */
export const usePaperTitleStore = defineStore('paperTitle', () => {
  const overrides = ref<Record<number, PaperTitleOverride>>({})
  const loaded = ref(false)
  let loading: Promise<void> | null = null

  async function load(): Promise<void> {
    if (loaded.value) return
    if (loading) return loading
    loading = (async () => {
      try {
        const raw = await repository.getSetting<unknown>(PAPER_TITLE_STORAGE_KEY)
        overrides.value = normalizeTitleOverrideMap(raw)
      } catch {
        /* 读取失败时按未配置处理 */
      } finally {
        loaded.value = true
        loading = null
      }
    })()
    return loading
  }

  function get(paperId: number): PaperTitleOverride | undefined {
    return overrides.value[paperId]
  }

  async function persist(next: Record<number, PaperTitleOverride>): Promise<void> {
    await repository.setSetting(PAPER_TITLE_STORAGE_KEY, {
      version: PAPER_TITLE_STORAGE_VERSION,
      overrides: next
    })
  }

  async function save(paperId: number, override: PaperTitleOverride): Promise<PaperTitleOverride> {
    if (!loaded.value) await load()
    const normalized = normalizeTitleOverride(override)
    if (!normalized) throw new Error('大标题内容不能为空')
    const previous = overrides.value
    const next = { ...previous, [paperId]: normalized }
    overrides.value = next
    try {
      await persist(next)
    } catch (error) {
      overrides.value = previous
      throw error
    }
    return normalized
  }

  async function remove(paperId: number): Promise<void> {
    if (!loaded.value) await load()
    if (!(paperId in overrides.value)) return
    const previous = overrides.value
    const next: Record<number, PaperTitleOverride> = { ...previous }
    delete next[paperId]
    overrides.value = next
    try {
      await persist(next)
    } catch (error) {
      overrides.value = previous
      throw error
    }
  }

  return { overrides, loaded, load, get, save, remove }
})
