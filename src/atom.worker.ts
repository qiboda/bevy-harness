import { parseAtomScript } from './atomScript'
import { layoutAtom } from './atomLayout'

self.onmessage = ({ data }: MessageEvent<string>) => {
  try {
    self.postMessage({ drawing: layoutAtom(parseAtomScript(data)) })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : String(e) })
  }
}
