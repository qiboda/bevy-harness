import { z } from 'zod'
import zhCN from 'zod/v4/locales/zh-CN.js'
import type { AtomStatus, PluginCatalog, Spec, Target } from './types'

export const manifestBytes = 32 * 1024
const fields = [
  'project.name',
  'project.version',
  'project.branch',
  'project.revision',
  'project.rust',
  'project.targets',
  'target.name',
  'target.key',
  'target.kind',
  'target.package',
  'target.required',
  'tasks.running',
  'history.count',
  'history.successRate',
  'history.lastState',
  'history.lastDuration',
] as const
type Field = (typeof fields)[number]
export type PluginValues = Record<Field, string>
const placeholder = /{{\s*([A-Za-z.]+)\s*}}/g

// Only substitute a single, known key. Never evaluate expressions or reparse inserted values.
export function renderTemplate(text: string, values: PluginValues) {
  return text.replace(placeholder, (_, key) => (fields.includes(key) ? values[key as Field] : ''))
}

const label = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u, '名称含有控制字符')
const template = z
  .string()
  .trim()
  .min(1)
  .max(500, { abort: true })
  .refine((text) => {
    const plain = text.replace(placeholder, (_, key) => (fields.includes(key) ? '' : '{{'))
    return !plain.includes('{{') && !plain.includes('}}')
  }, '请使用支持的 {{字段}}，例如 {{target.name}}')
const limit = z.int().min(1).max(20).optional()
const block = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: template }),
  z.strictObject({
    type: z.literal('metrics'),
    items: z
      .array(z.strictObject({ label, value: template }))
      .min(1)
      .max(6),
  }),
  z.strictObject({ type: z.literal('history'), scope: z.enum(['target', 'project']).optional(), limit }),
  z.strictObject({
    type: z.literal('targets'),
    kind: z.enum(['bin', 'example', 'test', 'lib']).optional(),
    filter: z.string().max(128).optional(),
    limit,
  }),
])
const preset = z
  .strictObject({
    name: label,
    mode: z.enum(['check', 'test', 'run', 'frame']),
    release: z.boolean().optional(),
    timeout: z.int().min(1).max(86400).optional(),
    frames: z.int().min(1).max(1_000_000).optional(),
    features: z
      .array(
        z
          .string()
          .max(128)
          .regex(/^(?!-)[\p{L}\p{N}_+./-]+$/u, '无效的 Cargo feature'),
      )
      .max(32)
      .optional(),
    headless: z.boolean().optional(),
    capture: z.boolean().optional(),
    perfetto: z.boolean().optional(),
  })
  .refine(
    (p) => p.mode === 'frame' || (!p.capture && p.frames === undefined),
    '只有帧测试支持 frames 和 capture',
  )
  .refine(
    (p) => ['frame', 'run'].includes(p.mode) || (!p.headless && !p.perfetto),
    '只有运行和帧测试支持 headless 和 perfetto',
  )

const schema = z
  .strictObject({
    apiVersion: z.literal(1, '仅支持 apiVersion 1'),
    id: z
      .string()
      .max(64)
      .regex(
        /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/,
        '插件 ID 需以小写字母开头，可用小写字母、数字、点、连字符和下划线',
      ),
    name: label,
    version: z
      .string()
      .max(32)
      .regex(/^\d+\.\d+\.\d+$/, '版本示例为 1.0.0'),
    description: z.string().trim().max(300).optional(),
    panel: z.array(block).max(10).optional(),
    presets: z.array(preset).max(12).optional(),
  })
  .refine((p) => p.panel?.length || p.presets?.length, '至少提供一个面板内容块或运行预设')
  .refine(
    (p) => new Set(p.presets?.map((item) => item.name)).size === (p.presets?.length ?? 0),
    '插件内的预设名称不能重复',
  )

export type PluginBlock = z.infer<typeof block>
export type Preset = z.infer<typeof preset>
export type Manifest = z.infer<typeof schema>
export type Plugin = {
  manifest: Manifest
  source: 'builtin' | 'local' | 'project'
  file?: string
  fingerprint: string
}
export type PluginChange = { toggle: Plugin } | { id: string; manifest?: Manifest }
// Native panels are reserved for the bundled plugins. A JSON copy gets only declarative blocks.
export type AtomPlugin = 'ability' | 'data' | 'terrain'
export function atomPanel(plugin?: Plugin): AtomPlugin | undefined {
  if (plugin?.source !== 'builtin') return
  if (plugin.manifest.id === 'atom.ability') return 'ability'
  if (plugin.manifest.id === 'atom.data') return 'data'
  if (plugin.manifest.id === 'atom.terrain') return 'terrain'
}

