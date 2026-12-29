// Real MCP and Blender, no provider credentials. --computer opens one disposable Blender window.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const exe = resolve(process.argv[2] ?? 'target/debug/bevy-harness.exe')
const computer = process.argv.includes('--computer')
const bevy = process.argv.includes('--bevy')
const engine = resolve(import.meta.dirname, '../../bevy').replaceAll('\\', '/')
const temp = await mkdtemp(join(tmpdir(), 'harness-art-'))
const root = join(temp, '测试 & game')
const pkg = join(root, 'game')
const target = 'art_probe/bin/art_probe'
await mkdir(join(pkg, 'src'), { recursive: true })
if (bevy) await writeFile(join(root, 'Cargo.lock'), await readFile(join(engine, 'Cargo.lock')))
await writeFile(
  join(root, 'Cargo.toml'),
  '[workspace]\nmembers=["game"]\nresolver="3"\n[profile.dev]\ndebug=0\n',
)
await writeFile(
  join(pkg, 'Cargo.toml'),
  '[package]\nname="art_probe"\nversion="0.1.0"\nedition="2024"\n' +
    (bevy ? '[dependencies]\nbevy={ path=' + JSON.stringify(engine) + ' }\n' : ''),
)
await writeFile(join(pkg, 'src/main.rs'), 'fn main() {}\n')
const objects = [
  { shape: 'cylinder', name: 'Trunk', position: [0, 0, 0.5], size: [0.25, 0.25, 1], color: '#7e4c30' },
  {
    shape: 'cone',
    name: 'Crown',
    position: [0, 0, 1.65],
    size: [1.5, 1.5, 2],
    color: '#3a9969',
    segments: 8,
  },
]
const args = ['--mcp', '--project', root, '--agent-edit', '--agent-art', target]
if (computer) args.push('--agent-computer')
const mcp = spawn(exe, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
const closed = once(mcp, 'close')
const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]()
let id = 0
const timer = setTimeout(() => mcp.kill(), bevy ? 1000000 : 150000)
async function request(method, params) {
  mcp.stdin.write(JSON.stringify({ id: ++id, method, params, jsonrpc: '2.0' }) + '\n')
  const { value } = await lines.next()
  assert.ok(value, 'MCP closed')
  const message = JSON.parse(value)
  assert.equal(message.id, id)
  return message.result
}
async function call(name, fields, expectError = false) {
  const result = await request('tools/call', { name, arguments: fields })
  const text = result.content[0].text
  assert.equal(result.isError, expectError, text.slice(0, 350))
  if (expectError) return
  const data = JSON.parse(text)
  if (data.frame) {
    const image = result.content[1]
    assert.equal(image.mimeType, 'image/png')
    const bytes = Buffer.from(image.data, 'base64')
    assert.equal(bytes.readUInt32BE(16), data.width)
    assert.equal(bytes.readUInt32BE(20), data.height)
    assert.ok(bytes.length > 2000)
    console.log(
      'Viewport',
      data.frame,
      data.width,
      data.height,
      data.view,
      data.distance,
      data.objects.map((o) => [o.name, o.center, o.selected, o.position]),
    )
  } else if (data.path) console.log('Imported', data.path, data.bytes)
  return data
}

