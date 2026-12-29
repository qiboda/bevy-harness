// Real SDK, runtime, stdio MCP and Cargo. Simulate the Files and Messages endpoints.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { attachments } from './agent-attachments.mjs'

const exe = resolve(process.argv[2] ?? 'target/debug/bevy-harness.exe')
const agent = resolve(process.argv[3] ?? 'agent')
const temp = await mkdtemp(join(tmpdir(), 'bevy-agent-'))
const computer = process.argv.includes('--computer')
const art = computer || process.argv.includes('--art')
const live = process.argv[4]?.startsWith('--') ? undefined : process.argv[4]
assert.ok(!live || !art, '美术工具测试仅可使用临时工程')
const project = live ? resolve(live) : join(temp, 'demo game')
const home = join(temp, 'private')
const target = live ? 'bevy/example/3d_scene' : 'probe/bin/probe'
const model = process.argv.includes('--pro') ? 'deepseek-v4-pro' : 'deepseek-flash'
const files = model === 'deepseek-flash' ? attachments : attachments.slice(0, 1)
if (!live) {
  await mkdir(join(project, 'src'), { recursive: true })
  await writeFile(
    join(project, 'Cargo.toml'),
    '[package]\nname="probe"\nversion="0.1.0"\nedition="2024"\n',
  )
  await writeFile(join(project, 'src/main.rs'), 'fn main(){println!("before");}\n')
}
let step = 0,
  second = false,
  sequence = 0
const operations = live
  ? [
      ['bevy_project', { search: target }],
      [
        'bevy_start',
        { target, mode: 'run', headless: true, features: ['bevy_ci_testing'], timeout: 240 },
      ],
      ['bevy_status', { waitMs: 5000 }],
      ['bevy_scene', { view: 'state' }],
      ['bevy_screenshot', {}],
      ['bevy_scene', { view: 'cameras' }],
      ['bevy_scene', { view: 'lights' }],
      ['bevy_stop', {}],
    ]
  : [
      ['bevy_read', { path: 'src/main.rs' }],
      ['bevy_edit', { path: 'src/main.rs', before: 'before', after: 'verified' }],
      ['bevy_start', { target, mode: 'check' }],
      ['bevy_status', { waitMs: 5000 }],
    ]
