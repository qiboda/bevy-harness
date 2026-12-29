import { useEffect, useRef, useState } from 'react'
import { Scan } from 'lucide-react'
import {
  Box3,
  Sphere,
  AnimationMixer,
  DirectionalLight,
  LoadingManager,
  Mesh,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  Texture,
  WebGLRenderer,
} from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { readAsset, type AssetCatalog, type AssetEntry } from './types'
import { modelFiles, modelLimit, previewUrl } from './assets'
import { Busy } from './ui'

type Props = {
  data: ArrayBuffer
  asset: AssetEntry
  catalog: AssetCatalog
  fail: (message: string) => void
}

async function load({ data, asset, catalog }: Props, signal: AbortSignal) {
  const urls = new Map<string, string>()
  const manager = new LoadingManager()
  // Embedded images also use blob URLs created by GLTFLoader itself.
  manager.setURLModifier((uri) => {
    if (uri.startsWith('data:') || uri.startsWith('blob:')) return uri
    const url = urls.get(uri)
    if (!url) throw new Error('模型引用了未知资源')
    return url
  })
  try {
    let total = data.byteLength
    for (const [uri, file] of modelFiles(data, asset.path, catalog.entries)) {
      const bytes = await readAsset(catalog.target, file.path)
      signal.throwIfAborted()
      total += bytes.byteLength
      if (total > modelLimit) throw new Error('模型与贴图解码后超过 64 MiB')
      urls.set(uri, previewUrl(file, bytes))
    }
    return await new GLTFLoader(manager).parseAsync(data, '')
  } finally {
    urls.forEach((url) => URL.revokeObjectURL(url))
  }
}

function dispose(model: GLTF) {
  for (const scene of model.scenes) {
    scene.traverse((node) => {
      if (!(node instanceof Mesh)) return
      node.geometry.dispose()
      for (const material of [node.material].flat()) {
        for (const value of Object.values(material)) {
          if (value instanceof Texture) {
            if (value.image instanceof ImageBitmap) value.image.close()
            value.dispose()
          }
        }
        material.dispose()
      }
    })
  }
}

function view(host: HTMLDivElement, model: GLTF) {
  const bounds = new Box3().setFromObject(model.scene).getBoundingSphere(new Sphere())
  const { center, radius } = bounds
  if (!Number.isFinite(radius) || radius <= 0) throw new Error('默认场景没有可显示的模型')

  const renderer = new WebGLRenderer({ alpha: true, antialias: true })
  const canvas = renderer.domElement
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  host.append(canvas)
  const scene = new Scene()
  const studio = new RoomEnvironment()
  const generator = new PMREMGenerator(renderer)
  const environment = generator.fromScene(studio)
  scene.environment = environment.texture
  generator.dispose()
  studio.dispose()
  const key = new DirectionalLight(0xfff7ef, 1.65)
  key.position.set(4, 6, 3)
  scene.add(model.scene, key)

  const camera = new PerspectiveCamera(40, 1, radius / 1000, radius * 100)
  const controls = new OrbitControls(camera, canvas)
  controls.minDistance = radius * 0.05
  controls.maxDistance = radius * 30
  const render = () => renderer.render(scene, camera)
  const reset = () => {
    const halfFov = (camera.fov * Math.PI) / 360
    const distance =
      (radius * 1.1) / Math.sin(Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect)))
    camera.position.set(0.7, 0.45, 1).setLength(distance).add(center)
    controls.target.copy(center)
    controls.update()
    render()
  }
  const resize = () => {
    camera.aspect = host.clientWidth / Math.max(1, host.clientHeight)
    camera.updateProjectionMatrix()
    renderer.setSize(host.clientWidth, host.clientHeight)
    render()
  }
  resize()
  reset()
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  controls.addEventListener('change', render)

  const mixer = new AnimationMixer(model.scene)
  return {
    reset,
    clips: model.animations.map((clip, i) => clip.name || '动画 ' + (i + 1)),
    animate(index: number) {
      mixer.stopAllAction()
      renderer.setAnimationLoop(null)
      if (index < 0) return render()
      mixer.clipAction(model.animations[index]).play()
      let last = performance.now()
      renderer.setAnimationLoop((time) => {
        mixer.update(Math.min((time - last) / 1000, 0.1))
        last = time
        render()
      })
    },
    destroy() {
      renderer.setAnimationLoop(null)
      observer.disconnect()
      controls.dispose()
      environment.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}

export default function ModelPreview(props: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [viewer, setViewer] = useState<ReturnType<typeof view>>()
  const { asset, data, catalog, fail } = props
  useEffect(() => {
    const controller = new AbortController()
    let cleanup: (() => void) | undefined
    load(props, controller.signal)
      .then((model) => {
        if (!host.current || controller.signal.aborted) return dispose(model)
        cleanup = () => dispose(model)
        const current = view(host.current, model)
        cleanup = () => {
          current.destroy()
          dispose(model)
        }
        setViewer(current)
      })
      .catch((error) => {
        if (controller.signal.aborted) return
        const message = String(error).replace(/^Error: /, '')
        fail(
          /[\u4e00-\u9fff]/.test(message)
            ? message
            : '无法预览模型，请检查 glTF 2.0 文件、压缩扩展和 WebGL 2 支持。',
        )
      })
    return () => {
      controller.abort()
      cleanup?.()
    }
  }, [data, asset, catalog, fail])

  return (
    <>
      <div ref={host} className="assetModel">
        {!viewer && <Busy />}
      </div>
      <div className="row assetControls">
        <small className="grow">拖动旋转 · 滚轮缩放</small>
        {!!viewer?.clips.length && (
          <select aria-label="模型动画" onChange={(e) => viewer.animate(Number(e.target.value))}>
            <option value="-1">静止姿态</option>
            {viewer.clips.map((name, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </select>
        )}
        <button className="icon" title="重置视角" disabled={!viewer} onClick={viewer?.reset}>
          <Scan />
        </button>
      </div>
    </>
  )
}
