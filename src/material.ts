import type { AssetEntry, MaterialSpec, ModelMaterial } from './types'
import { fileName, folderOf } from './assets.ts'

export function materialTexture(asset: AssetEntry) {
  return asset.bytes <= asset.limit && /\.(?:png|jpe?g|webp|ktx2)$/i.test(asset.path)
}

export function supportsMaterial(asset: AssetEntry) {
  return (
    materialTexture(asset) ||
    (asset.bytes <= asset.limit && /\.(?:wgsl|wesl|gltf|glb)$/i.test(asset.path))
  )
}

export const textureSlots = {
  baseTexture: '基础色',
  normalTexture: '法线',
  metallicRoughnessTexture: '金属度与粗糙度',
  occlusionTexture: '环境光遮蔽',
  emissiveTexture: '自发光',
}
export type TextureSlot = keyof typeof textureSlots

// Require a separator or a complete map name so "platform.png" isn't treated as ORM.
const suffixes: [TextureSlot | 'orm', RegExp][] = [
  ['baseTexture', /(?:^|[_. -])(?:base[_. -]?color|albedo|diffuse|color)$/i],
  ['normalTexture', /(?:^|[_. -])(?:normal(?:s|bump|[_. -]?gl)?|nrm)$/i],
  ['orm', /(?:^|[_. -])(?:orm|occlusion[_. -]?rough(?:ness)?[_. -]?metal(?:lic)?)$/i],
  ['metallicRoughnessTexture', /(?:^|[_. -])(?:metal(?:lic)?[_. -]?rough(?:ness)?|mr)$/i],
  ['occlusionTexture', /(?:^|[_. -])(?:ao|(?:ambient[_. -]?)?occlusion)$/i],
  ['emissiveTexture', /(?:^|[_. -])(?:emissive|emission)$/i],
]

function identify(path: string) {
  const stem = fileName(path)
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
  for (const [slot, pattern] of suffixes) {
    const match = pattern.exec(stem)
    if (match) return { name: stem.slice(0, match.index), slot }
  }
  return { name: stem, slot: 'baseTexture' as const }
}

export function initialMaterial(
  asset: AssetEntry,
  textures: AssetEntry[],
  model?: ModelMaterial,
): MaterialSpec {
  const spec: MaterialSpec = {
    shape: model ? 'model' : 'sphere',
    yaw: 0,
    pitch: 0,
    zoom: 1,
    light: 'studio',
    baseColor: '#ffffff',
    metallic: 0,
    roughness: 0.5,
    uvScale: 1,
    baseTexture: null,
    normalTexture: null,
    metallicRoughnessTexture: null,
    occlusionTexture: null,
    emissiveTexture: null,
    shader: /\.(?:wgsl|wesl)$/i.test(asset.path) ? asset.path : null,
  }
  if (model)
    return {
      ...spec,
      model: asset.path,
      materialIndex: model.index,
      baseColor: model.baseColor,
      metallic: model.metallic,
      roughness: model.roughness,
    }
  if (spec.shader) return spec
  const folder = folderOf(asset.path)
  const selected = identify(asset.path)
  // Always respect the clicked file, including when the set contains several variants.
  for (const { path } of [asset, ...textures]) {
    if (folderOf(path) !== folder) continue
    const { name, slot } = identify(path)
    if (name !== selected.name) continue
    if (slot === 'orm') {
      spec.metallicRoughnessTexture ??= path
      spec.occlusionTexture ??= path
    } else spec[slot] ??= path
  }
  // StandardMaterial multiplies both sampled channels by the corresponding factors.
  if (spec.metallicRoughnessTexture) spec.metallic = spec.roughness = 1
  return spec
}
