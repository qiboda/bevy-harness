// Read the graph syntax shared by .ability and .buff. Game-specific kind, slot
// and value checks belong to the game's atom_ability catalog.
export type AtomParam = { name: string; value: string; line: number }
export type AtomNode = { id: string; kind: string; line: number; inputs: AtomParam[] }
export type AtomEdge = {
  from: string
  to: string
  output: string
  input: string
  kind: 'exec' | 'data'
  line: number
}
export type AtomScript = {
  meta: AtomParam[]
  values: AtomParam[]
  nodes: AtomNode[]
  edges: AtomEdge[]
}

type Token = { type: string; text: string; line: number }
function fail(line: number, reason: string): never {
  throw new Error('第 ' + line + ' 行 · ' + reason)
}

function tokenize(text: string) {
  const tokens: Token[] = []
  const pattern =
    /[ \t\r\n]+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\[\s\S])*"|\$?[A-Za-z_]\w*|-?\d+(?:\.\d*)?|-\.\d+|[{}\[\]:,;=.]/y
  let line = 1
  let pos = 0
  while (pos < text.length) {
    const token = pattern.exec(text)?.[0]
    if (!token) {
      if (text.startsWith('/*', pos)) fail(line, '块注释没有闭合')
      if (text[pos] === '"') fail(line, '字符串没有闭合')
      fail(line, '无法识别字符 ' + text[pos])
    }
    const start = line
    for (const ch of token) if (ch === '\n') line++
    pos += token.length
    if (/^[ \t\r\n/]/.test(token)) continue
    if (tokens.length >= 32_768) fail(start, '脚本过长，请查看原文')
    if (token[0] === '"') {
      const value = token.slice(1, -1).replace(/\\([\s\S])/g, (_, ch) => {
        if (ch === 'n') return '\n'
        if (ch === 't') return '\t'
        if (ch === '\\' || ch === '"') return ch
        fail(start, '不支持的转义 \\' + ch)
      })
      tokens.push({ type: 'string', text: value, line: start })
    } else {
      const type = /^[A-Za-z_]/.test(token) ? 'id' : /^[\d-]/.test(token) ? 'number' : token[0]
      if (type === 'id' && token.length > 256) fail(start, '标识符超过 256 个字符')
      tokens.push({ type, text: token, line: start })
    }
  }
  tokens.push({ type: 'end', text: '文件结尾', line })
  return tokens
}

