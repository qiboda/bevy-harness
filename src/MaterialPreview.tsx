import { useEffect, useMemo, useRef, useState } from 'react'
import { Aperture, RefreshCw, RotateCcw, Save, X } from 'lucide-react'
import { fileName, folderOf, kindOf } from './assets'
import { materialQuote, type SourceQuote } from './attachments'
import { initialMaterial, materialTexture, textureSlots, type TextureSlot } from './material'
import {
  invoke,
  type AssetCatalog,
  type AssetEntry,
  type MaterialSpec,
  type ModelMaterial,
} from './types'
import { Busy } from './ui'
import { materialFrames } from './materialFrames'
import { presetKey } from './materialStorage'
import { MaterialPresets } from './MaterialPresets'

type Props = {
  asset: AssetEntry
  catalog: AssetCatalog
  projectRoot: string
  quote: (quotes: SourceQuote[]) => void
  initialMaterialIndex?: number
}
const slots = Object.keys(textureSlots) as TextureSlot[]

export default function MaterialPreview(props: Props) {
  const { asset, catalog, initialMaterialIndex } = props
  const model = kindOf(asset) === 'model'
  const [materials, setMaterials] = useState<ModelMaterial[]>()
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!model) return
    let ignore = false
    invoke<ModelMaterial[]>('model_materials', { target: catalog.target, path: asset.path })
      .then((list) => {
        if (!ignore) setMaterials(list)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [model, asset, catalog, attempt])

  if (
    model &&
    materials &&
    initialMaterialIndex !== undefined &&
    !materials.some((m) => m.index === initialMaterialIndex)
  )
    return (
      <div className="assetMessage" role="alert">
        <p>
          当前模型中找不到索引为 {initialMaterialIndex} 的材质。请核对资产和材质索引，或刷新资产列表。
        </p>
      </div>
    )
  if (model && !materials?.length)
    return (
      <div className="assetMessage" role="status">
        {error ? (
          <>
            <p className="red">{error}</p>
            <button
              className="secondary"
              onClick={() => {
                fail('')
                retry(attempt + 1)
              }}
            >
              <RefreshCw />
              重试
            </button>
          </>
        ) : materials ? (
          '模型中没有可提取的材质。'
        ) : (
          <Busy />
        )}
      </div>
    )
  return <MaterialPanel {...props} materials={materials} />
}

