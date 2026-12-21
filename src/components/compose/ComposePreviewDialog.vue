<script setup lang="ts">
import { computed } from 'vue'
import { Eye, Sparkles } from 'lucide-vue-next'
import AppModal from '../AppModal.vue'
import {
  COMPOSE_ANSWER_POSITION_OPTIONS,
  COMPOSE_FONT_SIZE_OPTIONS,
  COMPOSE_PAGE_SIZE_OPTIONS,
  analyzeCompose,
  composeSerials,
  examInfoLine,
  formatScore,
  orderedVolumes,
  sectionScore
} from '../../utils/compose'
import { renderMathText } from '../../utils/mathText'
import { difficultyLabel, type ComposePaper, type QuestionSummary } from '../../types'

const props = defineProps<{
  paper: ComposePaper
  questionMap: Map<number, QuestionSummary>
}>()

const emit = defineEmits<{ close: [] }>()

const pageSpec = computed(() => {
  return (
    COMPOSE_PAGE_SIZE_OPTIONS.find((item) => item.value === props.paper.options.pageSize) ??
    COMPOSE_PAGE_SIZE_OPTIONS[0]
  )
})
const twoColumns = computed(() => props.paper.options.pageSize.endsWith('_2COL'))
const fontOption = computed(() => {
  return (
    COMPOSE_FONT_SIZE_OPTIONS.find((item) => item.value === props.paper.options.fontSize) ??
    COMPOSE_FONT_SIZE_OPTIONS[1]
  )
})
const answerLabel = computed(() => {
  return (
    COMPOSE_ANSWER_POSITION_OPTIONS.find((item) => item.value === props.paper.options.answerPosition)?.label ?? '不显示'
  )
})
const serials = computed(() => composeSerials(props.paper))
const analysis = computed(() => analyzeCompose(props.paper, props.questionMap))
const someFlagsEnabled = computed(() => Object.values(props.paper.flags).some(Boolean))
const answerFields = computed(() => props.paper.options.answerFields)

function questionOf(id: number): QuestionSummary | undefined {
  return props.questionMap.get(id)
}

function answerHtml(question: QuestionSummary | undefined): string {
  if (!question) return ''
  const lines: string[] = []
  if (answerFields.value.difficulty) lines.push(`难度：${difficultyLabel(question.difficulty)}`)
  if (answerFields.value.knowledge && question.knowledge.length) lines.push(`知识点：${question.knowledge.join('、')}`)
  if (answerFields.value.answer) lines.push(`答案：${question.answer.trim() || '（未填写）'}`)
  return lines.map((line) => `<p>${line}</p>`).join('')
}

function setHtml(html: string): string {
  return renderMathText(html)
}
</script>

