import { useState } from 'react'
import { Save, Trash2 } from 'lucide-react'
import { Modal } from './ui'
import {
  readPresets,
  restoreSettings,
  savedSettings,
  writePresets,
  type MaterialPreset,
} from './materialStorage'
import type { AssetEntry, MaterialSpec } from './types'

type Props = {
  storageKey: string
  label: string
  spec: MaterialSpec
  textures: AssetEntry[]
  apply: (spec: MaterialSpec) => void
  close: () => void
}

export function MaterialPresets({ storageKey, label, spec, textures, apply, close }: Props) {
  const [list, setList] = useState(() => {
    try {
      return readPresets(storageKey)
    } catch {
      return null
    }
  })
  const [name, setName] = useState('')
  const [error, fail] = useState('')
  const [remove, confirm] = useState('')
  const trimmed = name.trim()
  const existing = list?.some((item) => item.name === trimmed)

  function write(next: MaterialPreset[]) {
    try {
      writePresets(storageKey, next)
      setList(next)
      setName('')
      confirm('')
      fail('')
    } catch {
      fail('无法写入本机预设，请检查本机存储和预设名称。')
    }
  }
  return (
    <Modal title="材质参数预设" close={close}>
      <div className="materialPresets">
        <code className="ellipsis" title={label}>
          {label}
        </code>
        <small>仅保存在本机。载入时会替换当前预览参数，不会修改项目文件。</small>
        {list ? (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                try {
                  const entry = { name: trimmed, settings: savedSettings(spec) }
                  write([entry, ...list.filter((item) => item.name !== trimmed)])
                } catch (e) {
                  fail(String(e))
                }
              }}
            >
              <div className="row">
                <input
                  className="grow"
                  aria-label="预设名称"
                  placeholder="预设名称"
                  value={name}
                  maxLength={32}
                  onChange={(e) => setName(e.target.value)}
                />
                <button className="primary" disabled={!trimmed || (!existing && list.length >= 12)}>
                  <Save />
                  {existing ? '覆盖同名预设' : '保存参数'}
                </button>
              </div>
            </form>
            {list.length >= 12 && <small>最多保存 12 组。可输入已有名称覆盖预设。</small>}
            <div className="scroll">
              {list.map((item) => (
                <div className="row" key={item.name}>
                  <span className="grow ellipsis" title={item.name}>
                    {item.name}
                  </span>
                  {remove === item.name ? (
                    <>
                      <button className="secondary" onClick={() => confirm('')}>
                        取消
                      </button>
                      <button className="danger" onClick={() => write(list.filter((p) => p !== item))}>
                        确认删除
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="secondary"
                        onClick={() => {
                          try {
                            apply(restoreSettings(spec, item, textures))
                            close()
                          } catch (e) {
                            fail(String(e))
                          }
                        }}
                      >
                        载入
                      </button>
                      <button
                        className="icon"
                        title={'删除预设 · ' + item.name}
                        onClick={() => confirm(item.name)}
                      >
                        <Trash2 />
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          </>
        ) : (
          <>
            <p className="warn">无法读取当前材质的预设，可能是本机存储不可用或记录已损坏。</p>
            <button className="danger" onClick={() => (remove ? write([]) : confirm('all'))}>
              {remove ? '确认清除当前材质的预设' : '清除损坏的预设'}
            </button>
          </>
        )}
        {error && (
          <p className="red" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