function MaterialPanel({
  asset,
  catalog,
  materials,
  projectRoot,
  quote,
  initialMaterialIndex,
}: Props & { materials?: ModelMaterial[] }) {
  const textures = useMemo(
    () => (materials ? [] : catalog.entries.filter(materialTexture)),
    [catalog, materials],
  )
  const [spec, setSpec] = useState(() =>
    initialMaterial(
      asset,
      textures,
      initialMaterialIndex === undefined
        ? materials?.[0]
        : materials?.find((m) => m.index === initialMaterialIndex),
    ),
  )
  const model = materials?.find((m) => m.index === spec.materialIndex)
  const [picture, setPicture] = useState<{ spec: MaterialSpec; url: string; bytes: ArrayBuffer }>()
  const [live, setLive] = useState(true)
  const [presets, showPresets] = useState(false)
  const [failure, fail] = useState<{ spec: MaterialSpec; message: string }>()
  const error = failure?.spec === spec ? failure.message : ''
  const [busy, wait] = useState(false)
  const [slow, setSlow] = useState(false)
  const frames = useRef<ReturnType<typeof materialFrames> | null>(null)
  const drag = useRef<{ pointer: number; x: number; y: number; yaw: number; pitch: number } | null>(null)
  const current = picture?.spec.materialIndex === spec.materialIndex ? picture : undefined
  const edited = !live && current && current.spec !== spec
  // Short updates during a drag should not keep swapping the action button.
  useEffect(() => {
    if (!busy) {
      setSlow(false)
      return
    }
    const timer = setTimeout(() => setSlow(true), 350)
    return () => clearTimeout(timer)
  }, [busy])
  useEffect(() => {
    let url = ''
    let requested: MaterialSpec | undefined
    const queue = materialFrames({
      render(frame) {
        requested = frame.spec
        return invoke<ArrayBuffer>('preview_material', { target: catalog.target, ...frame })
      },
      cancel: (id) => invoke<void>('cancel_material_preview', { id }),
      display(snapshot, bytes) {
        if (url) URL.revokeObjectURL(url)
        url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
        setPicture({ spec: snapshot, url, bytes })
      },
      fail(message) {
        if (requested) fail({ spec: requested, message })
      },
      busy: wait,
    })
    frames.current = queue
    return () => {
      queue.dispose()
      frames.current = null
      if (url) URL.revokeObjectURL(url)
    }
  }, [catalog])
  useEffect(() => {
    if (!live) return
    fail(undefined)
    frames.current?.request(spec)
  }, [spec, live, catalog])

  const update = (patch: Partial<MaterialSpec>) => setSpec((prev) => ({ ...prev, ...patch }))
  const slider = (
    key: 'yaw' | 'pitch' | 'zoom' | 'uvScale' | 'metallic' | 'roughness',
    label: string,
    min = 0,
    max = 1,
    step = 0.01,
  ) => (
    <label className="materialSlider">
      {label}
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={spec[key]}
        onChange={(e) => update({ [key]: e.target.valueAsNumber })}
      />
      <output>
        {key === 'yaw' || key === 'pitch'
          ? spec[key] + '°'
          : key === 'uvScale' || key === 'zoom'
            ? spec[key].toFixed(1) + '×'
            : spec[key].toFixed(2)}
      </output>
    </label>
  )
  const options = useMemo(
    () =>
      textures.map(({ path }) => (
        <option value={path} key={path}>
          {fileName(path)}
          {folderOf(path) && ' · ' + folderOf(path)}
        </option>
      )),
    [textures],
  )
  const texture = (slot: TextureSlot) => (
    <label className="materialTexture" key={slot}>
      {textureSlots[slot]}
      <select
        aria-label={textureSlots[slot] + '贴图'}
        title={spec[slot] ?? '无'}
        value={spec[slot] ?? ''}
        onChange={(e) => {
          const path = e.target.value || null
          const addPacked = slot === 'metallicRoughnessTexture' && path && !spec[slot]
          update({ [slot]: path, ...(addPacked && { metallic: 1, roughness: 1 }) })
        }}
      >
        <option value="">无</option>
        {options}
      </select>
    </label>
  )
  return (
    <>
      <div className="materialBody">
        <div className="materialStage" role="status" aria-busy={busy}>
          {current && (
            <img
              src={current.url}
              alt="Bevy 原生材质预览"
              draggable={false}
              title="拖动旋转 · 滚轮缩放"
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = {
                  pointer: e.pointerId,
                  x: e.clientX,
                  y: e.clientY,
                  yaw: spec.yaw,
                  pitch: spec.pitch,
                }
              }}
              onPointerMove={(e) => {
                const from = drag.current
                if (!from || from.pointer !== e.pointerId) return
                const yaw = Math.round(from.yaw + (e.clientX - from.x) * 0.6)
                const pitch = Math.round(from.pitch + (e.clientY - from.y) * 0.6)
                update({ yaw: ((yaw % 360) + 360) % 360, pitch: Math.max(-85, Math.min(85, pitch)) })
              }}
              onLostPointerCapture={() => {
                drag.current = null
              }}
              onWheel={(e) => {
                const delta = Math.sign(e.deltaY)
                setSpec((prev) => ({
                  ...prev,
                  zoom: Math.max(0.5, Math.min(3, Math.round(prev.zoom * 10 - delta) / 10)),
                }))
              }}
            />
          )}
          {busy && !current ? (
            <>
              <Busy />
              <h2>正在准备并渲染材质…</h2>
              <small>首次编译 Bevy 可能需要几分钟。</small>
            </>
          ) : error ? (
            <pre className="red scroll materialFailure" role="alert">
              {error}
            </pre>
          ) : current ? (
            <small className={edited ? 'materialHint' : 'materialHint gesture'}>
              {edited ? '参数已修改，等待更新' : '拖动旋转 · 滚轮缩放'}
            </small>
          ) : (
            <p>开启实时预览或点击「更新预览」。</p>
          )}
        </div>
        <fieldset className="scroll materialSettings">
          {model && (
            <label className="materialTexture">
              模型材质
              <select
                value={model.index}
                title={model.name}
                onChange={(e) => {
                  const next = materials?.find((m) => m.index === Number(e.target.value))
                  if (next) {
                    setPicture(undefined)
                    update({
                      materialIndex: next.index,
                      baseColor: next.baseColor,
                      metallic: next.metallic,
                      roughness: next.roughness,
                    })
                  }
                }}
              >
                {materials?.map((m) => (
                  <option key={m.index} value={m.index}>
                    {m.index + 1} · {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="row">
            <select
              aria-label="预览形状"
              value={spec.shape}
              onChange={(e) => update({ shape: e.target.value as MaterialSpec['shape'] })}
            >
              {model && <option value="model">原模型</option>}
              <option value="sphere">球体</option>
              <option value="cube">立方体</option>
              <option value="plane">平面</option>
            </select>
            <select
              aria-label="灯光"
              value={spec.light}
              onChange={(e) => update({ light: e.target.value as MaterialSpec['light'] })}
            >
              <option value="studio">摄影棚</option>
              <option value="warm">暖光</option>
              <option value="cool">冷光</option>
            </select>
          </div>
          {slider('yaw', '水平旋转', 0, 360, 1)}
          {slider('pitch', '俯仰', -85, 85, 1)}
          {slider('zoom', '缩放', 0.5, 3, 0.1)}
          {slider('uvScale', 'UV 缩放', 0.1, 16, 0.1)}
          <label className="row materialColor">
            基础色
            <input
              type="color"
              value={spec.baseColor}
              onChange={(e) => update({ baseColor: e.target.value })}
            />
            <code>{spec.baseColor}</code>
          </label>
          {!spec.shader && (
            <>
              {slider('metallic', '金属度')}
              {slider('roughness', '粗糙度')}
            </>
          )}
          {model ? (
            <>
              <strong>模型贴图</strong>
              <small>
                {slots
                  .filter((slot) => model[slot])
                  .map((slot) => textureSlots[slot])
                  .join('、') || '无'}
              </small>
              <small>仅调整当前选中的材质。原模型上的其他材质使用原始参数。</small>
            </>
          ) : (
            <>
              <strong>贴图</strong>
              {spec.shader ? (
                <>
                  {texture('baseTexture')}
                  <small>
                    仅支持兼容 Bevy 默认网格的片元着色器。
                    <br />
                    <code>
                      {/\.wesl$/i.test(spec.shader)
                        ? '@group(constants::MATERIAL_BIND_GROUP)'
                        : '@group(#{MATERIAL_BIND_GROUP})'}
                    </code>
                    <br />
                    绑定 0 为 LinearRgba，1 为二维贴图，2 为采样器。
                  </small>
                </>
              ) : (
                <>
                  {slots.map(texture)}
                  <small>
                    ORM 的 R 通道为遮蔽，G 为粗糙度，B
                    为金属度。在「金属度与粗糙度」和「环境光遮蔽」中选择同一张 ORM 贴图。
                  </small>
                </>
              )}
            </>
          )}
        </fieldset>
      </div>
      <div className="row materialActions">
        <label className="row">
          <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />
          实时预览
        </label>
        {busy && (slow || !current) && <Busy />}
        <span className="grow" />
        <button
          className="icon"
          title="重置预览参数"
          onClick={() => setSpec(initialMaterial(asset, textures, model))}
        >
          <RotateCcw />
        </button>
        <button className="secondary" onClick={() => showPresets(true)} title="保存或载入当前材质参数">
          <Save />
          参数预设
        </button>
        <button
          className="secondary"
          disabled={busy}
          title={
            error
              ? '引用当前参数和预览错误到 Agent'
              : current?.spec === spec
                ? '引用当前参数和预览图到 Agent'
                : '当前参数尚无匹配画面，仅引用参数'
          }
          onClick={() => quote([materialQuote(asset, catalog, spec, model, current, error)])}
        >
          引用材质到 Agent
        </button>
        {busy && (slow || !current) ? (
          <button
            className="secondary"
            onClick={() => {
              setLive(false)
              frames.current?.stop()
            }}
          >
            <X />
            取消渲染
          </button>
        ) : (
          <button
            className={live && !error ? 'secondary' : 'primary'}
            disabled={busy}
            title={live ? '重新加载材质与贴图' : '按当前参数渲染一帧'}
            onClick={() => {
              // Reloading can replace on-disk inputs even when all knobs are unchanged.
              if (live || error) setPicture(undefined)
              fail(undefined)
              frames.current?.request(spec, live || !!error)
            }}
          >
            {live || error ? <RefreshCw /> : <Aperture />}
            {error ? '重试' : live ? '重新加载' : '更新预览'}
          </button>
        )}
      </div>
      {presets && (
        <MaterialPresets
          storageKey={presetKey(projectRoot, catalog.directory, asset.path, model)}
          label={asset.path + (model ? ' · ' + model.name : '')}
          spec={spec}
          textures={textures}
          apply={setSpec}
          close={() => showPresets(false)}
        />
      )}
    </>
  )
}
