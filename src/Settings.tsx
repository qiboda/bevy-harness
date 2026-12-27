import { useState, useEffect, type ReactNode } from 'react'
import {
  KeyRound,
  SlidersHorizontal,
  Trash2,
  CheckCircle2,
  Save,
  MessageCircle,
  LogIn,
} from 'lucide-react'
import { invoke } from './types'
import { Busy, Modal } from './ui'

export function Settings({
  initial,
  temporary,
  setTemporary,
  close,
  children,
}: {
  initial: 'project' | 'api' | 'chatgpt'
  temporary: boolean
  setTemporary: (value: string) => void
  close: () => void
  children: ReactNode
}) {
  const [section, tab] = useState(initial)
  const [saved, setSaved] = useState<boolean | null>(null)
  const [key, setKey] = useState('')
  const [pending, wait] = useState(true)
  const [error, fail] = useState('')
  const [deleting, confirm] = useState(false)
  useEffect(() => {
    invoke<boolean>('deepseek_key_saved')
      .then(setSaved)
      .catch((e) => fail(String(e)))
      .finally(() => wait(false))
  }, [])
  const change = async (remove: boolean) => {
    if (pending || (!remove && !key.trim())) return
    wait(true)
    fail('')
    try {
      if (remove) await invoke('delete_deepseek_key')
      else await invoke('save_deepseek_key', { apiKey: key.trim() })
      setSaved(!remove)
      setTemporary('')
      setKey('')
      confirm(false)
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="设置" close={close}>
      <div className="segment settingTabs">
        <button className={section === 'project' ? 'on' : ''} onClick={() => tab('project')}>
          <SlidersHorizontal />
          项目
        </button>
        <button className={section === 'chatgpt' ? 'on' : ''} onClick={() => tab('chatgpt')}>
          <MessageCircle />
          ChatGPT
        </button>
        <button className={section === 'api' ? 'on' : ''} onClick={() => tab('api')}>
          <KeyRound />
          DeepSeek API
        </button>
      </div>
      <div hidden={section !== 'project'}>{children}</div>
      {section === 'chatgpt' && <ChatGPTLogin />}
      <div hidden={section !== 'api'}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!deleting) change(false)
          }}
        >
          <div className="row">
            <b>DeepSeek API Key</b>
            <span className="grow" />
            {pending ? (
              <Busy />
            ) : temporary ? (
              <span className="warn">使用临时密钥</span>
            ) : saved ? (
              <span className="row accent">
                <CheckCircle2 />
                已保存
              </span>
            ) : (
              <small>未保存</small>
            )}
          </div>
          <label>
            {saved ? '输入新密钥' : '输入密钥'}
            <input
              type="password"
              aria-label="DeepSeek API Key"
              autoComplete="off"
              spellCheck={false}
              disabled={pending || deleting}
              placeholder={saved ? '已保存的密钥不会回显' : 'sk-…'}
              value={key}
              onChange={(e) => {
                setKey(e.target.value)
                fail('')
              }}
            />
          </label>
          <small>
            保存到 Windows
            凭据管理器，供本机当前用户的所有项目使用。临时密钥仅用于当前项目，切换项目或退出后清空。
          </small>
          {temporary && (
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => setTemporary('')}
            >
              停止使用临时密钥
            </button>
          )}
          {!saved && !temporary && <small>未填写时使用环境变量 BEVY_HARNESS_API_KEY。</small>}
          {error && (
            <span className="red" role="alert">
              {error}
            </span>
          )}
          {deleting ? (
            <>
              <span>删除本机已保存的密钥？此操作会影响所有项目，不会撤销 DeepSeek 账户中的密钥。</span>
              <div className="row end">
                <button type="button" className="secondary" onClick={() => confirm(false)}>
                  取消
                </button>
                <button type="button" className="danger" disabled={pending} onClick={() => change(true)}>
                  确认删除
                </button>
              </div>
            </>
          ) : (
            <div className="row end">
              {(saved || (saved === null && error)) && (
                <button
                  type="button"
                  className="icon red"
                  title="删除已保存的密钥"
                  aria-label="删除已保存的密钥"
                  disabled={pending}
                  onClick={() => confirm(true)}
                >
                  <Trash2 />
                </button>
              )}
              <span className="grow" />
              <button
                type="button"
                className="secondary"
                disabled={pending || !key.trim()}
                onClick={() => {
                  setTemporary(key.trim())
                  setKey('')
                  close()
                }}
              >
                仅本次使用
              </button>
              <button className="primary" disabled={pending || !key.trim()}>
                <Save />
                {saved ? '更新密钥' : '保存密钥'}
              </button>
            </div>
          )}
        </form>
      </div>
    </Modal>
  )
}

function ChatGPTLogin() {
  const [ready, setReady] = useState(false)
  const [pending, setPending] = useState('正在检查登录状态…')
  const [error, fail] = useState('')
  const check = async (start: boolean) => {
    setPending(start ? '请在浏览器中完成登录…' : '正在检查登录状态…')
    fail('')
    try {
      setReady(await invoke<boolean>('chatgpt_login', { start }))
    } catch (e) {
      fail(String(e))
    } finally {
      setPending('')
    }
  }
  useEffect(() => {
    check(false)
  }, [])
  return (
    <div>
      <div className="row">
        <b>ChatGPT 账号</b>
        <span className="grow" />
        {pending ? (
          <span className="row muted">
            <Busy />
            {pending}
          </span>
        ) : ready ? (
          <span className="row accent">
            <CheckCircle2 />
            已登录
          </span>
        ) : (
          <span className="muted">未登录</span>
        )}
      </div>
      <p>
        使用 Codex 的 ChatGPT 登录状态，无需填写 API 密钥。登录后，在 Agent 顶部选择「ChatGPT ·
        Codex」即可使用。
      </p>
      <p>任务和工具读取的内容会发送给 OpenAI，消耗账号的 Codex 用量。切换到其他服务会新建对话。</p>
      {error && (
        <p className="red" role="alert">
          {error}
        </p>
      )}
      <div className="row end">
        <button className="secondary" disabled={!!pending} onClick={() => check(false)}>
          刷新状态
        </button>
        {!ready && (
          <button className="primary" disabled={!!pending} onClick={() => check(true)}>
            <LogIn />
            登录 ChatGPT
          </button>
        )}
      </div>
    </div>
  )
}
