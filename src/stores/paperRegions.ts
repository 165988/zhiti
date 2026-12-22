import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { PaperRegionOverride } from '../types'
import { repository } from '../services/repository'
import {
  LEGACY_PAPER_TITLE_STORAGE_KEY,
  PAPER_REGION_STORAGE_KEY,
  PAPER_REGION_STORAGE_VERSION,
  normalizeRegionList,
  normalizeRegionMap
} from '../utils/paperRegions'

/**
 * 原卷任意区域替换：按试卷 id 保存区域列表到 settings 表（key = paper.regionOverrides），
 * 不改动数据库结构；应用内预览、切题页渲染与整卷 PDF 导出共用同一份配置。
 * 旧版单条大标题（paper.titleOverrides）在新键还不存在时自动迁移为第一条区域。
 */
export const usePaperRegionStore = defineStore('paperRegions', () => {
  const regions = ref<Record<number, PaperRegionOverride[]>>({})
  const loaded = ref(false)
  let loading: Promise<void> | null = null

  async function load(): Promise<void> {
    if (loaded.value) return
    if (loading) return loading
    loading = (async () => {
      try {
        const raw = await repository.getSetting<unknown>(PAPER_REGION_STORAGE_KEY)
        if (raw === undefined || raw === null) {
          // 新键还没写入过：尝试读取旧版大标题配置并迁移
          const legacy = await repository.getSetting<unknown>(LEGACY_PAPER_TITLE_STORAGE_KEY)
          regions.value = normalizeRegionMap(legacy)
        } else {
          regions.value = normalizeRegionMap(raw)
        }
      } catch {
        /* 读取失败时按未配置处理 */
      } finally {
        loaded.value = true
        loading = null
      }
    })()
    return loading
  }

  function get(paperId: number): PaperRegionOverride[] {
    return regions.value[paperId] ?? []
  }

  async function persist(next: Record<number, PaperRegionOverride[]>): Promise<void> {
    await repository.setSetting(PAPER_REGION_STORAGE_KEY, {
      version: PAPER_REGION_STORAGE_VERSION,
      overrides: next
    })
  }

  /** 保存整份试卷的区域列表；列表为空等同恢复原卷（从配置中移除该试卷） */
  async function savePaper(paperId: number, list: PaperRegionOverride[]): Promise<PaperRegionOverride[]> {
    if (!loaded.value) await load()
    const normalized = normalizeRegionList(list)
    const previous = regions.value
    const next: Record<number, PaperRegionOverride[]> = { ...previous }
    if (normalized.length) next[paperId] = normalized
    else delete next[paperId]
    regions.value = next
    try {
      await persist(next)
    } catch (error) {
      regions.value = previous
      throw error
    }
    return normalized
  }

  async function removePaper(paperId: number): Promise<void> {
    if (!loaded.value) await load()
    if (!(paperId in regions.value)) return
    const previous = regions.value
    const next: Record<number, PaperRegionOverride[]> = { ...previous }
    delete next[paperId]
    regions.value = next
    try {
      await persist(next)
    } catch (error) {
      regions.value = previous
      throw error
    }
  }

  return { regions, loaded, load, get, savePaper, removePaper }
})
