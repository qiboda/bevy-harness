// Real SDK, runtime, stdio MCP and Cargo. Only the Messages endpoint is simulated.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'

const exe = resolve(process.argv[2] ?? 'target/debug/bevy-harness.exe')
const agent = resolve(process.argv[3] ?? 'agent')
const temp = await mkdtemp(join(tmpdir(), 'bevy-agent-'))
const live = process.argv[4]
const project = live ? resolve(live) : join(temp, 'demo game')
const home = join(temp, 'private')
const target = live ? 'bevy/example/3d_scene' : 'probe/bin/probe'
const model = 'deepseek-flash'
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
      ['bevy_start', { target, mode: 'run', timeout: 240 }],
      ['bevy_status', { waitMs: 5000 }],
      ['bevy_brp', { method: 'world.summarize' }],
      ['bevy_stop', {}],
    ]
  : [
      ['bevy_read', { path: 'src/main.rs' }],
      ['bevy_edit', { path: 'src/main.rs', before: 'before', after: 'verified' }],
      ['bevy_start', { target, mode: 'check' }],
      ['bevy_status', { waitMs: 5000 }],
    ]
const server = createServer(async (req, res) => {
  try {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    assert.equal(body.model, model)
    const names = body.tools.map((t) => t.name)
    if (!step || second) console.log(req.url, names)
    assert.ok(names.some((n) => n.endsWith('bevy_read')))
    assert.equal(
      names.some((n) => n.endsWith('bevy_edit')),
      !second && !live,
    )
    assert.match(JSON.stringify([body.system, body.messages]), new RegExp(target))
    assert.ok(!JSON.stringify(body.tools).includes('world.mutate_components'))
    assert.ok(!names.some((n) => /bash|pwsh|shell/i.test(n)))
    if (second) assert.ok(JSON.stringify(body.messages).includes('verified check'))
    if (step > 0 && !second) {
      const result = body.messages.at(-1).content.find((c) => c.type === 'tool_result')
      assert.ok(result && !result.is_error, JSON.stringify(result).slice(0, 400))
      const payload = JSON.parse(result.content[0].text)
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
        assert.ok(payload.total_entities > 0)
        console.log('3d_scene entities', payload.total_entities)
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
      exe,
      target,
      port: 15702,
      toolchain: 'default',
      model,
      edit: !second && !live,
      control: false,
      apiKey: 'test-key',
      prompt: second ? 'repeat' : live ? 'inspect 3d_scene' : 'fix the example',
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
  return result.sessionId
}
try {
  const id = await run()
  if (!live) {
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
