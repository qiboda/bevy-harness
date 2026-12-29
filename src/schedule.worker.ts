import { layoutSchedule, type LayoutInput } from './scheduleLayout'

self.onmessage = ({ data }: MessageEvent<LayoutInput>) => {
  try {
    self.postMessage({ drawing: layoutSchedule(data) })
  } catch (error) {
    self.postMessage({ error: String(error) })
  }
}
