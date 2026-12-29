import { invoke } from '@tauri-apps/api/core'
export { invoke }
export type { MergeFile, MergePreview, MergeExpected, MergeResolution } from './loreMerge'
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
  visual: string | null
  trace: string | null
}
export type Chain = 'default' | 'stable' | 'nightly'
export type WorkspaceBase = { repository: string; branch: string; revision: string }
export type SourceCatalog = { paths: string[]; truncated: boolean }
export type SourceDefinition = {
  path: string
  line: number
  column: number
  kind: string
  snippet?: string
}
export type SourceDefinitions = { matches: SourceDefinition[]; truncated: boolean }
export type SemanticNavigation = {
  matches: { path: string; line: number; column: number; snippet: string }[]
  truncated: boolean
  partial: boolean
}
export type FolderTool = 'vscode' | 'explorer'
export type ArtStatus = { blender: boolean; ffmpeg: boolean }
export type ArtPermission = 'off' | 'assets' | 'computer'
export type AgentAttachmentInfo = {
  name: string
  mimeType: 'text/plain' | 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  bytes: number
}
export type AgentAttachment = { info: AgentAttachmentInfo; data: string }
export type DocumentReview = {
  id: string
  path: string
  lane: string | null
  created: boolean
  busy: boolean
}
export type ReviewPreview = { before: string | null; after: string; conflict: boolean }
export type PluginCatalog = { files: { name: string; text: string }[]; errors: string[] }
export type AtomStatus = {
  state: 'available' | 'installed' | 'unavailable'
  automatic: boolean
  message: string
  source: string | null
  version: string
  requires: string[]
  crates: string[]
  entry: string
  files: string[]
  token: string
}
export type AssetEntry = { path: string; bytes: number; mime: string; limit: number }
export type AssetCatalog = {
  target: string | null
  directory: string
  entries: AssetEntry[]
  truncated: boolean
}
export type AssetEdge = {
  from: string
  to: string
  kind: 'image' | 'buffer' | 'shader' | 'rust'
  line: number | null
  label: string | null
  material: number | null
  slot: string | null
  missing: boolean
}
export type DependencyGraph = {
  edges: AssetEdge[]
  materials: { path: string; index: number; name: string }[]
  duplicates: string[][]
  issues: { path: string; message: string }[]
  truncated: boolean
}
export type RuntimeAsset = {
  entity: string
  name: string | null
  component: string
  slot: string
  path: string | null
  label: string | null
  material_index: number | null
}
export type AssetUsage = { references: RuntimeAsset[]; truncated: boolean }
export type AssetLocation = { path: string; material?: number }
export const readAsset = (target: string | null, path: string) =>
  invoke<ArrayBuffer>('read_asset', { target, path })
export type MaterialSpec = {
  shape: 'sphere' | 'cube' | 'plane' | 'model'
  yaw: number
  pitch: number
  zoom: number
  light: 'studio' | 'warm' | 'cool'
  baseColor: string
  metallic: number
  roughness: number
  uvScale: number
  baseTexture: string | null
  normalTexture: string | null
  metallicRoughnessTexture: string | null
  occlusionTexture: string | null
  emissiveTexture: string | null
  shader: string | null
  model?: string
  materialIndex?: number
}
export type ModelMaterial = {
  index: number
  name: string
  baseColor: string
  metallic: number
  roughness: number
  baseTexture: boolean
  normalTexture: boolean
  metallicRoughnessTexture: boolean
  occlusionTexture: boolean
  emissiveTexture: boolean
}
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
  active?: { project: Project; tasks: Summary[]; agentBusy: boolean } | null
  exe: string
  engine: EngineStatus
  projectEngine: string
  defaultParent: string | null
  loreAvailable: boolean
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
  headless?: boolean
  capture?: boolean
  perfetto?: boolean
  baselineId?: string | null
}
export type FrameInfo = {
  width: number
  height: number
  frame: number
  headless: boolean
  solid: boolean
}
export type Picture = FrameInfo & {
  data: string
  comparison: { changedPixels: number; totalPixels: number; changedPercent: number } | null
}
export type Baseline = {
  id: string
  name: string
  spec: Spec
  frame: FrameInfo
  maxChangedPercent: number
  created: number
}
export type Verdict = {
  name: string
  passed: boolean
  maxChangedPercent: number
  reason: string | null
  comparison: Picture['comparison']
}
export type Summary = {
  id: string
  origin: string
  started: number
  duration: number
  pid: number
  managedBrp: boolean
  brpPort: number | null
  screenshot: FrameInfo | null
  trace: { bytes: number; events: number; partial: boolean } | null
  regression: Verdict | null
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
  regression: '回归未通过',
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
export const taskSpec = (s: Spec): Spec => ({
  ...s,
  args: s.mode === 'check' ? [] : s.args,
  headless: !!s.headless && (s.mode === 'run' || s.mode === 'frame'),
  capture: !!s.capture && s.mode === 'frame',
  perfetto: !!s.perfetto && (s.mode === 'run' || s.mode === 'frame'),
  baselineId: s.capture && s.mode === 'frame' ? s.baselineId : null,
})
export type Connection = { port: number; runId?: string }
export const rpc = <T>(connection: Connection, method: string, params?: object) =>
  invoke<T>('brp', { ...connection, method, params })
export function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
export const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value))
