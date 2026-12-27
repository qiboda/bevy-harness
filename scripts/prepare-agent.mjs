import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const expected = read('agent/package.json').dependencies
function installed() {
  return (
    existsSync('agent/node_modules/node-win-x64/bin/node.exe') &&
    Object.entries(expected).every(([name, version]) => {
      const file = join('agent/node_modules', name, 'package.json')
      return existsSync(file) && read(file).version === version.split('@').at(-1)
    })
  )
}
if (!installed()) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'agent:install'], {
    stdio: 'inherit',
  })
  if (result.status !== 0 || !installed()) throw Error('安装 Agent 运行时失败')
}