<template>
  <AppModal title="版式预览" :width="1040" :z-index="1050" @close="emit('close')">
    <template #description>
      {{ pageSpec.label }} · {{ fontOption.label }} · 答案：{{ answerLabel }} · 共 {{ analysis.count }} 题 /
      {{ formatScore(analysis.totalScore) }} 分（预览为结构近似，最终版式以导出文件为准）
    </template>

    <div class="preview-wrap">
      <div
        class="preview-sheet"
        :class="{ 'is-two-column': twoColumns }"
        :style="{ fontSize: fontOption.pt * 1.3 + 'px' }"
      >
        <header v-if="someFlagsEnabled" class="preview-header">
          <div v-if="paper.flags.secretMark && paper.secretMark.trim()" class="pv-secret">{{ paper.secretMark }}</div>
          <h1 v-if="paper.flags.mainTitle" class="pv-title">{{ paper.title || '试卷' }}</h1>
          <div v-if="paper.flags.subTitle && paper.subtitle.trim()" class="pv-subtitle">{{ paper.subtitle }}</div>
          <div v-if="paper.flags.examInfo" class="pv-exam">{{ examInfoLine(paper, analysis.totalScore) }}</div>
          <div v-if="paper.flags.studentInfo" class="pv-student">
            姓名：____________&emsp;&emsp;班级：____________&emsp;&emsp;考号：____________
          </div>
          <table v-if="paper.flags.scoreTable" class="pv-score-table">
            <tbody>
              <tr>
                <td>题号</td>
                <td v-for="(section, index) in paper.sections" :key="section.id">
                  {{ section.title.match(/^\s*([一二三四五六七八九十]+|\d+)\s*[、.．]?/)?.[1] ?? index + 1 }}
                </td>
                <td>总分</td>
              </tr>
              <tr>
                <td>得分</td>
                <td v-for="section in paper.sections" :key="section.id" />
                <td />
              </tr>
            </tbody>
          </table>
          <div v-if="paper.flags.notice && paper.notice.trim()" class="pv-notice">
            <strong>注意事项：</strong>
            <div class="pv-pre">{{ paper.notice.trim() }}</div>
          </div>
        </header>

        <div class="preview-flow">
          <template v-for="entry in orderedVolumes(paper)" :key="entry.volume.id">
            <template v-if="entry.sections.length">
              <h2 v-if="paper.flags.volumeSection && entry.volume.title.trim()" class="pv-volume">
                {{ entry.volume.title }}
              </h2>
              <div v-if="paper.flags.volumeSection && entry.volume.note.trim()" class="pv-volume-note">
                {{ entry.volume.note }}
              </div>
              <section v-for="section in entry.sections" :key="section.id" class="pv-section">
                <h3 v-if="paper.flags.sectionTitle" class="pv-section-title">
                  {{ section.title }}
                  <span v-if="sectionScore(paper, section.id) > 0" class="pv-section-score">
                    （共 {{ formatScore(sectionScore(paper, section.id)) }} 分）
                  </span>
                </h3>
                <div v-if="section.note.trim()" class="pv-section-note">{{ section.note }}</div>
                <div v-if="paper.flags.sectionScoreArea" class="pv-score-area">
                  评卷人：__________&emsp;得分：__________
                </div>

                <div
                  v-for="item in paper.items.filter((entry) => entry.sectionId === section.id)"
                  :key="item.questionId"
                  class="pv-item"
                >
                  <div class="pv-item-text">
                    <span class="pv-item-no"
                      >{{ serials.get(item.questionId) }}．（{{ formatScore(item.score) }}分）</span
                    >
                    <span
                      v-if="questionOf(item.questionId)"
                      class="pv-rich"
                      v-html="setHtml(questionOf(item.questionId)?.text || '（无题干文字）')"
                    />
                    <span v-else class="pv-missing">［题目已不存在］</span>
                  </div>
                  <div v-if="paper.options.answerPosition === 'afterQuestion'" class="pv-answer">
                    <span class="pv-answer-tag">【答案】</span>
                    <span
                      v-if="questionOf(item.questionId)"
                      class="pv-rich"
                      v-html="answerHtml(questionOf(item.questionId))"
                    />
                  </div>
                </div>
              </section>
            </template>
          </template>

          <template v-if="paper.options.answerPosition === 'endOfPaper' && analysis.count">
            <h2 class="pv-volume pv-answers-title">参考答案</h2>
            <div v-for="item in paper.items" :key="item.questionId" class="pv-answer pv-answer-end">
              <span class="pv-item-no">{{ serials.get(item.questionId) }}．</span>
              <span
                v-if="questionOf(item.questionId)"
                class="pv-rich"
                v-html="answerHtml(questionOf(item.questionId))"
              />
            </div>
          </template>
        </div>
      </div>

      <aside class="preview-side">
        <div class="preview-side-title"><Eye :size="14" /> 版式检查</div>
        <ul class="preview-checks">
          <li>{{ pageSpec.label }}（{{ pageSpec.hint }}）</li>
          <li>字号：{{ fontOption.label }}</li>
          <li>答案位置：{{ answerLabel }}</li>
          <li>
            试题来源：{{
              paper.options.sourcePosition === 'none'
                ? '不显示'
                : paper.options.sourcePosition === 'beforeContent'
                  ? '题文前'
                  : '答案处'
            }}
          </li>
          <li>题目来源：{{ analysis.count }} 题，其中缺失 {{ analysis.missingCount }} 题</li>
          <li v-if="!paper.title.trim()">提示：标题为空，导出时默认显示「试卷」</li>
          <li v-if="!paper.items.length">提示：还没有添加题目</li>
        </ul>
        <div class="preview-side-title" style="margin-top: 14px"><Sparkles :size="14" /> 试卷分析</div>
        <div class="preview-analysis">
          <div>
            总分：<strong>{{ formatScore(analysis.totalScore) }}</strong> 分
          </div>
          <div>
            题量：<strong>{{ analysis.count }}</strong> 题
          </div>
          <div>
            整体难度：<strong>{{ analysis.difficultyLabel }}</strong>
          </div>
          <div v-for="entry in analysis.typeDist" :key="entry.type">
            {{ entry.type }}：{{ entry.count }} 题 / {{ formatScore(entry.score) }} 分
          </div>
        </div>
      </aside>
    </div>
  </AppModal>
