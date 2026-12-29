import { indexNotes, type NoteFile } from './foam'

self.onmessage = ({ data }: MessageEvent<NoteFile[]>) => {
  try {
    self.postMessage({ notes: indexNotes(data) })
  } catch {
    self.postMessage({ error: '解析 Markdown 失败，请检查文档格式。' })
  }
}
