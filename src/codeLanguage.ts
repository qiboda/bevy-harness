import { StreamLanguage } from '@codemirror/language'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { javascript } from '@codemirror/lang-javascript'
import { htmlLanguage } from '@codemirror/lang-html'
import { cssLanguage } from '@codemirror/lang-css'
import { yaml } from '@codemirror/lang-yaml'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { rust as rustTokens } from '@codemirror/legacy-modes/mode/rust'
import { clike, shader } from '@codemirror/legacy-modes/mode/clike'
import { lua } from '@codemirror/legacy-modes/mode/lua'
import { python } from '@codemirror/legacy-modes/mode/python'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { powerShell } from '@codemirror/legacy-modes/mode/powershell'
import { xml } from '@codemirror/legacy-modes/mode/xml'
import { properties } from '@codemirror/legacy-modes/mode/properties'

// WGSL and RON need lexical highlighting only. Do not treat them as Rust declarations.
const words = (list: string) => Object.fromEntries(list.split(' ').map((word) => [word, true]))
const wgsl = clike({
  name: 'wgsl',
  keywords: words(
    'alias break case const const_assert continue continuing default discard else enable fn for if let loop override requires return struct switch var while',
  ),
  types: words(
    'array atomic bool f16 f32 i32 u32 vec2 vec3 vec4 mat2x2 mat3x3 mat4x4 ptr sampler texture_2d texture_cube',
  ),
  atoms: words('true false'),
  isReservedIdentifier: (word) => word.startsWith('@'),
})

export function codeLanguage(path: string, text: string) {
  const ext = path.split('.').at(-1)?.toLowerCase()
  switch (ext) {
    case 'toml':
    case 'lock':
      return StreamLanguage.define(toml)
    case 'ini':
      return StreamLanguage.define(properties)
    case 'ron':
    case 'scn':
    case 'rhai':
    case 'meta':
      return StreamLanguage.define(rustTokens)
    case 'wesl':
    case 'wgsl':
      return StreamLanguage.define(wgsl)
    case 'hlsl':
    case 'glsl':
    case 'vert':
    case 'frag':
      return StreamLanguage.define(shader)
    case 'md':
    case 'markdown':
      return markdown()
    case 'json':
      return json()
    case 'yaml':
    case 'yml':
      return yaml()
    case 'html':
      return htmlLanguage
    case 'css':
      return cssLanguage
    case 'xml':
    case 'tmx':
      return StreamLanguage.define(xml)
    case 'tsx':
      // Tiled tilesets and React components share the same extension.
      return /^\s*<(?:\?xml|tileset\b)/i.test(text)
        ? StreamLanguage.define(xml)
        : javascript({ typescript: true, jsx: true })
    case 'js':
    case 'jsx':
    case 'cjs':
    case 'json5':
    case 'mjs':
    case 'ts':
      return javascript({ typescript: ext === 'ts', jsx: ext === 'jsx' })
    case 'lua':
      return StreamLanguage.define(lua)
    case 'py':
      return StreamLanguage.define(python)
    case 'sh':
      return StreamLanguage.define(shell)
    case 'ps1':
      return StreamLanguage.define(powerShell)
    default:
      return []
  }
}
