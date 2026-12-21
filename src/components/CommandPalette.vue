<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { FileText, Search } from 'lucide-vue-next'
import { paperOf, questionIndexInPaper, state, ui } from '../store'
import { questionTag } from '../utils/label'

interface PaletteItem {
  id: string
  label: string
  hint?: string
  group: string
  run: () => void
}

const router = useRouter()
const keyword = ref('')
const active = ref(0)
const inputRef = ref<HTMLInputElement>()

function close(): void {
  ui.paletteOpen = false
}

function go(path: string): void {
  close()
  void router.push(path)
}

const actions: PaletteItem[] = [
  { id: 'nav-papers', label: '试卷库', hint: '导入与管理', group: '导航', run: () => go('/papers') },
  { id: 'nav-library', label: '题库', hint: '搜索与校对', group: '导航', run: () => go('/library') },
  { id: 'nav-compose', label: '组卷', hint: '分卷、大题与导出', group: '导航', run: () => go('/compose') },
  {
    id: 'nav-export',
    label: '题目导出',
    hint: 'PDF / ZIP',
    group: '导航',
    run: () => {
      close()
      ui.exportOpen = true
      void router.push('/library')
    }
  },
  {
    id: 'nav-settings',
    label: '设置',
    hint: 'AI 模型与本地数据',
    group: '导航',
    run: () => {
      close()
      ui.settingsOpen = true
    }
  },
  {
    id: 'action-import',
    label: '导入新试卷',
    hint: 'PDF / Word / 图片',
    group: '操作',
    run: () => go('/papers?import=1')
  }
]

const items = computed<PaletteItem[]>(() => {
  const kw = keyword.value.trim().toLowerCase()
  const match = (value: string) => !kw || value.toLowerCase().includes(kw)
  const result: PaletteItem[] = actions.filter((item) => match(`${item.label} ${item.hint ?? ''}`))

  const papers = state.papers
    .filter((paper) => match(`${paper.title} ${paper.subject} ${paper.grade}`))
    .slice(0, 5)
    .map<PaletteItem>((paper) => ({
      id: `paper-${paper.id}`,
      label: paper.title,
      hint: [paper.subject, paper.grade, `${paper.page_count} 页`].filter(Boolean).join(' · '),
      group: '试卷',
      run: () => {
        ui.activePaperId = paper.id
        close()
        void router.push(`/papers/${paper.id}/cut`)
      }
    }))

  const questions = state.questions
    .filter((question) => {
      if (!kw) return false
      return match(`${question.text} ${question.knowledge.join(' ')} ${paperOf(question)?.title ?? ''}`)
    })
    .slice(0, 8)
    .map<PaletteItem>((question) => {
      const index = questionIndexInPaper(question)
      return {
        id: `question-${question.id}`,
        label: question.text.trim().slice(0, 46) || `题目 #${question.id}`,
        hint: [questionTag(paperOf(question)?.subject, index), question.question_type].filter(Boolean).join(' · '),
        group: '题目',
        run: () => {
          ui.pendingPaperId = question.id
          ui.activeQuestionId = question.id
          close()
          void router.push('/library')
        }
      }
    })

  return [...result, ...papers, ...questions]
})

watch(
  () => ui.paletteOpen,
  async (open) => {
    if (!open) return
    keyword.value = ''
    active.value = 0
    await nextTick()
    inputRef.value?.focus()
  }
)

watch(items, () => {
  active.value = 0
})

function move(delta: number): void {
  if (!items.value.length) return
  active.value = (active.value + delta + items.value.length) % items.value.length
}

function choose(): void {
  items.value[active.value]?.run()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    move(1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    move(-1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    choose()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    close()
  }
}

function indexOf(item: PaletteItem): number {
  return items.value.indexOf(item)
}
</script>

<template>
  <teleport to="body">
    <div v-if="ui.paletteOpen" class="palette-mask" @mousedown.self="close">
      <div class="palette" role="dialog" aria-modal="true" aria-label="命令面板">
        <div class="palette-search">
          <Search :size="16" />
          <input
            ref="inputRef"
            v-model="keyword"
            class="palette-input"
            placeholder="搜索题目、试卷，或跳转到页面…"
            spellcheck="false"
            @keydown="onKeydown"
          />
          <span class="kbd">Esc</span>
        </div>

        <div class="palette-list">
          <template v-for="(item, index) in items" :key="item.id">
            <div v-if="index === 0 || items[index - 1].group !== item.group" class="palette-group">
              {{ item.group }}
            </div>
            <button
              class="palette-item"
              :class="{ active: indexOf(item) === active }"
              @mouseenter="active = indexOf(item)"
              @click="item.run"
            >
              <FileText :size="14" class="palette-icon" />
              <span class="palette-label">{{ item.label }}</span>
              <span v-if="item.hint" class="palette-hint">{{ item.hint }}</span>
            </button>
          </template>
          <div v-if="!items.length" class="palette-empty">没有匹配结果</div>
        </div>

        <div class="palette-foot">
          <span><span class="kbd">↑</span><span class="kbd">↓</span> 选择</span>
          <span><span class="kbd">Enter</span> 打开</span>
          <span><span class="kbd">Esc</span> 关闭</span>
        </div>
      </div>
    </div>
  </teleport>
</template>

<style scoped>
.palette-mask {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(15, 23, 42, 0.28);
  backdrop-filter: blur(2px);
  display: flex;
  justify-content: center;
  padding-top: 12vh;
}
.palette {
  width: min(640px, calc(100vw - 48px));
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  background: #fff;
  border-radius: 14px;
  border: 1px solid var(--border);
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}
.palette-search {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
  color: var(--text-3);
}
.palette-input {
  flex: 1;
  border: 0;
  outline: none;
  font-size: 15px;
  color: var(--text);
  background: transparent;
}
.palette-list {
  overflow-y: auto;
  padding: 6px;
}
.palette-group {
  padding: 8px 10px 4px;
  font-size: 11px;
  color: var(--text-3);
  letter-spacing: 0.8px;
}
.palette-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  text-align: left;
  color: var(--text);
}
.palette-item.active {
  background: var(--accent-soft);
}
.palette-icon {
  color: var(--text-3);
  flex-shrink: 0;
}
.palette-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
}
.palette-hint {
  color: var(--text-3);
  font-size: 11.5px;
  max-width: 42%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.palette-empty {
  padding: 28px 12px;
  text-align: center;
  color: var(--text-3);
  font-size: 13px;
}
.palette-foot {
  display: flex;
  gap: 16px;
  padding: 9px 16px;
  border-top: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text-3);
  font-size: 11.5px;
}
</style>