try {
  const names = (await request('tools/list', {})).tools.map((t) => t.name)
  assert.ok(names.includes('bevy_blender') && names.includes('bevy_texture'))
  assert.equal(names.includes('bevy_computer'), computer)
  await call('bevy_computer', { action: 'screenshot' }, true)
  await call('bevy_blender', { name: '../outside', format: 'glb', objects }, true)
  await call('bevy_blender', { name: 'tree', format: 'glb', objects, script: 'not allowed' }, true)
  const model = await call('bevy_blender', { name: 'tree', format: 'glb', objects })
  assert.equal(model.assetPath, 'generated/tree.glb')
  assert.equal(model.path, 'game/assets/generated/tree.glb')
  assert.match(model.bevy, /WorldAssetRoot/)
  const path = join(root, model.path)
  const before = await readFile(path)
  assert.equal(before.subarray(0, 4).toString(), 'glTF')
  const doc = JSON.parse(before.subarray(20, 20 + before.readUInt32LE(12)))
  assert.equal(doc.meshes.length, 2)
  const animated = await call('bevy_blender', {
    name: 'sail',
    format: 'glb',
    objects: [
      {
        shape: 'mesh',
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 0, 2],
        ],
        faces: [[0, 1, 2]],
        keyframes: [
          { frame: 1, rotation: [0, 0, 0] },
          { frame: 25, rotation: [0, 0, 60] },
        ],
      },
    ],
  })
  const motion = await readFile(join(root, animated.path))
  const animation = JSON.parse(motion.subarray(20, 20 + motion.readUInt32LE(12)))
  assert.equal(animated.frames, 25)
  assert.ok(animation.animations[0].channels.some((c) => c.target.path === 'rotation'))
  await call('bevy_blender', { name: 'tree', format: 'glb', objects }, true)
  assert.deepEqual(await readFile(path), before)
  const sprite = await call('bevy_blender', { name: 'pine', format: 'png', objects })
  assert.equal(sprite.width, 512)
  assert.equal(sprite.height, 512)
  if (process.argv.includes('--ffmpeg')) {
    const input = { name: 'pine_128', source: sprite.assetPath, width: 128, height: 128 }
    const small = await call('bevy_texture', input)
    assert.equal(small.width, 128)
    assert.equal(small.height, 128)
    await call('bevy_texture', { ...input, name: 'outside', source: '../private.png' }, true)
  }
  const draft = { name: 'pine_edited', format: 'draft', objects }
  if (computer) {
    let view = await call('bevy_blender', draft)
    const action = async (fields) =>
      (view = await call('bevy_computer', { frame: view.frame, ...fields }))
    const [x, y] = view.objects[1].center
    await action({ action: 'click', x, y })
    assert.ok(view.objects[1].selected)
    await call('bevy_computer', { action: 'key', key: 'top', frame: 1 }, true)
    await call('bevy_computer', { action: 'click', x: -1, y, frame: view.frame }, true)
    await action({ action: 'key', key: 'G', axis: 'X', amount: 0.5 })
    assert.equal(view.objects[1].position[0], 0.5)
    await action({ action: 'key', key: 'R', axis: 'Z', amount: 15 })
    assert.ok(Math.abs(view.objects[1].rotation[2] - 15) < 0.01)
    await action({ action: 'key', key: 'S', axis: 'Z', amount: 1.25 })
    assert.equal(view.objects[1].size[2], 2.5)
    const original = view.view
    await action({ action: 'drag', x, y, toX: x + 80, toY: y + 40 })
    assert.notDeepEqual(view.view, original)
    const distance = view.distance
    await action({ action: 'scroll', steps: 2 })
    assert.ok(view.distance < distance)
    await action({ action: 'key', key: 'top' })
    await action({ action: 'screenshot' })
    const exported = await action({ action: 'export', format: 'glb' })
    const glb = await readFile(join(root, exported.path))
    const after = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)))
    assert.equal(after.nodes.find((n) => n.name === 'Crown').translation[0], 0.5)
    await call('bevy_computer', { action: 'screenshot' }, true)
    view = await call('bevy_blender', { ...draft, name: 'pine_icon' })
    assert.ok(view.frame > 1)
    await call('bevy_computer', { action: 'export', frame: 1, format: 'png' }, true)
    const icon = await action({ action: 'export', format: 'png' })
    assert.equal(icon.assetPath, 'generated/pine_icon.png')
    assert.equal(icon.width, 512)
  } else await call('bevy_blender', draft, true)
  assert.ok(!(await readdir(root)).includes('assets'))
  if (bevy) {
    await call('bevy_edit', {
      path: 'game/src/main.rs',
      before: 'fn main() {}',
      after: `use bevy::prelude::*;
fn main() {
    App::new().add_plugins(DefaultPlugins)
        .add_systems(Startup, setup)
        .add_systems(Update, verify)
        .run();
}
fn setup(mut commands: Commands, asset_server: Res<AssetServer>) {
    ${model.bevy}
    ${sprite.bevy}
    commands.spawn((Camera3d::default(), Transform::from_xyz(3., 3., 6.).looking_at(Vec3::Y, Vec3::Y)));
    commands.spawn(DirectionalLight::default());
}
fn verify(meshes: Query<&Mesh3d>, sprites: Query<&Sprite>, images: Res<Assets<Image>>, mut commands: Commands, time: Res<Time>) {
    if meshes.iter().count() >= 2 && sprites.iter().any(|s| images.contains(&s.image)) {
        println!("IMPORTED_TREE_AND_SPRITE");
        commands.write_message(AppExit::Success);
    }
    assert!(time.elapsed_secs() < 25.0, "asset load timed out");
}`,
    })
    await call('bevy_start', { target, mode: 'run', autoBrp: false, timeout: 900 })
    let report,
      after = 0,
      loaded = false
    do {
      report = await call('bevy_status', { after, waitMs: 10000 })
      loaded ||= report.lines.some(
        (l) => l.text.includes('IMPORTED_TREE_AND_SPRITE') && l.stream === 'stdout',
      )
      after = report.lines.at(-1)?.n ?? after
      console.log('Bevy', report.summary.state, report.lines.at(-1)?.text.slice(0, 120))
      if (report.summary.state === 'failed')
        console.error(
          report.lines
            .slice(-25)
            .map((l) => l.text)
            .join('\n'),
        )
    } while (report.summary.state === 'running' || report.more)
    assert.equal(report.summary.state, 'success')
    assert.ok(loaded)
  }
  console.log('PASS: Blender and scoped package import')
} finally {
  clearTimeout(timer)
  mcp.stdin.end()
  await closed
  await rm(temp, { recursive: true, force: true, maxRetries: 5 })
}
