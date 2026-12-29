import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { copyText } from './ui'
import { menuGroups, menuIndex, menuOffset, type Item, type Choice } from './menu'
import './context-menu.css'
export { action, copy } from './menu'

type Open = (e: MouseEvent, title: string, ...groups: Choice[][]) => void
type Menu = {
  title: string
  groups: Item[][]
  x: number
  y: number
  parent: Element
  previous: Element | null
}

const OpenMenu = createContext<Open>(() => {})
export const useContextMenu = () => useContext(OpenMenu)

export function selectedText(e: MouseEvent) {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return
  const range = selection.getRangeAt(0)
  if (!range.intersectsNode(e.target as Node)) return
  if (e.button !== 2) return selection.toString()
  const inside = [...range.getClientRects()].some(
    (r) => r.left <= e.clientX && e.clientX <= r.right && r.top <= e.clientY && e.clientY <= r.bottom,
  )
  if (inside) return selection.toString()
}

export function ContextMenus({ children }: { children: ReactNode }) {
  const [menu, show] = useState<Menu>()
  const [notice, notify] = useState<{ text: string }>()
  const panel = useRef<HTMLDivElement>(null)

  const open = useCallback<Open>((e, title, ...groups) => {
    const target = e.target as Element
    // Preserve native editing, IME and media controls.
    if (
      target.closest('textarea, [contenteditable="true"], video, audio') ||
      (target instanceof HTMLInputElement &&
        /^(text|search|password|number|url|email|tel)$/.test(target.type))
    )
      return
    e.preventDefault()
    e.stopPropagation()
    const dialog = target.closest('dialog')
    if (dialog && !dialog.contains(e.currentTarget)) {
      groups = []
      title = ''
    }
    const items = menuGroups(groups, selectedText(e))
    if (!items.length) return
    const rect = target.getBoundingClientRect()
    show({
      title,
      groups: items,
      parent: dialog ?? document.body,
      previous: document.activeElement,
      x: e.button === 2 ? e.clientX : rect.left + 12,
      y: e.button === 2 ? e.clientY : rect.bottom,
    })
  }, [])

  useLayoutEffect(() => {
    const el = panel.current
    if (!el || !menu) return
    el.style.left = menuOffset(menu.x, el.offsetWidth, window.innerWidth) + 'px'
    el.style.top = menuOffset(menu.y, el.offsetHeight, window.innerHeight) + 'px'
    el.querySelector('button')?.focus({ preventScroll: true })
    const dismiss = () => show(undefined)
    const outside = (e: Event) => {
      if (!el.contains(e.target as Node)) dismiss()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('wheel', outside, true)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('wheel', outside, true)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
    }
  }, [menu])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => notify(undefined), 1400)
    return () => clearTimeout(timer)
  }, [notice])

  const close = () => {
    show(undefined)
    if (menu?.previous instanceof HTMLElement) menu.previous.focus({ preventScroll: true })
  }
  const choose = async (item: Item) => {
    close()
    if ('run' in item) item.run()
    else notify({ text: (await copyText(item.text)) ? '已复制' : '无法写入剪贴板' })
  }

  return (
    <OpenMenu.Provider value={open}>
      <div style={{ display: 'contents' }} onContextMenu={(e) => open(e, '')}>
        {children}
      </div>
      {menu &&
        createPortal(
          <div
            className="contextMenu"
            ref={panel}
            role="menu"
            aria-label={menu.title || '快捷操作'}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Escape' || e.key === 'Tab') {
                e.preventDefault()
                close()
                return
              }
              const buttons = [...e.currentTarget.querySelectorAll('button')]
              const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
              const next = menuIndex(e.key, i, buttons.length)
              if (next !== undefined) {
                e.preventDefault()
                buttons[next].focus()
              }
            }}
          >
            {menu.title && (
              <div className="menuCaption ellipsis" title={menu.title}>
                {menu.title}
              </div>
            )}
            {menu.groups.map((items, index) => (
              <div key={index} role="group">
                {items.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className={item.danger ? 'menuDanger' : undefined}
                    onClick={() => choose(item)}
                  >
                    <item.icon />
                    {item.label}
                    {item.shortcut && <kbd>{item.shortcut}</kbd>}
                  </button>
                ))}
              </div>
            ))}
          </div>,
          menu.parent,
        )}
      {notice && (
        <div className="menuNotice" role="status">
          {notice.text}
        </div>
      )}
    </OpenMenu.Provider>
  )
}
