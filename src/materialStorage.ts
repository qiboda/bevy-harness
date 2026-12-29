import { z } from 'zod'
import type { AssetEntry, MaterialSpec, ModelMaterial } from './types'
import { textureSlots, type TextureSlot } from './material.ts'

const texture = z
  .string()
  .max(1024)
  .regex(/\.(?:png|jpe?g|webp|ktx2)$/i)
  .refine((path) =>
    path.split('/').every((part) => part && !part.startsWith('.') && !/[\\:\p{Cc}]/u.test(part)),
  )
  .nullable()
const range = (min: number, max: number) => z.number().min(min).max(max)
// Whitelist preview knobs only. Asset and shader identities always come from
// the current catalog, never from persisted values.
const settings = z.object({
  shape: z.enum(['model', 'sphere', 'cube', 'plane']),
  light: z.enum(['studio', 'warm', 'cool']),
  yaw: range(0, 360),
  pitch: range(-85, 85),
  zoom: range(0.5, 3),
  uvScale: range(0.1, 16),
  baseColor: z.string().regex(/^#[0-9a-f]{6}$/i),
  metallic: range(0, 1),
  roughness: range(0, 1),
  baseTexture: texture,
  normalTexture: texture,
  metallicRoughnessTexture: texture,
  occlusionTexture: texture,
  emissiveTexture: texture,
})
const name = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
const rows = z
  .array(z.strictObject({ name, settings: settings.strict() }))
  .max(12)
  .refine((list) => new Set(list.map((item) => item.name)).size === list.length)
export type MaterialPreset = z.infer<typeof rows>[number]

export function presetKey(projectRoot: string, directory: string, asset: string, model?: ModelMaterial) {
  return 'material:v1:' + JSON.stringify([projectRoot, directory, asset, model?.index, model?.name])
}

export function readPresets(key: string, storage = localStorage): MaterialPreset[] {
  const raw = storage.getItem(key)
  if (raw == null) return []
  if (raw.length <= 96 * 1024) {
    const parsed = rows.safeParse(JSON.parse(raw))
    if (parsed.success) return parsed.data
  }
  throw new Error('无效的材质预设')
}

export function writePresets(key: string, list: MaterialPreset[], storage = localStorage) {
  const data = rows.safeParse(list)
  if (!data.success || key.length > 8192)
    throw new Error('请检查预设名称和参数，每个材质最多保存 12 组。')
  const raw = JSON.stringify(data.data)
  if (raw.length > 96 * 1024) throw new Error('材质预设内容过大。')
  if (!list.length) storage.removeItem(key)
  else storage.setItem(key, raw)
}

export function savedSettings(spec: MaterialPreset['settings']) {
  const result = settings.safeParse(spec)
  if (!result.success) throw new Error('预览参数或贴图路径无效。')
  return result.data
}

export function restoreSettings(spec: MaterialSpec, preset: MaterialPreset, textures: AssetEntry[]) {
  const saved = savedSettings(preset.settings)
  if (!spec.model && saved.shape === 'model') throw new Error('当前资产不支持原模型。')
  for (const slot of Object.keys(textureSlots) as TextureSlot[]) {
    const path = saved[slot]
    if (path === null) continue
    if (spec.model || (spec.shader && slot !== 'baseTexture')) throw new Error('贴图与当前材质不匹配。')
    if (!textures.some((item) => item.path === path)) throw new Error('未找到可用贴图 · ' + path)
  }
  return { ...spec, ...saved }
}
