import type { AiSettings } from './ai/types'

/** 试卷原始文件的载体类型；旧数据缺省视为 pdf；混合导入（多个不同类型文件）为 mixed */
export type PaperSourceType = 'pdf' | 'docx' | 'image' | 'mixed'

export interface Paper {
  id: number
  title: string
  year: number
  subject: string
  grade: string
  created_at: string
  page_count: number
  source_name?: string
  source_type?: PaperSourceType
}

export type PaperFontFamily = 'serif' | 'sans'
export type PaperTextAlign = 'left' | 'center' | 'right'
/** 区域替换形态：replace = 白底覆盖后写新文字；blank = 只用白底擦除 */
export type PaperRegionMode = 'replace' | 'blank'

/**
 * 原卷任意区域替换：只作用于 PDF / 扫描件试卷的某一页，
 * 用白底覆盖 bbox 区域后写入新文字（或仅擦除），其余内容保持不变。
 */
export interface PaperRegionOverride {
  /** 同一试卷内唯一标识；旧大标题迁移项固定为 'title' */
  id: string
  mode: PaperRegionMode
  text: string
  /** 替换所在页码（1 起） */
  page: number
  /** 原卷页面上的归一化矩形 [x, y, w, h]，原点在左上角 */
  bbox: [number, number, number, number]
  fontFamily: PaperFontFamily
  /** 字号占页面高度的比例（0.02~0.2） */
  fontSize: number
  bold: boolean
  align: PaperTextAlign
  updatedAt?: string
}

/** 归一化坐标：0~1，原点在页面左上角 */
export interface Region {
  page: number
  x: number
  y: number
  w: number
  h: number
}

/** TipTap / ProseMirror 文档节点（结构松散，便于兼容不同版本） */
export interface ContentNode {
  type: string
  text?: string
  attrs?: Record<string, any>
  content?: ContentNode[]
  marks?: Array<{ type: string; attrs?: Record<string, any> }>
}

/** 结构化题目内容：paragraph / mathInline / mathBlock / figure */
export interface ContentDoc {
  type: 'doc'
  content?: ContentNode[]
}

/** 参考答案文本块 */
export interface AnswerTextBlock {
  type: 'text'
  /** 已带 LaTeX 定界符的文本行（行内 $...$，独立公式 $$...$$） */
  text: string
}

/** 参考答案图片块：只记录裁剪坐标，渲染时从 answerImage 截取，不重复存图 */
export interface AnswerImageBlock {
  type: 'image'
  /** 相对答案原图的归一化裁剪框 [x, y, w, h] */
  bbox: [number, number, number, number]
  /** 图片显示宽度占答案区宽度的比例（0.1~1） */
  width: number
  align: 'left' | 'center' | 'right'
  /** 横向位置：0 贴左、1 贴右，按图片两侧空余宽度的比例；缺省时按 align 显示 */
  offsetX?: number
  /** 与上一张图片排在同一行（两侧宽度放得下时才生效） */
  sameRow?: boolean
  /** 图片上方间距（行数，0~3） */
  gapBefore?: number
}

export type AnswerBlock = AnswerTextBlock | AnswerImageBlock

/** 图文块：题目区与答案区共用同一套展示与调整（文字走 renderMathText，图片走 FigureBlock） */
export interface RichTextBlock {
  type: 'text'
  text: string
}

export interface RichImageBlock {
  type: 'image'
  /** 已裁好的图片（题目图形）；没有时按 bbox 从原图裁剪显示（答案图片块） */
  src?: string
  bbox?: [number, number, number, number] | null
  width: number
  align: 'left' | 'center' | 'right'
  /** 横向位置：0 贴左、1 贴右，按图片两侧空余宽度的比例；缺省时按 align 显示 */
  offsetX?: number
  /** 与上一张图片排在同一行（两侧宽度放得下时才生效） */
  sameRow?: boolean
  gapBefore?: number
  unresolved?: boolean
}

export type RichBlock = RichTextBlock | RichImageBlock

/** 题目列表用摘要：不含图片字节与题目文档，避免题库全量把图片读进内存 */
export interface QuestionSummary {
  id: number
  paper_id: number | null
  /** 题目图片的媒体引用（media/<uuid>.<ext>），由仓库层按需解析 */
  image_key: string | null
  /** 参考答案图片的媒体引用 */
  answer_image_key: string | null
  regions: Region[]
  /** 题干纯文本（用于搜索、AI 分析与导出兜底） */
  text: string
  answer: string
  /** 难度 1-5 */
  difficulty: number
  question_type: string
  created_at: string
  order: number
  knowledge: string[]
  /** 是否已有可导出的题目文档（与 hasContentDoc 同义，列表查询不读 content） */
  has_content: boolean
}

export interface Question extends QuestionSummary {
  /** AI 题目理解；仅详情返回，列表摘要不含此长文本 */
  analysis: string
  /** 题目图片（dataURL，多区域时纵向拼接），按需从媒体文件解析 */
  image: string
  /** 参考答案原图（压缩后的 dataURL）；识别成文字后仍保留备查 */
  answerImage?: string
  /** 参考答案结构化块（文字 + 图片），answer 由其派生；旧数据无此字段 */
  answerBlocks?: AnswerBlock[]
  /** 结构化内容；为空表示尚未识别，仍按原图展示 */
  content?: ContentDoc
}

