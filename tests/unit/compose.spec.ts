import { describe, expect, it } from 'vitest'
import type { QuestionSummary } from '../../src/types'
import {
  addComposeSection,
  addComposeVolume,
  addQuestionsToCompose,
  analyzeCompose,
  applyEvenScores,
  chineseNumeral,
  composeFromQuestions,
  composeSerials,
  composeTotalScore,
  duplicateComposePaper,
  createComposePaper,
  createComposeVolume,
  distributeScores,
  formatScore,
  moveComposeItem,
  moveComposeItemToSection,
  moveComposeSection,
  normalizeComposeState,
  orderedItems,
  removeComposeSection,
  removeComposeVolume,
  roundScore,
  sectionScore,
  setSectionPerScore,
  stripSectionNumber
} from '../../src/utils/compose'

function question(id: number, overrides: Partial<QuestionSummary> = {}): QuestionSummary {
  return {
    id,
    paper_id: 1,
    image_key: null,
    answer_image_key: null,
    regions: [],
    text: `第 ${id} 题`,
    answer: `答案 ${id}`,
    difficulty: 2,
    question_type: '单选题',
    created_at: '2026-01-01T00:00:00.000Z',
    order: id,
    knowledge: ['数与代数'],
    has_content: true,
    ...overrides
  }
}

describe('组卷分值', () => {
  it('平均分配目标分且余数依次 +1', () => {
    expect(distributeScores(10, 100)).toEqual(Array(10).fill(10))
    expect(distributeScores(7, 100)).toEqual([15, 15, 14, 14, 14, 14, 14])
    expect(distributeScores(7, 100).reduce((a, b) => a + b, 0)).toBe(100)
    expect(distributeScores(0, 100)).toEqual([])
    expect(distributeScores(3, 2).reduce((a, b) => a + b, 0)).toBe(3)
  })

  it('支持 0.5 分步进与边界约束', () => {
    expect(roundScore(3.2)).toBe(3)
    expect(roundScore(3.3)).toBe(3.5)
    expect(roundScore(-5)).toBe(0.5)
    expect(roundScore('abc')).toBe(0.5)
    expect(roundScore(2000)).toBe(999)
    expect(formatScore(5)).toBe('5')
    expect(formatScore(2.5)).toBe('2.5')
  })

  it('按题型自动分组并保持题型顺序', () => {
    const paper = composeFromQuestions([
      question(1, { question_type: '解答题' }),
      question(2, { question_type: '单选题' }),
      question(3, { question_type: '填空题' }),
      question(4, { question_type: '单选题' })
    ])
    expect(paper.sections.map((section) => section.title)).toEqual(['一、单选题', '二、填空题', '三、解答题'])
    expect(paper.items.map((item) => item.questionId)).toEqual([2, 4, 3, 1])
    expect(sectionScore(paper, paper.sections[0].id)).toBe(6)
    expect(sectionScore(paper, paper.sections[1].id)).toBe(5)
    expect(composeTotalScore(paper)).toBe(16)
    expect(composeSerials(paper).get(1)).toBe(4)
  })

  it('自动按题型匹配已有大题，未命中时新建；不重复加入', () => {
    const paper = createComposePaper({ title: '单元测验' })
    const first = addQuestionsToCompose(paper, [question(1), question(2, { question_type: '填空题' })])
    expect(first).toEqual([1, 2])
    expect(paper.sections.map((section) => section.title)).toEqual(['一、单选题', '二、填空题'])
    // 再添加单选题应归入已有大题，而不是新建
    addQuestionsToCompose(paper, [question(3, { question_type: '单选题' }), question(1)])
    expect(paper.sections).toHaveLength(2)
    expect(paper.items).toHaveLength(3)
    expect(paper.items.filter((item) => item.sectionId === paper.sections[0].id)).toHaveLength(2)
  })

  it('指定大题时全部加入该大题', () => {
    const paper = createComposePaper()
    const section = addComposeSection(paper, undefined, '一、综合题')
    addQuestionsToCompose(paper, [question(1, { question_type: '解答题' })], section.id)
    expect(paper.sections).toHaveLength(1)
    expect(paper.items[0].sectionId).toBe(section.id)
  })

  it('全卷平均分配至 100 分与单大题统一分值', () => {
    const paper = composeFromQuestions([question(1), question(2), question(3, { question_type: '解答题' })])
    applyEvenScores(paper, 100)
    expect(composeTotalScore(paper)).toBe(100)
    expect(paper.items.map((item) => item.score).reduce((a, b) => a + b, 0)).toBe(100)
    setSectionPerScore(paper, paper.sections[1].id, 20)
    expect(sectionScore(paper, paper.sections[1].id)).toBe(20)
  })

  it('大题内上下移动与跨大题迁移', () => {
    const paper = composeFromQuestions([question(1), question(2), question(3, { question_type: '填空题' })])
    const [single] = paper.sections
    expect(moveComposeItem(paper, 1, 1)).toBe(true)
    expect(orderedItems(paper).map((item) => item.questionId)).toEqual([2, 1, 3])
    expect(moveComposeItem(paper, 2, -1)).toBe(false)
    expect(moveComposeItemToSection(paper, 3, single.id)).toBe(true)
    expect(orderedItems(paper).filter((item) => item.sectionId === single.id)).toHaveLength(3)
  })
})

