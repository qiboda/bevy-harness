import { invoke } from '@tauri-apps/api/core'
export { invoke }
export type Target = {
  key: string
  package: string
  name: string
  kind: 'bin' | 'example' | 'test' | 'lib'
  title: string
  category: string
  description: string
  path: string
  required: string[]
  ci: string | null
  harness: string | null
}
export type Chain = 'default' | 'stable' | 'nightly'
export type Project = {
  root: string
  name: string
  version: string
  branch: string
  revision: string
  rust: string
  minRust: string
  toolchain: Chain
  targets: Target[]
}
export type EngineMode = 'shared' | 'project'
export type EngineStatus = { path: string; development: boolean; ready: boolean }
export type Environment = {
  exe: string
  engine: EngineStatus
  projectEngine: string
  defaultParent: string | null
  tools: { name: string; description: string; inputSchema: object }[]
  controls: string[]
}
export type Mode = 'run' | 'check' | 'test' | 'frame'
export type Spec = {
  target: string
  mode: Mode
  features: string[]
  args: string[]
  release: boolean
  log: string
  timeout: number | null
  frames: number
  symbols: boolean
  autoBrp?: boolean | null
}
export type Summary = {
  id: string
  origin: string
  started: number
  duration: number
  pid: number
  managedBrp: boolean
  brpPort: number | null
  command: string
  state: keyof typeof states
  code: number | null
  spec: Spec
}
export type Line = { n: number; ms: number; stream: string; text: string }
export type Report = { summary: Summary; lines: Line[] }
export type Info = { app_name: string; bevy_version: string; sub_app: string }
export const states = {
  success: '成功',
  failed: '失败',
  timeout: '已超时',
  stopped: '已停止',
  running: '运行中',
  unverified: '帧数未确认',
}
export const modes = { run: '运行', check: '检查', test: '测试', frame: '帧测试' }
export const kinds = { bin: '程序', example: '示例', test: '集成测试', lib: '库' }
export const runnable = (t: Target) => ['example', 'bin'].includes(t.kind)
export const elapsed = (ms: number) =>
  ms >= 60000
    ? Math.floor(ms / 60000) + 'm ' + (Math.floor(ms / 1000) % 60) + 's'
    : (ms / 1000).toFixed(2) + 's'
export const initial = (t: Target): Spec => ({
  target: t.key,
  mode: runnable(t) ? 'run' : 'test',
  features: [],
  args: [],
  release: false,
  log: 'info',
  timeout: null,
  frames: 120,
  symbols: false,
})
// Keep the user's arguments for run/test, but never pass them to cargo check.
export const taskSpec = (s: Spec): Spec => (s.mode === 'check' ? { ...s, args: [] } : s)
export const rpc = <T>(port: number, method: string, params?: object) =>
  invoke<T>('brp', { port, method, params })
export const short = (s: string) => s.split('::').pop() || s
export function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
export const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value))
