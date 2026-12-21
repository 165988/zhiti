import JSZip from 'jszip'
import {
  difficultyLabel,
  type ComposeExportOptions,
  type ComposePageSize,
  type ComposePaper,
  type Question
} from '../types'
import { composeSerials, examInfoLine, formatScore, orderedVolumes, sectionScore } from './compose'
import { renderAnswerBlock, renderQuestionBlock } from './contentRender'
import { dataUrlToBytes, sanitizeFileName } from './image'
import type { ComposeExportHooks, ComposeExportResult, ComposeProgress } from './composePdf'

const TWIPS_PER_MM = 1440 / 25.4
const EMU_PER_TWIP = 635
const FONT = 'SimSun'

const PAGE_MM: Record<ComposePageSize, { w: number; h: number; cols: 1 | 2 }> = {
  A4: { w: 210, h: 297, cols: 1 },
  '16K': { w: 195, h: 270, cols: 1 },
  A4_2COL: { w: 297, h: 210, cols: 2 },
  A3_2COL: { w: 420, h: 297, cols: 2 },
  B4_2COL: { w: 364, h: 257, cols: 2 },
  '8K_2COL': { w: 370, h: 260, cols: 2 }
}

const FONT_PT: Record<ComposeExportOptions['fontSize'], number> = {
  wuhao: 10.5,
  xiaosi: 12,
  sihao: 14,
  sanhao: 16
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function mmToTwips(mm: number): number {
  return Math.round(mm * TWIPS_PER_MM)
}

interface ParaOptions {
  sizePt?: number
  bold?: boolean
  /** 十六进制颜色，不带 # */
  color?: string
  align?: 'left' | 'center' | 'right'
  spacingBefore?: number
  spacingAfter?: number
  line?: number
  indentLeft?: number
}

/** 段落 XML：支持多行文本（\n → w:br） */
function paragraph(text: string, options: ParaOptions = {}): string {
  const size = Math.round((options.sizePt ?? 12) * 2)
  const align = options.align ?? 'left'
  const spacing = [
    `w:before="${options.spacingBefore ?? 0}"`,
    `w:after="${options.spacingAfter ?? 80}"`,
    `w:line="${options.line ?? 360}"`,
    'w:lineRule="auto"'
  ].join(' ')
  const ind = options.indentLeft ? `<w:ind w:left="${options.indentLeft}"/>` : ''
  const lines = text.replace(/\r/g, '').split('\n')
  const runs = lines.map((line) => `<w:t xml:space="preserve">${escapeXml(line)}</w:t>`).join('<w:br/>')
  return [
    '<w:p>',
    `<w:pPr><w:spacing ${spacing}/>${ind}<w:jc w:val="${align}"/></w:pPr>`,
    '<w:r>',
    `<w:rPr><w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}"/>${
      options.bold ? '<w:b/><w:bCs/>' : ''
    }<w:color w:val="${options.color ?? '1a1a1a'}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>`,
    runs,
    '</w:r>',
    '</w:p>'
  ].join('')
}

function pageBreak(): string {
  return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
}

/** 图片段落 XML：cx/cy 为 EMU */
function imageParagraph(relId: string, docPrId: number, name: string, cx: number, cy: number): string {
  const cxInt = Math.max(1, Math.round(cx))
  const cyInt = Math.max(1, Math.round(cy))
  return [
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="left"/></w:pPr>',
    '<w:r><w:rPr><w:noProof/></w:rPr><w:drawing>',
    '<wp:inline distT="0" distB="0" distL="0" distR="0">',
    `<wp:extent cx="${cxInt}" cy="${cyInt}"/>`,
    '<wp:effectExtent l="0" t="0" r="0" b="0"/>',
    `<wp:docPr id="${docPrId}" name="${escapeXml(name)}"/>`,
    '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>',
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">',
    '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">',
    '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">',
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${escapeXml(name)}"/><pic:cNvPicPr/></pic:nvPicPr>`,
    `<pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`,
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cxInt}" cy="${cyInt}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`,
    '</pic:pic>',
    '</a:graphicData>',
    '</a:graphic>',
    '</wp:inline></w:drawing></w:r></w:p>'
  ].join('')
}

/** 无框线、四边单线的表格（誊分栏） */
function scoreTable(rows: string[][], widths: number[]): string {
  const totalWidth = widths.reduce((sum, value) => sum + value, 0)
  const grid = widths.map((width) => `<w:gridCol w:w="${Math.round(width)}"/>`).join('')
  const border = (side: string) => `<w:${side} w:val="single" w:sz="6" w:space="0" w:color="333333"/>`
  const borders = `<w:tblBorders>${border('top')}${border('left')}${border('bottom')}${border('right')}${border('insideH')}${border('insideV')}</w:tblBorders>`
  const rowXml = rows
    .map((cells, rowIndex) => {
      const cellsXml = cells
        .map((text, colIndex) => {
          const width = Math.round(widths[colIndex] ?? 0)
          const height = rowIndex === 0 ? 520 : 640
          const size = 21
          return [
            `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>`,
            `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${height}" w:lineRule="atLeast"/><w:jc w:val="center"/></w:pPr>`,
            `<w:r><w:rPr><w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`,
            '</w:p></w:tc>'
          ].join('')
        })
        .join('')
      return `<w:tr>${cellsXml}</w:tr>`
    })
    .join('')
  return `<w:tbl><w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/>${borders}<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rowXml}</w:tbl>`
}

