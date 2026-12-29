import { readFile } from 'node:fs/promises'

const text = '// 附件内容\nconst PLAYER_COUNT: u32 = 3;'
const image = await readFile(new URL('../src-tauri/icons/32x32.png', import.meta.url))
export const attachments = [
  {
    info: { name: '示例.rs', mimeType: 'text/plain', bytes: Buffer.byteLength(text) },
    data: text,
  },
  {
    info: { name: 'icon.png', mimeType: 'image/png', bytes: image.length },
    data: image.toString('base64'),
  },
]
