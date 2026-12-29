import type {
  AgentAttachment,
  AgentAttachmentInfo,
  AssetCatalog,
  AssetEntry,
  MaterialSpec,
  ModelMaterial,
} from './types'
import type { CodeExcerpt } from './codePosition'
import { fileName, previewPath } from './sourceNavigation.ts'
import { assetKinds, kindOf } from './assets.ts'
import { savedSettings } from './materialStorage.ts'

const MiB = 1024 * 1024
const maxText = 256 * 1024

type CodeQuote =
  | { kind: 'file' | 'diff'; path: string; text: string }
  | ({ kind: 'selection' | 'symbol'; path: string } & CodeExcerpt)

type AssetQuote = {
  kind: 'asset'
  directory: string
  asset: AssetEntry
  extra?: string
  material?: { spec: MaterialSpec; model?: ModelMaterial; png?: ArrayBuffer; error?: string }
}
export type SourceQuote = CodeQuote | AssetQuote

export function assetQuote(
  asset: AssetEntry,
  catalog: Pick<AssetCatalog, 'directory'>,
  extra?: string,
): AssetQuote {
  return { kind: 'asset', directory: catalog.directory, asset, extra }
}

export function materialQuote(
  asset: AssetEntry,
  catalog: Pick<AssetCatalog, 'directory'>,
  spec: MaterialSpec,
  model?: ModelMaterial,
  picture?: { spec: MaterialSpec; bytes: ArrayBuffer },
  error?: string,
): AssetQuote {
  // A paused view can be showing the last successful frame for different values.
  const png = !error && picture?.spec === spec ? picture.bytes : undefined
  return { ...assetQuote(asset, catalog), material: { spec, model, png, error } }
}

// Only info and data enter the existing attachment protocol.
export type DraftAttachment = AgentAttachment & { sourceLabel?: string; assetLabel?: string }

function capacity(count: number, bytes: number) {
  if (count > 8) throw Error('每轮最多添加 8 个附件，含代码和资产引用')
  if (bytes > 10 * MiB) throw Error('附件总大小不能超过 10 MiB')
}

function sourceAttachment(quote: CodeQuote): DraftAttachment {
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

function diagnostic(message: string) {
  // Never copy the tail of a build log or local paths into the draft.
  const lines = message
    .slice(0, 8192)
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
  if (/编译.*失败|预览器已退出/.test(lines[0])) lines.splice(1)
  return (
    lines
      .filter(
        (line) =>
          !/(?:[a-z]:[\\/]|\\\\|(?:^|[\s"'(])\/[^/\s]|api[_-]?key|token\s*[:=]|secret|password|authorization|\p{Cc})/iu.test(
            line,
          ),
      )
      .join('\n')
      .trim()
      .slice(0, 4096) || '预览失败，诊断含本地路径或敏感信息，已省略。'
  )
}

function assetAttachments(quote: AssetQuote, images: boolean): DraftAttachment[] {
  const { directory, asset, material, extra } = quote
  const path = directory + '/' + asset.path
  if (
    directory.split('/').at(-1) !== 'assets' ||
    path.split('/').some((s) => !s || s.startsWith('.') || /[:\\\p{Cc}]/u.test(s))
  )
    throw Error('资产引用路径无效')
  const leaf = fileName(path)
  const suffix = material?.model ? ' · 材质 ' + (material.model.index + 1) : ''
  const sourceLabel = '项目资产 · ' + path + suffix
  const description = [
    '项目资产 · ' + JSON.stringify(leaf),
    '工作区相对路径 · ' + JSON.stringify(path),
    'Bevy 加载路径 · ' + JSON.stringify(asset.path),
    '资产类型 · ' +
      assetKinds[kindOf(asset)] +
      ' · ' +
      (asset.mime || '未知格式') +
      ' · ' +
      asset.bytes +
      ' B',
  ]
  if (extra) description.push('', extra)
  const files: DraftAttachment[] = []
  const base = Array.from(leaf).slice(0, 214).join('') + suffix
  let label = assetKinds[kindOf(asset)]
  if (material) {
    const { spec, model, png, error } = material
    if (
      (model && (spec.model !== asset.path || spec.materialIndex !== model.index)) ||
      (!model &&
        (spec.model !== undefined || spec.materialIndex !== undefined || spec.shape === 'model')) ||
      (spec.shader && spec.shader !== asset.path)
    )
      throw Error('预览参数与当前资产不匹配')
    label = '原生材质'
    if (model)
      description.push('模型材质 · ' + JSON.stringify(model.name) + ' · materialIndex ' + model.index)
    if (spec.shader) description.push('片元着色器 · ' + JSON.stringify(spec.shader))
    description.push(
      '',
      '原生预览参数（贴图路径相对于资产目录）',
      JSON.stringify(savedSettings(spec), null, 2),
    )
    if (error) {
      description.push('', spec.shader ? '着色器预览错误' : '材质预览错误', diagnostic(error))
    } else if (png && images) {
      const bytes = new Uint8Array(png)
      if (bytes.length > 5 * MiB || fileType(bytes) !== 'image/png')
        throw Error('材质预览图格式或大小无效')
      files.push({
        info: { name: base + ' · 材质预览.png', mimeType: 'image/png', bytes: bytes.length },
        data: base64(bytes),
        sourceLabel,
        assetLabel: '预览图',
      })
    } else {
      label = '材质参数'
      description.push(png ? '当前对话模型不支持图片，未附预览图。' : '当前参数没有匹配的预览图。')
    }
  }
  const data = description.join('\n')
  if (data.includes('\0')) throw Error('资产引用包含无效文本')
  files.unshift({
    info: {
      name: base + ' · ' + label,
      mimeType: 'text/plain',
      bytes: new TextEncoder().encode(data).length,
    },
    data,
    sourceLabel,
    assetLabel: '资产引用',
  })
  return files
}

export function appendQuotes(existing: DraftAttachment[], quotes: SourceQuote[], images = false) {
  const next = [...existing]
  let total = existing.reduce((n, file) => n + file.info.bytes, 0)
  let textBytes = existing.reduce(
    (n, { info }) => n + (info.mimeType === 'text/plain' ? info.bytes : 0),
    0,
  )
  for (const quote of quotes) {
    const files = quote.kind === 'asset' ? assetAttachments(quote, images) : [sourceAttachment(quote)]
    for (const file of files) {
      if (next.some((item) => item.sourceLabel === file.sourceLabel && item.data === file.data)) continue
      total += file.info.bytes
      if (file.info.mimeType === 'text/plain') textBytes += file.info.bytes
      capacity(next.length + 1, total)
      if (textBytes > maxText) throw Error('引用和文本附件合计不能超过 256 KiB，请缩小选区或移除附件')
      next.push(file)
    }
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