interface MediaEntry {
  name: string
  ext: string
  bytes: Uint8Array
  relId: string
}

/**
 * 组卷导出 Word（.docx）：
 * 卷头、分卷、大题、分值与答案字段为原生可编辑文字；题目正文与答案主体以高清排版图嵌入，
 * 保证公式、图形与 PDF 版式一致（与扩展的「公式格式：图片」口径一致）。
 */
export async function exportComposeDocx(
  paper: ComposePaper,
  questionMap: Map<number, Question>,
  hooks: ComposeExportHooks = {}
): Promise<ComposeExportResult> {
  const options = paper.options
  const warnings: string[] = []
  const serials = composeSerials(paper)
  const spec = PAGE_MM[options.pageSize] ?? PAGE_MM.A4
  const pageWTw = mmToTwips(spec.w)
  const pageHTw = mmToTwips(spec.h)
  const marginMm = spec.cols === 2 ? 12 : 15
  const marginXTw = mmToTwips(marginMm)
  const marginTopTw = mmToTwips(14)
  const marginBottomTw = mmToTwips(14)
  const contentWTw = pageWTw - marginXTw * 2
  const colSpaceTw = spec.cols === 2 ? mmToTwips(9) : 0
  const colWTw = spec.cols === 2 ? Math.floor((contentWTw - colSpaceTw) / 2) : contentWTw
  const colEmu = Math.round(colWTw * EMU_PER_TWIP)

  const fontPt = FONT_PT[options.fontSize] ?? 12
  // 题目文档以 764px 版心 + 15px 字号排版；换算到列宽（twips → pt）得到使字号贴近所选 pt 的倍率
  const basePt = ((colWTw / 20) * 15) / 764
  const fontScale = Math.min(2.5, Math.max(0.5, fontPt / basePt))
  const targetPx = Math.min(1600, Math.max(700, Math.round(colWTw / 7)))

  const body: string[] = []
  const media: MediaEntry[] = []
  let relSeq = 1
  let docPrSeq = 1

  /** 把 canvas 以 JPEG 加入 media 并返回 relId；cx 为显示宽度（EMU） */
  function addCanvas(canvas: HTMLCanvasElement, cx: number): { relId: string; cy: number } {
    const bytes = dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.92))
    relSeq += 1
    const relId = `rId${relSeq}`
    const name = `image${media.length + 1}.jpg`
    media.push({ name, ext: 'jpg', bytes, relId })
    const cy = Math.round((cx * canvas.height) / Math.max(1, canvas.width))
    return { relId, cy }
  }

  function appendImage(canvas: HTMLCanvasElement, cx: number): void {
    const id = ++docPrSeq
    const { relId, cy } = addCanvas(canvas, cx)
    body.push(imageParagraph(relId, id, `image${id}.jpg`, cx, cy))
  }

  const pushParagraph = (text: string, paraOptions?: ParaOptions): void => {
    if (!text.trim()) return
    body.push(paragraph(text, paraOptions))
  }

  /* ---------------- 卷头 ---------------- */
  if (paper.flags.secretMark && paper.secretMark.trim()) {
    pushParagraph(paper.secretMark, { sizePt: Math.max(9, fontPt * 0.92), bold: true, spacingAfter: 40 })
  }
  if (paper.flags.mainTitle) {
    pushParagraph(paper.title || '试卷', {
      sizePt: Math.max(16, fontPt * 1.45),
      bold: true,
      align: 'center',
      spacingAfter: 60
    })
  }
  if (paper.flags.subTitle) {
    pushParagraph(paper.subtitle, {
      sizePt: Math.max(9, fontPt * 0.95),
      align: 'center',
      color: '555555',
      spacingAfter: 40
    })
  }
  if (paper.flags.examInfo) {
    pushParagraph(examInfoLine(paper), { sizePt: Math.max(9, fontPt * 0.9), align: 'center', spacingAfter: 40 })
  }
  if (paper.flags.studentInfo) {
    pushParagraph('姓名：____________　　班级：____________　　考号：____________', {
      sizePt: Math.max(9, fontPt * 0.95),
      align: 'center',
      spacingAfter: 80
    })
  }
  if (paper.flags.scoreTable) {
    const sections = orderedVolumes(paper)
      .flatMap((entry) => entry.sections)
      .filter((section) => paper.items.some((item) => item.sectionId === section.id))
    if (sections.length) {
      const weights = [1.3, ...sections.map(() => 1), 1]
      const totalUnits = weights.reduce((sum, value) => sum + value, 0)
      const widths = weights.map((unit) => (contentWTw * unit) / totalUnits)
      const header = [
        '题号',
        ...sections.map((section, index) => {
          const matched = section.title.match(/^\s*([一二三四五六七八九十]+|\d+)\s*[、.．]?/)
          return matched?.[1] ?? String(index + 1)
        }),
        '总分'
      ]
      const blank = ['得分', ...sections.map(() => ''), '']
      body.push(scoreTable([header, blank], widths))
      body.push(paragraph('', { spacingAfter: 60 }))
    }
  }
  if (paper.flags.notice && paper.notice.trim()) {
    pushParagraph(`注意事项：\n${paper.notice.trim()}`, {
      sizePt: Math.max(9, fontPt * 0.88),
      color: '555555',
      spacingAfter: 80
    })
  }

  /* ---------------- 答案区字段 ---------------- */
  const appendAnswerText = (question: Question, serial?: number): void => {
    const fields = options.answerFields
    const lines: string[] = []
    if (fields.difficulty) lines.push(`难度：${difficultyLabel(question.difficulty)}`)
    if (fields.knowledge && question.knowledge.length) lines.push(`知识点：${question.knowledge.join('、')}`)
    if (!lines.length) return
    lines.forEach((line, index) => {
      const prefix = index === 0 && serial !== undefined ? `${serial}. ` : ''
      pushParagraph(`${prefix}${line}`, {
        sizePt: Math.max(9, fontPt * 0.9),
        color: index === 0 ? '1a1a1a' : '555555',
        spacingAfter: 40
      })
    })
  }

  const appendAnswerImage = async (question: Question, serial?: number): Promise<boolean> => {
    const fields = options.answerFields
    if (!fields.answer) return false
    if (serial !== undefined && !fields.difficulty && !fields.knowledge) {
      pushParagraph(`${serial}.`, { sizePt: Math.max(9, fontPt * 0.92), bold: true, spacingAfter: 30 })
    }
    const rendered = await renderAnswerBlock(question, targetPx, { fontScale })
    if (rendered.canvas && rendered.canvas.height > 0) {
      appendImage(rendered.canvas, colEmu)
      return true
    }
    if (question.answer.trim()) {
      pushParagraph(`参考答案：${question.answer.trim()}`, {
        sizePt: Math.max(9, fontPt * 0.9),
        spacingAfter: 60,
        indentLeft: Math.round(colWTw * 0.05)
      })
    }
    return false
  }

  const appendExplanation = (question: Question): void => {
    if (!options.answerFields.explanation) return
    if (!question.analysis.trim()) return
    pushParagraph(`解析：${question.analysis.trim()}`, {
      sizePt: Math.max(9, fontPt * 0.9),
      color: '555555',
      spacingAfter: 60
    })
  }

  /* ---------------- 正文：分卷 → 大题 → 题目 ---------------- */
  const totalItems = paper.items.length
  let processed = 0
  const report = (): void => {
    const payload: ComposeProgress = {
      label: `正在排版 Word ${processed}/${totalItems} 题`,
      done: processed,
      total: totalItems
    }
    hooks.onProgress?.(payload)
  }

  for (const { volume, sections } of orderedVolumes(paper)) {
    if (!sections.length) continue
    if (paper.flags.volumeSection && volume.title.trim()) {
      pushParagraph(volume.title.trim(), {
        sizePt: Math.max(12, fontPt * 1.12),
        bold: true,
        align: 'center',
        spacingBefore: 160,
        spacingAfter: 40
      })
    }
    if (paper.flags.volumeSection && volume.note.trim()) {
      pushParagraph(volume.note.trim(), {
        sizePt: Math.max(9, fontPt * 0.9),
        align: 'center',
        color: '555555',
        spacingAfter: 60
      })
    }

    for (const section of sections) {
      if (paper.flags.sectionTitle) {
        const score = sectionScore(paper, section.id)
        const title = `${section.title.trim()}${score > 0 ? `（共 ${formatScore(score)} 分）` : ''}`
        pushParagraph(title, {
          sizePt: Math.max(10.5, fontPt * 1.06),
          bold: true,
          spacingBefore: 140,
          spacingAfter: 40
        })
      }
      if (section.note.trim()) {
        pushParagraph(section.note.trim(), {
          sizePt: Math.max(9, fontPt * 0.88),
          color: '555555',
          spacingAfter: 40
        })
      }
      if (paper.flags.sectionScoreArea) {
        pushParagraph('评卷人：__________　　得分：__________', {
          sizePt: Math.max(9, fontPt * 0.85),
          color: '555555',
          spacingAfter: 60
        })
      }

      for (const item of paper.items) {
        if (item.sectionId !== section.id) continue
        const serial = serials.get(item.questionId) ?? 0
        processed += 1
        report()
        const question = questionMap.get(item.questionId)
        if (!question) {
          warnings.push(`第 ${serial} 题的题目已不存在，已跳过`)
          continue
        }

        if (options.sourcePosition === 'beforeContent' && hooks.sourceOf) {
          const source = hooks.sourceOf(question.id)
          if (source) {
            pushParagraph(source, { sizePt: Math.max(8.5, fontPt * 0.85), color: '555555', spacingAfter: 0 })
          }
        }

        const rendered = await renderQuestionBlock(question, { showAnswer: false, fontScale }, targetPx)
        pushParagraph(`${serial}.（${formatScore(item.score)}分）`, {
          sizePt: Math.max(9, fontPt * 0.92),
          bold: true,
          spacingBefore: 80,
          spacingAfter: 0
        })
        if (rendered.canvas && rendered.canvas.height > 0) {
          appendImage(rendered.canvas, colEmu)
        } else {
          warnings.push(`第 ${serial} 题未能按题目文档排版（${rendered.error || '排版失败'}），Word 中仅保留题干文字`)
          pushParagraph(question.text || '（无题干文字）', {
            sizePt: fontPt,
            spacingAfter: 60,
            indentLeft: Math.round(colWTw * 0.05)
          })
        }

        if (options.answerPosition === 'afterQuestion') {
          if (options.sourcePosition === 'withAnswer' && hooks.sourceOf) {
            const source = hooks.sourceOf(question.id)
            if (source) {
              pushParagraph(source, { sizePt: Math.max(8.5, fontPt * 0.85), color: '555555', spacingAfter: 20 })
            }
          }
          appendAnswerText(question)
          await appendAnswerImage(question)
          appendExplanation(question)
          pushParagraph('', { spacingAfter: 40 })
        }
      }
    }
  }

  /* ---------------- 卷尾答案 ---------------- */
  if (options.answerPosition === 'endOfPaper') {
    body.push(pageBreak())
    pushParagraph('参考答案', {
      sizePt: Math.max(13, fontPt * 1.25),
      bold: true,
      align: 'center',
      spacingAfter: 120
    })
    for (const { sections } of orderedVolumes(paper)) {
      for (const section of sections) {
        for (const item of paper.items) {
          if (item.sectionId !== section.id) continue
          const question = questionMap.get(item.questionId)
          if (!question) continue
          const serial = serials.get(item.questionId) ?? 0
          if (options.sourcePosition === 'withAnswer' && hooks.sourceOf) {
            const source = hooks.sourceOf(question.id)
            if (source) {
              pushParagraph(source, { sizePt: Math.max(8.5, fontPt * 0.85), color: '555555', spacingAfter: 10 })
            }
          }
          appendAnswerText(question, serial)
          await appendAnswerImage(question)
          appendExplanation(question)
          pushParagraph('', { spacingAfter: 60 })
        }
      }
    }
  }

  /* ---------------- 页面设置 ---------------- */
  const columnsXml =
    spec.cols === 2 ? `<w:cols w:num="2" w:space="${colSpaceTw}" w:equalWidth="1"/>` : '<w:cols w:space="720"/>'
  const orient = spec.cols === 2 ? ' w:orient="landscape"' : ''
  const sectPr = [
    '<w:sectPr>',
    `<w:pgSz w:w="${pageWTw}" w:h="${pageHTw}"${orient}/>`,
    `<w:pgMar w:top="${marginTopTw}" w:right="${marginXTw}" w:bottom="${marginBottomTw}" w:left="${marginXTw}" w:header="720" w:footer="720" w:gutter="0"/>`,
    columnsXml,
    '<w:docGrid w:linePitch="312"/>',
    '</w:sectPr>'
  ].join('')

  const documentXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">',
    '<w:body>',
    ...body,
    sectPr,
    '</w:body></w:document>'
  ].join('')

  const stylesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '<w:docDefaults><w:rPrDefault><w:rPr>',
    `<w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}" w:cs="${FONT}"/>`,
    '<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault>',
    '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault>',
    '</w:docDefaults>',
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>',
    '</w:styles>'
  ].join('')

  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default Extension="jpg" ContentType="image/jpeg"/>',
    '<Default Extension="jpeg" ContentType="image/jpeg"/>',
    '<Default Extension="png" ContentType="image/png"/>',
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    '</Types>'
  ].join('')

  const rootRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
    '</Relationships>'
  ].join('')

  const docRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    ...media.map(
      (entry) =>
        `<Relationship Id="${entry.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${entry.name}"/>`
    ),
    '</Relationships>'
  ].join('')

  const zip = new JSZip()
  zip.file('[Content_Types].xml', contentTypes)
  zip.folder('_rels')!.file('.rels', rootRels)
  const word = zip.folder('word')!
  word.file('document.xml', documentXml)
  word.file('styles.xml', stylesXml)
  word.folder('_rels')!.file('document.xml.rels', docRels)
  const mediaFolder = word.folder('media')!
  for (const entry of media) mediaFolder.file(entry.name, entry.bytes)

  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  })
  const fileName = sanitizeFileName(options.fileName.trim() || paper.title || '试卷')
  return { blob, filename: `${fileName}.docx`, warnings }
}