describe('分卷与大题结构', () => {
  it('中文序号', () => {
    expect(chineseNumeral(1)).toBe('一')
    expect(chineseNumeral(10)).toBe('十')
    expect(chineseNumeral(12)).toBe('十二')
    expect(chineseNumeral(21)).toBe('二十一')
  })

  it('去掉大题前缀得到题型名', () => {
    expect(stripSectionNumber('一、单选题')).toBe('单选题')
    expect(stripSectionNumber('三、解答题（共 30 分）')).toBe('解答题（共 30 分）')
    expect(stripSectionNumber('新大题')).toBe('新大题')
  })

  it('新增分卷、移动大题、删除分卷连同题目一起移除', () => {
    const paper = createComposePaper()
    const first = paper.volumes[0]
    const sectionA = addComposeSection(paper, first.id, '一、选择题')
    addQuestionsToCompose(paper, [question(1)], sectionA.id)
    const sectionB = addComposeSection(paper, first.id, '二、非选择题')
    addQuestionsToCompose(paper, [question(2, { question_type: '解答题' })], sectionB.id)
    const second = addComposeVolume(paper)
    expect(paper.volumes).toHaveLength(2)
    expect(second.title).toBe('第Ⅱ卷')
    expect(moveComposeSection(paper, sectionB.id, second.id)).toBe(true)
    expect(paper.sections.find((section) => section.id === sectionB.id)?.volumeId).toBe(second.id)
    removeComposeSection(paper, sectionB.id)
    expect(paper.items.map((item) => item.questionId)).toEqual([1])
    removeComposeVolume(paper, second.id)
    // 只剩一个分卷时不允许删除
    removeComposeVolume(paper, first.id)
    expect(paper.volumes).toHaveLength(1)
  })
})

