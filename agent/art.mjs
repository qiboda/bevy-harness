// Show only confirmed imports in the desktop activity list, never image data.
export const artTools = new Set(['bevy_blender', 'bevy_texture', 'bevy_computer'])

export function reportImport(emit, content) {
  const text = content.find((block) => block.type === 'text')?.text
  if (!text) return
  let asset
  try {
    asset = JSON.parse(text)
  } catch {
    return
  }
  if (
    typeof asset?.path === 'string' &&
    /^generated\/[A-Za-z][A-Za-z0-9_-]{0,63}\.(glb|png)$/.test(asset.assetPath) &&
    asset.path.endsWith('assets/' + asset.assetPath) &&
    asset.bytes > 0
  )
    emit('result', '已导入 · ' + asset.path)
}
