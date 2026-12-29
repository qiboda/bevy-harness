import type { AssetEntry } from './types'

export const assetKinds = {
  image: '图片',
  model: '模型',
  audio: '音频',
  video: '视频',
  font: '字体',
  text: '文本',
  other: '其他',
}
export type AssetKind = keyof typeof assetKinds

export function kindOf(entry: AssetEntry): AssetKind {
  const type = entry.mime.split('/')[0]
  return Object.hasOwn(assetKinds, type) ? (type as AssetKind) : 'other'
}

export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
export function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return +(bytes / 1024).toFixed(1) + ' KiB'
  return +(bytes / 1024 ** 2).toFixed(2) + ' MiB'
}

// The desktop decoder returns a PNG for supported KTX2 levels.
export function previewUrl(entry: AssetEntry, data: ArrayBuffer) {
  const type = entry.mime === 'image/ktx2' ? 'image/png' : entry.mime
  return URL.createObjectURL(new Blob([data], { type }))
}

export function filterAssets(entries: AssetEntry[], query: string, kind: string, folder: string) {
  const term = query.trim().toLowerCase().replaceAll('\\', '/')
  return entries.filter(
    (item) =>
      (!kind || kindOf(item) === kind) &&
      item.path.startsWith(folder) &&
      (!term || item.path.toLowerCase().includes(term)),
  )
}

// glTF uses relative URI references. Resolve them against the catalog, never the WebView URL.
function dependencyPath(model: string, uri: string) {
  const path = decodeURIComponent(uri)
  if (path.startsWith('/') || /[:\\\0]/.test(path)) throw new Error('模型不能引用外部地址')
  const parts = model.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (part === '.' || !part) continue
    if (part === '..') {
      if (!parts.pop()) throw new Error('模型引用超出了资产目录')
    } else parts.push(part)
  }
  return parts.join('/')
}

export function modelFiles(data: ArrayBuffer, path: string, entries: AssetEntry[]) {
  const header = new DataView(data)
  const glb = header.getUint32(0, true) === 0x46546c67
  const json = glb ? new Uint8Array(data, 20, header.getUint32(12, true)) : new Uint8Array(data)
  const doc = JSON.parse(new TextDecoder().decode(json))
  const files = new Map<string, AssetEntry>()
  let bytes = data.byteLength
  for (const key of ['buffers', 'images']) {
    for (const { uri } of doc[key] ?? []) {
      if (!uri || uri.startsWith('data:') || files.has(uri)) continue
      const relative = dependencyPath(path, uri)
      const file = entries.find((entry) => entry.path === relative)
      if (!file) throw new Error('找不到模型依赖文件 · ' + relative)
      if (file.mime !== 'application/octet-stream' && kindOf(file) !== 'image')
        throw new Error('不支持此模型依赖格式 · ' + relative)
      bytes += file.bytes
      if (files.size >= 128 || bytes > modelLimit)
        throw new Error('模型与依赖文件超过 64 MiB 或 128 个外部引用')
      files.set(uri, file)
    }
  }
  return files
}

export const modelLimit = 64 * 1024 ** 2
