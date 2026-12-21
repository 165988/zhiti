import { invoke } from '@tauri-apps/api/core'
import { toArrayBuffer } from '../services/media'
import { arrayBufferToBase64 } from './base64'

/**
 * 借助本机安装的 Word 或 LibreOffice 把 .docx 无界面转成 PDF，
 * 之后完全复用现有 PDF 渲染链路，页面大小与排版按原文档保留。
 * 本机没装任何转换器或转换失败时返回 null，由调用方退回 docx-preview 渲染。
 */
export async function convertDocxToPdf(bytes: ArrayBuffer): Promise<ArrayBuffer | null> {
  try {
    const converted = await invoke<ArrayBuffer | Uint8Array>('docx_to_pdf', {
      dataBase64: arrayBufferToBase64(bytes)
    })
    const buffer = toArrayBuffer(converted)
    return buffer.byteLength > 0 ? buffer : null
  } catch {
    return null
  }
}