describe('试卷分析', () => {
  it('统计总分、题型分布、难度分布与细目表，并标记缺失题目', () => {
    const paper = composeFromQuestions([
      question(1, { question_type: '单选题', difficulty: 1 }),
      question(2, { question_type: '单选题', difficulty: 3 }),
      question(3, { question_type: '解答题', difficulty: 2, knowledge: ['图形与几何'] })
    ])
    paper.items.push({ questionId: 999, sectionId: paper.sections[0].id, score: 4 })
    const map = new Map([
      [1, question(1, { difficulty: 1 })],
      [2, question(2, { difficulty: 3 })],
      [3, question(3, { question_type: '解答题', difficulty: 2, knowledge: ['图形与几何'] })]
    ])
    const analysis = analyzeCompose(paper, map)
    expect(analysis.count).toBe(4)
    expect(analysis.missingCount).toBe(1)
    expect(analysis.totalScore).toBe(composeTotalScore(paper))
    expect(analysis.typeDist.find((item) => item.type === '单选题')?.count).toBe(2)
    expect(analysis.typeDist.find((item) => item.type === '其他')?.count).toBe(1)
    expect(analysis.details.map((row) => row.serial)).toEqual([1, 2, 3, 4])
    // 追加的缺失题（999）排在单选题大题末尾，因此细目表第 3 行是缺失题
    expect(analysis.details[2].questionId).toBe(999)
    expect(analysis.details[2].missing).toBe(true)
    expect(analysis.details[3].knowledge).toEqual(['图形与几何'])
    expect(analysis.avgDifficulty).not.toBeNull()
    expect(analysis.difficultyLabel).toBeTruthy()
  })
})

describe('草稿归一化', () => {
  it('脏数据按默认值补齐并丢弃无效条目', () => {
    const raw = {
      activeId: 'nope',
      papers: [
        {
          id: 'p1',
          title: '期末卷',
          flags: { mainTitle: false, scoreTable: 'yes' },
          options: {
            pageSize: 'B5',
            fontSize: 'sihao',
            answerPosition: 'endOfPaper',
            answerFields: { difficulty: true }
          },
          volumes: [{ id: 'v1', title: '第Ⅰ卷', note: '' }],
          sections: [{ id: 's1', volumeId: 'missing', title: '一、单选题' }],
          items: [
            { questionId: 1, sectionId: 's1', score: 5 },
            { questionId: 1, sectionId: 's1', score: 5 },
            { questionId: 'x', sectionId: 's1', score: 5 }
          ]
        },
        { id: 'bad' },
        null
      ]
    }
    const state = normalizeComposeState(raw)
    expect(state).not.toBeNull()
    const paper = state!.papers[0]
    expect(state!.activeId).toBe('p1')
    expect(paper.flags.mainTitle).toBe(false)
    expect(paper.flags.scoreTable).toBe(false)
    expect(paper.options.pageSize).toBe('A4')
    expect(paper.options.fontSize).toBe('sihao')
    expect(paper.options.answerPosition).toBe('endOfPaper')
    expect(paper.options.answerFields.answer).toBe(true)
    expect(paper.options.answerFields.difficulty).toBe(true)
    expect(paper.sections[0].volumeId).toBe('v1')
    expect(paper.items).toHaveLength(1)
    expect(normalizeComposeState({ papers: [] })).toBeNull()
    expect(normalizeComposeState('bad')).toBeNull()
  })

  it('复制组卷草稿会重新生成所有 id，题目与分值保持不变', () => {
    const source = composeFromQuestions([question(1), question(2, { question_type: '填空题' })], '原卷')
    source.volumes[0].title = '第Ⅰ卷'
    source.sections[0].note = '注释'
    const copy = duplicateComposePaper(source)
    expect(copy.id).not.toBe(source.id)
    expect(copy.title).toBe('原卷（副本）')
    expect(copy.volumes[0].id).not.toBe(source.volumes[0].id)
    expect(copy.sections.map((section) => section.id)).not.toEqual(source.sections.map((section) => section.id))
    expect(copy.sections.every((section) => copy.volumes.some((volume) => volume.id === section.volumeId))).toBe(true)
    expect(copy.sections[0].note).toBe('注释')
    expect(copy.items.map((item) => item.questionId)).toEqual([1, 2])
    expect(copy.items.every((item) => copy.sections.some((section) => section.id === item.sectionId))).toBe(true)
    // 修改副本不应影响原草稿
    copy.items[0].score = 99
    expect(source.items[0].score).not.toBe(99)
  })

  it('createComposePaper 保证至少有一个分卷', () => {
    const paper = createComposePaper({ volumes: [] })
    expect(paper.volumes).toHaveLength(1)
    expect(createComposeVolume('x').title).toBe('x')
  })
})
