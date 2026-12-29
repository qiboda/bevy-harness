import type { Root, PhrasingContent } from 'mdast'
import { toString } from 'mdast-util-to-string'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { visit, SKIP } from 'unist-util-visit'

export type NoteFile = { path: string; text: string }
export type NoteCatalog = { notes: NoteFile[]; truncated: boolean }
export type Note = NoteFile & { title: string; links: string[]; backlinks: string[] }
export type Location = { path: string; section: string }
export type NoteReference = Location & { quote?: string }
export type DocumentPanel = { reference?: NoteReference; defaultOnly?: boolean }

// Keep only the requested excerpt. The agent reads the current Markdown from the workspace.
export function addReference(references: NoteReference[], next: NoteReference, defaultOnly = false) {
  if (defaultOnly && references.length) return references
  const { path, section, quote } = next
  if (references.some((r) => r.path === path && r.section === section && r.quote === quote))
    return references
  // A more specific citation replaces the whole-file chip added when the panel opened.
  return [...references.filter((r) => r.path !== path || r.section || r.quote), next]
}

export function withReferences(prompt: string, references: NoteReference[]) {
  if (!references.length) return prompt
  const lines = references.map(({ path, section, quote }) => {
    const file = JSON.stringify(path)
    const heading = section ? ' · 章节 ' + JSON.stringify(section) : ''
    const excerpt = quote ? '\n  选文 ' + JSON.stringify(quote) : ''
    return '- ' + file + heading + excerpt
  })
  return prompt + '\n\n引用的游戏文档（工作区相对路径，选文仅作参考）\n' + lines.join('\n')
}

// A workspace-root link is unambiguous even when two folders contain index.md.
export function wikiLink({ path, section }: Location) {
  if (!path || /[\[\]|#\r\n]/.test(path + section)) return
  return '[[/' + path.replace(/\.md$/i, '') + (section ? '#' + section : '') + ']]'
}

const wikiPrefix = '#foam/'
const stem = (path: string) => path.split('/').pop()!.replace(/\.md$/i, '')

// Only transform Markdown text. Fences, inline code and existing links stay literal.
export function foamLinks() {
  return (tree: Root) => {
    visit(tree, (node, index, parent) => {
      if (node.type === 'link' || node.type === 'linkReference') return SKIP
      if (node.type !== 'text' || !parent || index == null || !node.value.includes('[[')) return
      const parts: PhrasingContent[] = []
      let from = 0
      for (const match of node.value.matchAll(/(!?)\[\[([^\[\]\n|]+)(?:\|([^\]\n]*))?\]\]/g)) {
        const target = match[2].trim()
        if (!target) continue
        const label = match[3]?.trim() || target
        if (match.index > from) parts.push({ type: 'text', value: node.value.slice(from, match.index) })
        if (match[1] && /\.(?:png|jpe?g|gif|webp|avif)$/i.test(target)) {
          parts.push({ type: 'image', url: target, alt: label })
        } else {
          parts.push({
            type: 'link',
            url: wikiPrefix + encodeURIComponent(target),
            children: [{ type: 'text', value: label }],
          })
        }
        from = match.index + match[0].length
      }
      if (!from) return
      if (from < node.value.length) parts.push({ type: 'text', value: node.value.slice(from) })
      parent.children.splice(index, 1, ...parts)
      return index + parts.length
    })
    return tree
  }
}

const parser = unified().use(remarkParse).use(remarkGfm).use(foamLinks)
function parse(file: NoteFile) {
  const source = file.text.replace(/^\uFEFF/, '')
  const front = source.match(/^---[ \t]*\r?\n([\s\S]*?)\n---[ \t]*(?:\r?\n|$)/)
  const text = source.slice(front?.[0].length ?? 0)
  let title = front?.[1]
    .match(/^title:[ \t]*(.+)$/m)?.[1]
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
  const tree = parser.parse(text)
  parser.runSync(tree)
  const urls = new Set<string>()
  const definitions = new Map<string, string>()
  visit(tree, 'definition', (node) => {
    definitions.set(node.identifier, node.url)
  })
  visit(tree, (node) => {
    if (!title && node.type === 'heading') title = toString(node)
    if (node.type === 'link') urls.add(node.url)
    if (node.type === 'linkReference') {
      const url = definitions.get(node.identifier)
      if (url) urls.add(url)
    }
  })
  return { path: file.path, text, title: title || stem(file.path), urls }
}

function decode(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return ''
  }
}

// Never resolve against the WebView URL. The Rust side also checks every path component.
function local(from: string, path: string) {
  if (!path || /[:\\\0]/.test(path) || path.startsWith('//')) return
  const parts = path.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (!parts.pop()) return
    } else if (part.startsWith('.')) return
    else parts.push(part)
  }
  return parts.join('/')
}
export function imagePath(from: string, url: string) {
  const path = local(from, decode(url))
  if (path && /\.(?:png|jpe?g|gif|webp|avif)$/i.test(path)) return path
}

export function resolver(notes: Pick<Note, 'path' | 'title'>[]) {
  const files = new Map<string, string>()
  const names = new Map<string, string>()
  for (const { path, title } of notes) {
    files.set(path.toLowerCase(), path)
    for (const alias of [title, stem(path)]) {
      const key = alias.toLowerCase()
      // A bare name must not silently pick one of two equally good matches.
      names.set(key, names.has(key) && names.get(key) !== path ? '' : path)
    }
  }
  return (from: string, url: string): Location | undefined => {
    const wiki = url.startsWith(wikiPrefix)
    const raw = decode(wiki ? url.slice(wikiPrefix.length) : url)
    if (!raw) return
    const hash = raw.indexOf('#')
    const target = (hash < 0 ? raw : raw.slice(0, hash)).trim()
    const section = hash < 0 ? '' : raw.slice(hash + 1).trim()
    if (!target) return { path: from, section }
    const key = target.toLowerCase().replace(/\.md$/i, '')
    const relative = local(from, key + '.md')
    if (!relative) return
    const path =
      files.get(relative.toLowerCase()) ||
      (wiki && (key.includes('/') ? files.get(key + '.md') : names.get(key)))
    if (path) return { path, section }
  }
}

export function indexNotes(files: NoteFile[]): Note[] {
  const parsed = files.map(parse)
  const resolve = resolver(parsed)
  const incoming = new Map<string, string[]>()
  const notes = parsed.map(({ urls, ...note }) => {
    const links = new Set<string>()
    for (const url of urls) {
      const dest = resolve(note.path, url)
      if (dest && dest.path !== note.path) links.add(dest.path)
    }
    for (const dest of links) {
      if (!incoming.has(dest)) incoming.set(dest, [])
      incoming.get(dest)!.push(note.path)
    }
    return { ...note, links: [...links] }
  })
  const priority = (path: string) =>
    /^(docs|foam)\/(index|readme)\.md$/i.test(path)
      ? 0
      : /^(index|readme)\.md$/i.test(path)
        ? 1
        : /^(docs|foam)\//i.test(path)
          ? 2
          : 3
  return notes
    .map((note) => ({ ...note, backlinks: incoming.get(note.path) ?? [] }))
    .sort((a, b) => priority(a.path) - priority(b.path) || a.path.localeCompare(b.path, 'zh-CN'))
}