</template>

<style scoped>
.preview-wrap {
  display: flex;
  gap: 16px;
  align-items: flex-start;
  max-height: 72vh;
}
.preview-sheet {
  flex: 1;
  min-width: 0;
  background: #fff;
  color: #1a1a1a;
  border: 1px solid var(--border);
  border-radius: 6px;
  box-shadow: 0 6px 24px rgba(15, 23, 42, 0.08);
  padding: 34px 32px 40px;
  overflow: auto;
  max-height: 72vh;
  line-height: 1.9;
  font-family: 'SimSun', 'Songti SC', serif;
}
.preview-header {
  border-bottom: 1px solid #9ca3af;
  padding-bottom: 10px;
  margin-bottom: 14px;
}
.pv-secret {
  font-size: 0.9em;
  font-weight: 600;
}
.pv-title {
  margin: 4px 0;
  text-align: center;
  font-size: 1.65em;
  font-weight: 700;
}
.pv-subtitle,
.pv-exam,
.pv-student {
  text-align: center;
  font-size: 0.92em;
  margin: 2px 0;
}
.pv-subtitle {
  color: #555;
}
.pv-score-table {
  width: 100%;
  border-collapse: collapse;
  margin: 10px 0 4px;
  font-size: 0.9em;
}
.pv-score-table td {
  border: 1px solid #333;
  text-align: center;
  padding: 4px 2px;
  height: 26px;
}
.pv-notice {
  font-size: 0.86em;
  color: #555;
  margin-top: 8px;
}
.pv-pre {
  white-space: pre-wrap;
}
.preview-flow.is-two-column,
.preview-sheet.is-two-column .preview-flow {
  column-count: 2;
  column-gap: 22px;
}
.preview-sheet.is-two-column {
  max-width: 860px;
}
.pv-volume {
  text-align: center;
  font-size: 1.15em;
  font-weight: 700;
  margin: 12px 0 2px;
}
.pv-volume-note {
  text-align: center;
  color: #555;
  font-size: 0.88em;
}
.pv-section {
  margin-top: 12px;
}
.pv-section-title {
  font-size: 1.06em;
  font-weight: 700;
  margin: 0;
}
.pv-section-note,
.pv-score-area {
  font-size: 0.85em;
  color: #555;
}
.pv-item {
  margin-top: 8px;
  break-inside: avoid-page;
}
.pv-item-no {
  font-weight: 600;
}
.pv-rich {
  display: inline;
}
.pv-rich :deep(p) {
  display: inline;
  margin: 0;
}
.pv-answer {
  margin-top: 4px;
  font-size: 0.9em;
  color: #374151;
  border-top: 1px dashed #cbd5e1;
  padding-top: 3px;
}
.pv-answer-end {
  border-top: 0;
  padding-top: 0;
  padding-left: 1.6em;
  text-indent: -1.6em;
}
.pv-answer :deep(p) {
  display: inline;
  margin: 0 10px 0 0;
}
.pv-answer-tag {
  font-weight: 600;
}
.pv-missing {
  color: #b91c1c;
}
.preview-side {
  width: 230px;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  background: #fafbfe;
  font-size: 12px;
  max-height: 72vh;
  overflow: auto;
}
.preview-side-title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-weight: 600;
  margin-bottom: 6px;
}
.preview-checks {
  margin: 0;
  padding-left: 16px;
  line-height: 1.9;
  color: var(--text-2, #475569);
}
.preview-analysis {
  line-height: 1.9;
  color: var(--text-2, #475569);
}
</style>
