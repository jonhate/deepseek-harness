// Exercise the packaged Windows menu without starting Desktop or touching normal user settings.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

assert.equal(process.platform, 'win32')
assert.equal(process.argv[2], '--allow-direct')
const dir = mkdtempSync(join(tmpdir(), 'dsh-menu-test-'))
const sys = process.env.SystemRoot
const env = { SystemRoot: sys, WINDIR: sys, LOCALAPPDATA: dir, TEMP: dir, TMP: dir, USERPROFILE: dir,
  PATH: join(sys, 'System32'), HTTP_PROXY: 'http://127.0.0.1:7897', HTTPS_PROXY: 'http://127.0.0.1:7897',
  NO_PROXY: 'localhost,127.0.0.1,::1', SystemDrive: process.env.SystemDrive }
const child = spawn(join(sys, 'System32', 'cmd.exe'), ['/d', '/c', 'Start.cmd'], {
  cwd: fileURLToPath(new URL('../', import.meta.url)), env, windowsHide: true,
})
const steps = [
  ['请选择  ', '1'], ['请选择  ', '2'], ['其他输入取消  ', 'DIRECT'],
  ['请选择  ', '4'], ['回车取消  ', '1'], ['请输入 DIRECT  ', 'DIRECT'],
  ['请选择  ', '5'], ['回车取消  ', '1'], ['请输入 RESTORE  ', 'RESTORE'], ['请选择  ', '0'],
]
const timer = setTimeout(() => { child.stdin.end(); child.kill() }, 90000)
let buffer = '', seen = '', index = 0
child.stdout.setEncoding('utf8')
child.stdout.on('data', text => {
  buffer += text
  seen += text
  if (index >= steps.length || !buffer.includes(steps[index][0])) return
  buffer = ''
  child.stdin.write(steps[index++][1] + '\r\n')
})
child.stderr.resume()
try {
  const [code] = await once(child, 'close')
  assert.equal(code, 0)
  assert.equal(index, steps.length)
  for (const token of ['STALE_LOOPBACK_PAIR', 'REPAIRED', 'REVERIFIED', 'RESTORED']) {
    assert.ok(seen.includes(token), token)
    console.log('Menu passed ' + token)
  }
  const folder = join(dir, 'DshProxyDoctor', 'cases')
  const cases = readdirSync(folder)
  assert.equal(cases.length, 1)
  const get = name => readFileSync(join(folder, cases[0], name))
  assert.deepEqual(get('active.json'), get('before.json'))
  assert.equal(get('events.jsonl').toString().includes('127.0.0.1'), false)
  console.log('Menu restored original bytes. Desktop was not started.')
} finally {
  clearTimeout(timer)
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
}
