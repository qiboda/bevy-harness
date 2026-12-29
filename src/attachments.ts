import type { AgentAttachment, AgentAttachmentInfo } from './types'
import type { CodeExcerpt } from './codePosition'
import { fileName, previewPath } from './sourceNavigation.ts'

const MiB = 1024 * 1024
const maxText = 256 * 1024

export type SourceQuote =
  | { kind: 'file' | 'diff'; path: string; text: string }
  | ({ kind: 'selection' | 'symbol'; path: string } & CodeExcerpt)

// Only info and data enter the existing attachment protocol.
export type DraftAttachment = AgentAttachment & { sourceLabel?: string }

function capacity(count: number, bytes: number) {
  if (count > 8) throw Error('每轮最多添加 8 个附件，含代码引用')
  if (bytes > 10 * MiB) throw Error('附件总大小不能超过 10 MiB')
}

function sourceAttachment(quote: SourceQuote): DraftAttachment {
  const { kind, text } = quote
  const path = previewPath(quote.path)
  if (!path || path.startsWith('/') || /[:\\\p{Cc}]/u.test(path) || path.split('/').includes('..'))
    throw Error('引用路径无效')
  if (!text.trim() || text.includes('\0')) throw Error('请引用非空文本')
  const external = quote.path.startsWith(':dep/')
  const scope = external ? '依赖源码（只读）' : '项目文件'
  const label = { file: '完整文件', diff: 'Lore 差异', selection: '选区', symbol: '符号' }[kind]
  let detail = label
  let position = ''
  if ('line' in quote) {
    const { line, column, endLine, endColumn } = quote
    const last = endColumn === 1 && endLine > line ? endLine - 1 : endLine
    const lines = last === line ? 'L' + line : 'L' + line + '–' + last
    detail = quote.name ? lines + ' · ' + quote.name : lines
    position = ' · ' + line + ':' + column + '–' + endLine + ':' + endColumn + '（UTF-16，结束位置不含）'
    if (quote.name) position += ' · ' + JSON.stringify(quote.name)
  }
  const sourceLabel = scope + ' · ' + path
  const data = scope + ' · ' + label + ' · ' + JSON.stringify(path) + position + '\n\n' + text
  const name = Array.from((fileName(path) + ' · ' + detail).replace(/[/\\:\p{Cc}]/gu, ' '))
    .slice(0, 255)
    .join('')
  const bytes = new TextEncoder().encode(data).length
  return { info: { name, mimeType: 'text/plain', bytes }, data, sourceLabel }
}

export function appendQuotes(existing: DraftAttachment[], quotes: SourceQuote[]) {
  const next = [...existing]
  let total = existing.reduce((n, file) => n + file.info.bytes, 0)
  let textBytes = existing.reduce(
    (n, { info }) => n + (info.mimeType === 'text/plain' ? info.bytes : 0),
    0,
  )
  for (const quote of quotes) {
    const file = sourceAttachment(quote)
    if (next.some((item) => item.sourceLabel && item.data === file.data)) continue
    total += file.info.bytes
    textBytes += file.info.bytes
    capacity(next.length + 1, total)
    if (textBytes > maxText) throw Error('引用和文本附件合计不能超过 256 KiB，请缩小选区或移除附件')
    next.push(file)
  }
  return next
}

export const turnAttachments = (files: DraftAttachment[]): AgentAttachment[] =>
  files.map(({ info, data }) => ({ info, data }))

function fileType(bytes: Uint8Array): AgentAttachmentInfo['mimeType'] {
  // File.type is often empty for sources and may just reflect a renamed file.
  const header = String.fromCharCode(...bytes.subarray(0, 12))
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'image/webp'
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif'
  return 'text/plain'
}

function base64(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  }
  return btoa(binary)
}

export async function readAttachments(files: File[], existing: DraftAttachment[] = []) {
  const total = existing.reduce((n, file) => n + file.info.bytes, 0)
  capacity(
    files.length + existing.length,
    files.reduce((n, file) => n + file.size, total),
  )
  let textBytes = existing.reduce(
    (n, { info }) => n + (info.mimeType === 'text/plain' ? info.bytes : 0),
    0,
  )
  const result = [...existing]
  for (const file of files) {
    const { name, size } = file
    if (!size) throw Error(name + ' 为空或是文件夹')
    if (size > 5 * MiB) throw Error(name + ' 超过单个文件上限 5 MiB')
    if (!name.trim() || /[/\\:\p{Cc}]/u.test(name) || Array.from(name).length > 255)
      throw Error('附件名称无效')
    const bytes = new Uint8Array(await file.arrayBuffer())
    const mimeType = fileType(bytes)
    const info = { name, mimeType, bytes: size }
    if (mimeType !== 'text/plain') {
      result.push({ info, data: base64(bytes) })
      continue
    }
    textBytes += size
    if (textBytes > maxText)
      throw Error('只支持 PNG、JPEG、WebP、GIF 及合计不超过 256 KiB 的 UTF-8 文本')
    let data: string
    try {
      data = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
      throw Error(name + ' 无法读取，请选择 UTF-8 文本或 PNG、JPEG、WebP、GIF 图片')
    }
    if (data.includes('\0') || data.startsWith('%PDF-') || /\.(png|jpe?g|webp|gif)$/i.test(name))
      throw Error(name + ' 格式无效，请选择 UTF-8 文本或 PNG、JPEG、WebP、GIF 图片')
    result.push({ info, data })
  }
  return result
}

export const imageUrl = (file: AgentAttachment) => 'data:' + file.info.mimeType + ';base64,' + file.data
