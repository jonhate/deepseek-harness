// Keyless acceptance. No DSH profile, session or parent setting is changed.
import { deepStrictEqual as same, ok } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

if (process.argv[2] !== '--allow-direct' || process.argv.length !== 3) {
  console.log('Run with --allow-direct only when keyless direct HTTPS to api.deepseek.com is permitted.')
  process.exit(1)
}
const base = mkdtempSync(join(tmpdir(), 'dsh-accept-'))
const dir = join(base, 'case')
const file = name => readFileSync(join(dir, name))
const digest = buf => createHash('sha256').update(buf).digest('hex')
const cmd = fileURLToPath(new URL('../scripts/doctor.mjs', import.meta.url))
const system = {}
for (const k of ['SystemRoot','WINDIR','TEMP','TMP','SystemDrive']) if (process.env[k]) system[k] = process.env[k]
const initial = { HTTP_PROXY: 'http://127.0.0.1:7897', HTTPS_PROXY: 'http://127.0.0.1:7897',
  NO_PROXY: 'localhost,127.0.0.1,::1' }
function call(action, ...extra) {
  const child = spawnSync(process.execPath, [cmd, action, dir, ...extra],
    { env: { ...system, ...initial }, timeout: 90000, encoding: 'utf8' })
  ok(child.stdout, 'No result from CLI')
  const res = JSON.parse(child.stdout)
  console.log(JSON.stringify({ action, exit: child.status, ...res }))
  return res
}
function checkIndependently() {
  const snapshot = JSON.parse(file('active.json'))
  same(snapshot, { NO_PROXY: initial.NO_PROXY })
  const curl = process.platform === 'win32' ? join(system.SystemRoot, 'System32', 'curl.exe') : '/usr/bin/curl'
  const r = spawnSync(curl, ['-q', '-sI', '--max-time', '12', '--output',
    process.platform === 'win32' ? 'NUL' : '/dev/null', '-w', '%{http_code}', 'https://api.deepseek.com/'],
  { timeout: 15000, env: { ...system, ...snapshot }, encoding: 'utf8' })
  console.log(JSON.stringify({ independent: 'curl', exit: r.status, status: r.stdout, authentication: 'not tested' }))
  same(r.status, 0)
  ok(['200', '204', '401'].includes(r.stdout))
}
try {
  console.log(JSON.stringify({ platform: process.platform, node: process.versions.node,
    time: new Date().toISOString(), scope: 'KEYLESS_OFFICIAL_ENDPOINT' }))
  same(call('capture').status, 'CAPTURED')
  const before = file('active.json')
  same(JSON.parse(before), initial)
  same(call('diagnose').status, 'STALE_LOOPBACK_PAIR')
  const repaired = call('repair', '--allow-direct')
  same(digest(file('before.json')), digest(before))
  if (repaired.status === 'AUTO_ROLLED_BACK') {
    same(digest(file('active.json')), digest(before))
    console.log('Auto-rollback verified. Direct endpoint acceptance did not pass.')
    process.exitCode = 3
  } else {
    same(repaired.status, 'REPAIRED')
    checkIndependently()
    same(call('verify', '--allow-direct', '--match-process').status, 'REVERIFIED')
    same(call('rollback').status, 'RESTORED')
    same(digest(file('active.json')), digest(before))
    same(call('diagnose').status, 'STALE_LOOPBACK_PAIR')
    console.log('PASS official HTTPS reachability and restoration. No authentication or application check.')
  }
} finally {
  rmSync(base, { recursive: true, force: true })
}