export function parseAtomScript(text: string): AtomScript {
  const tokens = tokenize(text.replace(/^\uFEFF/, ''))
  const graph: AtomScript = { meta: [], values: [], nodes: [], edges: [] }
  const ids = new Set<string>()
  const execs = new Set<string>()
  const headers = new Set<string>()
  let index = 0
  const peek = () => tokens[index]
  function take(type: string, label = type) {
    const token = peek()
    if (token.type !== type) fail(token.line, '需要' + label + '，遇到 ' + token.text.slice(0, 64))
    index++
    return token
  }
  function eat(type: string) {
    if (peek().type !== type) return false
    index++
    return true
  }
  function block(open: '{' | '[', item: () => void) {
    const close = open === '{' ? '}' : ']'
    const { line } = take(open)
    while (!eat(close)) {
      if (peek().type === 'end') fail(line, '缺少 ' + close)
      item()
      separators()
    }
  }
  function separators() {
    while (peek().type === ',' || peek().type === ';') index++
  }
  function list(item: () => string, nonempty = false): string {
    if (!eat('[')) return item()
    const values: string[] = []
    while (!eat(']')) {
      values.push(item())
      if (!eat(',')) {
        take(']')
        break
      }
    }
    if (nonempty && !values.length) fail(tokens[index - 1].line, '逐级数值不能为空')
    return '[' + values.join(', ') + ']'
  }

  const number = () => take('number', '数字').text
  const word = () => take('id', '标识符').text
  const label = () => (peek().type === 'string' ? take('string').text : word())
  function headerValue(section: string, key: Token) {
    const { text: name, line } = key
    if (section === 'values') return list(number, true)
    if (section === 'meta') {
      if (['slot', 'targeting', 'trigger'].includes(name)) return word()
      if (name === 'name' || name === 'description') return take('string', '双引号字符串').text
      if (name === 'ranks') {
        const value = number()
        if (!Number.isInteger(+value) || +value < 1) fail(line, 'ranks 需要正整数')
        return value
      }
    } else {
      if (['series', 'name', 'description'].includes(name)) return label()
      if (name === 'duration' || name === 'interval') return number()
      if (name === 'stack_mode') return word()
      if (name === 'rank' || name === 'max_layer') {
        const value = number()
        if (!Number.isInteger(+value)) fail(line, name + ' 需要整数')
        return value
      }
      if (/^(?:(?:start|abort)_(?:required|disabled)|start_(?:added|removed))$/.test(name))
        return list(label)
    }
    fail(line, section + ' 中无法识别字段 ' + name)
  }

  function edge(item: AtomEdge) {
    if (graph.edges.length >= 256) fail(item.line, '连线超过 256 条，请查看原文')
    if (item.kind === 'exec') {
      const key = item.from + '.' + item.output + '>' + item.to
      if (execs.has(key)) fail(item.line, '重复的执行连线 ' + key)
      execs.add(key)
    }
    graph.edges.push(item)
  }

  function operand(to: string, input: string, depth: number): string {
    const { type, text, line } = peek()
    if (depth > 48) fail(line, '参数嵌套超过 48 层')
    if (type === '[') return list(() => operand(to, input, depth + 1))
    if (!['id', 'string', 'number', '$'].includes(type)) fail(line, '缺少参数值')
    index++
    if (type !== 'id' || !eat('.')) return text
    const output = take('id', '输出槽名').text
    edge({ from: text, to, output, input, line, kind: 'data' })
    return text + '.' + output
  }

  function node(token: Token, depth: number) {
    const { text: id, line } = token
    if (depth > 48) fail(line, '节点嵌套超过 48 层')
    if (ids.size >= 128) fail(line, '节点超过 128 个，请查看原文')
    if (['meta', 'buff', 'values', 'on_hit'].includes(id)) fail(line, id + ' 是保留字')
    if (ids.has(id)) fail(line, '节点 ID 重复 ' + id)
    ids.add(id)
    take(':')
    let kind = take('id', '节点类型').text
    while (eat('.')) kind += '.' + word()
    const inputs: AtomParam[] = []
    graph.nodes.push({ id, kind, line, inputs })
    if (peek().type !== '{') return
    const seen = new Set<string>()
    let onHit = false
    function binding(key: Token, prefix = '') {
      const name = prefix + key.text
      if (seen.has(name)) fail(key.line, '重复的参数 ' + name)
      seen.add(name)
      take('=')
      inputs.push({ name, line: key.line, value: operand(id, name, 0) })
    }
    block('{', () => {
      const key = take('id', '参数名或出口名')
      if (key.text === 'on_hit' && peek().type === '{') {
        if (onHit) fail(key.line, 'on_hit 块重复')
        onHit = true
        block('{', () => binding(take('id', '参数名'), 'on_hit.'))
      } else if (peek().type === '[') {
        block('[', () => {
          const child = take('id', '子节点 ID')
          edge({
            from: id,
            to: child.text,
            output: key.text,
            input: 'start',
            line: child.line,
            kind: 'exec',
          })
          if (peek().type === ':') node(child, depth + 1)
        })
      } else binding(key)
    })
  }

  while (peek().type !== 'end') {
    const token = take('id', '节点 ID 或头部声明')
    const section = token.text
    if (peek().type === '{' && ['meta', 'buff', 'values'].includes(section)) {
      if (headers.has(section)) fail(token.line, section + ' 块重复')
      headers.add(section)
      const seen = new Set<string>()
      const params = section === 'values' ? graph.values : graph.meta
      block('{', () => {
        const key = take('id', '字段名')
        if (seen.has(key.text)) fail(key.line, '重复的字段 ' + key.text)
        seen.add(key.text)
        take('=')
        params.push({ name: key.text, line: key.line, value: headerValue(section, key) })
      })
    } else node(token, 1)
    separators()
  }
  if (!graph.nodes.length) fail(1, '脚本中没有节点')
  // Resolve forward references. Implicit sources such as trigger.victim have
  // no graph node and remain visible as input values.
  graph.edges = graph.edges.filter((item) => {
    if (!ids.has(item.to)) fail(item.line, '找不到引用的节点 ' + item.to)
    return ids.has(item.from)
  })
  return graph
}