if (!live && !art) {
  await writeFile(join(project, '规则.md'), '旧版')
  operations.push(
    ['bevy_edit', { path: '规则.md', before: '旧版', after: '草稿' }],
    ['bevy_read', { path: '规则.md' }],
    ['bevy_edit', { path: '规则.md', before: '草稿', after: '旧版' }],
    ['bevy_atom', { target }],
  )
}
if (art) {
  operations.push([
    'bevy_blender',
    {
      name: 'gem',
      format: computer ? 'draft' : 'glb',
      objects: [{ shape: 'ico', color: '#4C99FF' }],
    },
  ])
  if (computer) operations.push(['bevy_computer', { action: 'export', frame: 1, format: 'glb' }])
}
const server = createServer(async (req, res) => {
  try {
    if (req.url === '/v1/files') {
      const form = await new Response(req, { headers: req.headers }).formData()
      const file = form.get('file')
      assert.ok(file.type.startsWith('image/') && file.size > 0)
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          id: 'file-fixture',
          type: 'file',
          filename: file.name,
          mime_type: file.type,
          size_bytes: file.size,
          created_at: new Date().toISOString(),
        }),
      )
      return
    }
    req.setEncoding('utf8')
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    assert.doesNotMatch(raw, /private-atom-root|--atom-root/)
    assert.equal(body.model, model)
    // DSH appends a replacement system section to the conversation on permission changes.
    const context = JSON.stringify([body.system, body.messages])
    const start = context.lastIndexOf('You are the Bevy game development agent')
    assert.ok(start >= 0)
    const instructions = context.slice(start)
    assert.ok(instructions.includes('Foam-compatible Markdown'))
    assert.ok(instructions.includes('docs/index.md') && instructions.includes('[[战斗#闪避]]'))
    assert.equal(instructions.includes('File editing is disabled'), second || !!live)
    assert.equal(instructions.includes('copyable draft'), second || !!live)
    if (!live && !step) {
      const content = body.messages.flatMap((message) => message.content)
      assert.ok(content.some((block) => block.text?.includes(attachments[0].data)))
      const image = content.find((block) => block.type === 'image')
      if (model === 'deepseek-flash') {
        assert.deepEqual(image?.source, { type: 'file', file_id: 'file-fixture' })
      } else assert.equal(image, undefined)
    }
    const names = body.tools.map((t) => t.name)
    if (!step || second) console.log(req.url, names)
    if (!art && second) {
      assert.ok(instructions.includes('document sidebar'))
      assert.ok(!names.some((n) => n.endsWith('bevy_atom')))
      assert.ok(!names.some((n) => n.endsWith('bevy_start') || n.endsWith('bevy_brp')))
      assert.ok(!names.some((n) => n.endsWith('bevy_scene')))
    } else {
      assert.ok(names.some((n) => n.endsWith('bevy_atom')))
      assert.ok(instructions.includes('bevy_atom'))
      assert.ok(names.some((n) => n.endsWith('bevy_scene')))
      assert.ok(instructions.includes('bevy_scene'))
      assert.ok(instructions.includes('Scene control is disabled'))
    }
    assert.ok(names.some((n) => n.endsWith('bevy_read')))
    assert.equal(
      names.some((n) => n.endsWith('bevy_blender')),
      art && !second,
    )
    assert.equal(
      names.some((n) => n.endsWith('bevy_computer')),
      computer && !second,
    )
    assert.equal(
      names.some((n) => n.endsWith('bevy_edit')),
      !second && !live,
    )
    assert.match(context, new RegExp(target))
    for (const method of ['world.mutate_components', 'world.spawn_entity', 'world.despawn_entity'])
      assert.ok(!JSON.stringify(body.tools).includes(method))
    assert.ok(!names.some((n) => /bash|pwsh|shell/i.test(n)))
    if (second) assert.ok(JSON.stringify(body.messages).includes('verified check'))
    if (step > 0 && !second) {
      const result = body.messages.at(-1).content.find((c) => c.type === 'tool_result')
      assert.ok(result && !result.is_error, JSON.stringify(result).slice(0, 400))
      const payload = JSON.parse(result.content[0].text)
      if (operations[step - 1][0] === 'bevy_atom') {
        assert.equal(payload.target, target)
        assert.deepEqual(Object.keys(payload.plugins).sort(), ['ability', 'data', 'terrain'])
        for (const status of Object.values(payload.plugins)) assert.ok(!('source' in status))
      } else if (!live && !art && step >= 5) {
        assert.equal(payload.pendingReview, step < 7)
        if (step === 5) assert.equal(payload.saved, false)
        if (step === 6) assert.equal(payload.text, '草稿')
        assert.equal(await readFile(join(project, '规则.md'), 'utf8'), '旧版')
      }
      if (computer && step === 5) {
        assert.ok(payload.width > 0 && payload.objects[0].center)
        if (model === 'deepseek-flash')
          assert.ok(result.content.some((block) => block.type === 'image' && block.source))
        console.log(
          'Blender observation',
          result.content.map((block) => block.type),
        )
      }
      if (art && step === operations.length) {
        assert.equal(payload.assetPath, 'generated/gem.glb')
        assert.equal((await readFile(join(project, payload.path))).length, payload.bytes)
      }
      if (step === 1)
        assert.ok(live ? payload.targets[0].key === target : payload.text.includes('before'))
      if (step === (live ? 3 : 4)) {
        const { state, brpPort } = payload.summary
        if (live ? !brpPort : state !== 'success') {
          assert.equal(state, 'running')
          step--
          await new Promise((r) => setTimeout(r, 700))
        } else console.log('Cargo', state, 'BRP', brpPort)
      }
      if (live && step === 4) {
        assert.ok(payload.world.total_entities > 0)
        console.log('3d_scene entities', payload.world.total_entities)
        await new Promise((r) => setTimeout(r, 1800))
      }
      if (live && step === 5) {
        assert.ok(payload.image.width > 0 && payload.image.headless)
        const image = result.content.find((block) => block.type === 'image')
        if (model === 'deepseek-flash') assert.ok(image?.source, 'No screenshot reached the mock model')
        else assert.equal(image, undefined)
        console.log('Game frame', payload.image, image?.source.type)
      }
      if (live && (step === 6 || step === 7)) {
        const type = step === 6 ? '::Camera3d' : '::PointLight'
        assert.ok(payload.items.some((row) => row.matched.some((t) => t.endsWith(type))))
      }
    }
    const action = operations[step]
    const tool = action && names.find((n) => n.endsWith(action[0]))
    step++
    sequence++
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (type, data = {}) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
    send('message_start', {
      message: {
        id: 'msg_' + sequence,
        type: 'message',
        role: 'assistant',
        content: [],
        model,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 20, output_tokens: 0 },
      },
    })
    send('content_block_start', {
      index: 0,
      content_block: action
        ? { type: 'tool_use', name: tool, input: {}, id: 'toolu_' + sequence }
        : { type: 'text', text: '' },
    })
    send('content_block_delta', {
      index: 0,
      delta: action
        ? { type: 'input_json_delta', partial_json: JSON.stringify(action[1]) }
        : { type: 'text_delta', text: second ? 'resumed' : 'verified check' },
    })
    send('content_block_stop', { index: 0 })
    send('message_delta', {
      delta: { stop_reason: action ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 16 },
    })
    send('message_stop')
    res.end()
  } catch (error) {
    console.error(error)
    res.writeHead(400)
    res.end('Invalid test request')
    process.exitCode = 1
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
async function run(sessionId) {
  const child = spawn(
    join(agent, 'node_modules/node-win-x64/bin/node.exe'),
    [join(agent, 'bridge.mjs')],
    {
      cwd: agent,
      windowsHide: true,
      env: {
        ...process.env,
        DSH_HOME: join(temp, 'forbidden'),
        DSH_BIN: join(temp, 'missing'),
        BEVY_HARNESS_TEST_URL: 'http://127.0.0.1:' + server.address().port,
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  const events = []
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    console.log(line.slice(0, 1600))
    events.push(JSON.parse(line))
  })
  const timer = setTimeout(() => child.kill(), live ? 270000 : 85000)
  child.stdin.write(
    JSON.stringify({
      project,
      home,
      atomRoot: join(temp, 'private-atom-root'),
      exe,
      target,
      port: 15702,
      toolchain: 'default',
      model,
      edit: !second && !live,
      documentsOnly: second && !art,
      art: art && !second,
      computer: computer && !second,
      control: false,
      apiKey: 'test-key',
      prompt: second ? '整理游戏的核心玩法文档。' : live ? 'inspect 3d_scene' : 'fix the example',
      attachments: live || second ? [] : files,
      sessionId,
    }) + '\n',
  )
  const [code] = await once(child, 'close')
  clearTimeout(timer)
  assert.equal(code, 0)
  const result = events.at(-1)
  assert.equal(result.kind, 'final')
  assert.ok(result.sessionId)
  assert.equal(result.text, second ? 'resumed' : 'verified check')
  if (!second) assert.ok(events.some((e) => e.kind === 'tool'))
  assert.equal(
    events.some((e) => e.kind === 'result' && e.text.endsWith('assets/generated/gem.glb')),
    art && !second,
  )
  return result.sessionId
}
try {
  const id = await run()
  if (!live) {
    const logs = await readdir(home, { recursive: true })
    const log = logs.find((p) => p.endsWith(join(id, 'session.v4.jsonl')))
    const user = (await readFile(join(home, log), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse)
      .find((e) => e.type === 'user/message' && e.data.source.kind === 'user')
    assert.equal(user.data.content[0].text, 'fix the example')
    assert.ok(user.data.content[1].text.startsWith('\n\n[Bevy Harness attachment] '))
    assert.match(await readFile(join(project, 'src/main.rs'), 'utf8'), /verified/)
    second = true
    assert.equal(await run(id), id)
  }
  assert.ok(!(await readdir(temp)).includes('forbidden'))
  console.log(
    live
      ? 'PASS: DSH + Bevy 3d_scene + BRP'
      : 'PASS: DSH read, edit, Cargo check, status, resume and permissions',
  )
} finally {
  server.close()
  await rm(temp, { recursive: true, force: true, maxRetries: 4 })
}