// 只提交用户已预览的那份计划。后端会重新读取项目和源码，再核对标识。
export function atomConfirmation(
  status: AtomStatus | undefined,
  preview: AtomStatus | undefined,
  locked: boolean,
) {
  if (
    locked ||
    status?.state !== 'available' ||
    preview?.state !== 'available' ||
    !preview.token ||
    status.token !== preview.token ||
    status.automatic !== preview.automatic
  )
    return
  return { token: preview.token, automatic: preview.automatic }
}
export const pluginStorageKey = (root: string) => 'plugins:v1:' + root

// Persist only imported copies and the enabled fingerprints, never project files or panel data.
export function pluginPreferences(plugins: Plugin[], active: Plugin[], change: PluginChange) {
  const installed = plugins.filter((p) => p.source === 'local').map((p) => p.manifest)
  if ('toggle' in change) {
    const next = active.includes(change.toggle)
      ? active.filter((p) => p !== change.toggle)
      : [...active, change.toggle]
    return { installed, enabled: next.map((p) => p.fingerprint) }
  }
  const copies = installed.filter((m) => m.id !== change.id)
  if (change.manifest) copies.push(change.manifest)
  const enabled = active.filter((p) => p.manifest.id !== change.id).map((p) => p.fingerprint)
  return { installed: copies, enabled }
}

const encoder = new TextEncoder()
export function parsePlugin(text: string): Manifest {
  if (text.length > manifestBytes || encoder.encode(text).length > manifestBytes)
    throw new Error('插件清单超过 32 KiB')
  let input: unknown
  try {
    input = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('无效的 JSON，请检查引号、括号和逗号')
  }
  const result = schema.safeParse(input, { error: zhCN().localeError })
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new Error([issue.path.join('.'), issue.message].filter(Boolean).join(' · '))
  }
  return result.data
}

export async function collectPlugins(builtins: unknown[], installed: unknown[], catalog: PluginCatalog) {
  const plugins: Plugin[] = []
  const errors = [...catalog.errors]
  async function register(source: Plugin['source'], value: unknown, file?: string) {
    try {
      const manifest = parsePlugin(source === 'project' ? String(value) : JSON.stringify(value))
      if (plugins.some((p) => p.manifest.id === manifest.id))
        throw new Error('插件 ID 重复 · ' + manifest.id)
      // Activation is tied to the exact contribution and origin, even on same-version updates.
      const data = encoder.encode(JSON.stringify([source, file, manifest]))
      const hash = await crypto.subtle.digest('SHA-256', data)
      const fingerprint = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join(
        '',
      )
      plugins.push({ manifest, source, file, fingerprint })
    } catch (e) {
      const name = file ?? (source === 'builtin' ? '内置插件' : '本机插件')
      errors.push(name + ' · ' + (e instanceof Error ? e.message : String(e)))
    }
  }
  for (const item of builtins) await register('builtin', item)
  for (const item of installed) await register('local', item)
  for (const file of catalog.files) await register('project', file.text, file.name)
  return { plugins, errors }
}

export function presetProblem(preset: Preset, target: Target) {
  if (['run', 'frame'].includes(preset.mode) && !['example', 'bin'].includes(target.kind))
    return '仅程序和示例可以启动'
  if (preset.mode === 'frame' && !target.ci) return '缺少 Bevy CI 测试特性'
  if ((preset.capture || preset.headless) && !(target.harness && target.visual))
    return '需要自动连接 BRP 和 bevy_harness_visual'
  if (preset.perfetto && !target.trace) return '需要 trace_chrome'
  return ''
}

export function applyPreset(spec: Spec, preset: Preset): Spec {
  return {
    ...spec,
    mode: preset.mode,
    release: preset.release ?? spec.release,
    frames: preset.frames ?? spec.frames,
    features: preset.features ?? spec.features,
    timeout: preset.timeout ?? spec.timeout,
    headless: !!preset.headless,
    capture: !!preset.capture,
    perfetto: !!preset.perfetto,
    autoBrp: preset.headless || preset.capture ? true : spec.autoBrp,
    baselineId: null,
  }
}