export interface KnowledgePoint {
  id: number
  name: string
  parent_id: number | null
  subject: string
}

export type {
  AiCredentialChange,
  AiCredentialState,
  AiEndpointDraft,
  AiModel,
  AiModelSelection,
  AiModality,
  AiProviderConfig,
  AiProtocol,
  AiRoute,
  AiSettings
} from './ai/types'

export interface AppSettings {
  ai: AiSettings
}

export interface ExportOptions {
  title: string
  subtitle: string
  showAnswer: boolean
  onePerPage: boolean
  showNumber: boolean
  pageSize: 'a4' | 'letter'
  margin: number
  scale: number
  fileName: string
}

/* ------------------------------------------------------------------ */
/* 组卷：分卷 → 大题 → 题目，附带卷头、分值、答案与导出排版设置          */
/* ------------------------------------------------------------------ */

/** 组卷纸张：纵版单栏 / 横版双栏（与教辅组卷常用开本对齐） */
export type ComposePageSize = 'A4' | '16K' | 'A4_2COL' | 'A3_2COL' | 'B4_2COL' | '8K_2COL'
/** 正文字号：五号 10.5pt / 小四 12pt / 四号 14pt / 三号 16pt */
export type ComposeFontSize = 'wuhao' | 'xiaosi' | 'sihao' | 'sanhao'
/** 答案位置：不显示 / 题后 / 卷尾 */
export type ComposeAnswerPosition = 'none' | 'afterQuestion' | 'endOfPaper'
/** 试题来源显示：不显示 / 题文前 / 答案处 */
export type ComposeSourcePosition = 'none' | 'beforeContent' | 'withAnswer'

/** 卷头各区块开关（对应组卷版式中的可显示元素） */
export interface ComposeHeaderFlags {
  mainTitle: boolean
  subTitle: boolean
  secretMark: boolean
  examInfo: boolean
  studentInfo: boolean
  scoreTable: boolean
  notice: boolean
  volumeSection: boolean
  sectionTitle: boolean
  sectionScoreArea: boolean
}

/** 答案区附带字段的显示开关；答案位置为「不显示」时全部不生效 */
export interface ComposeAnswerFields {
  difficulty: boolean
  knowledge: boolean
  answer: boolean
  explanation: boolean
}

export interface ComposeExportOptions {
  pageSize: ComposePageSize
  fontSize: ComposeFontSize
  answerPosition: ComposeAnswerPosition
  answerFields: ComposeAnswerFields
  sourcePosition: ComposeSourcePosition
  /** 导出文件名（不含扩展名），为空时跟随试卷标题 */
  fileName: string
}

/** 分卷：如「第Ⅰ卷（选择题）」「第Ⅱ卷（非选择题）」 */
export interface ComposeVolume {
  id: string
  title: string
  note: string
}

/** 大题：隶属于某个分卷，题目按顺序归入 */
export interface ComposeSection {
  id: string
  volumeId: string
  title: string
  note: string
}

/** 组卷中的一道题：记录题目 id、所属大题与分值 */
export interface ComposeItem {
  questionId: number
  sectionId: string
  score: number
}

/** 一份组卷草稿 */
export interface ComposePaper {
  id: string
  title: string
  subtitle: string
  secretMark: string
  /** 考试时长，如「90 分钟」 */
  examDuration: string
  /** 考试范围，如「第一至第四单元」 */
  examRange: string
  proposer: string
  /** 注意事项（可多行） */
  notice: string
  flags: ComposeHeaderFlags
  volumes: ComposeVolume[]
  sections: ComposeSection[]
  items: ComposeItem[]
  options: ComposeExportOptions
  createdAt: string
  updatedAt: string
}

export const GRADES = [
  '一年级',
  '二年级',
  '三年级',
  '四年级',
  '五年级',
  '六年级',
  '七年级',
  '八年级',
  '九年级',
  '高一',
  '高二',
  '高三'
]
export const QUESTION_TYPES = [
  '单选题',
  '多选题',
  '填空题',
  '判断题',
  '解答题',
  '计算题',
  '实验题',
  '阅读理解',
  '作文题',
  '其他'
]

export const DIFFICULTY_LABELS: Record<number, string> = {
  1: '简单',
  2: '中等',
  3: '很难',
  4: '易错题'
}

/** 难度文案；旧数据里的 1-5 旧档位可能落在新档位之外，统一显示为「未设置」 */
export function difficultyLabel(level: number): string {
  return DIFFICULTY_LABELS[level] ?? '未设置'
}

export const TYPE_BADGE_CLASS: Record<string, string> = {
  单选题: 'badge-blue',
  多选题: 'badge-indigo',
  填空题: 'badge-teal',
  判断题: 'badge-amber',
  解答题: 'badge-violet',
  计算题: 'badge-cyan',
  实验题: 'badge-orange',
  阅读理解: 'badge-pink',
  作文题: 'badge-rose',
  其他: 'badge-gray'
}
