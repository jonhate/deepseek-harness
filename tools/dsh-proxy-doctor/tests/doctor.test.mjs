import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import {
  existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { select, triage, readSnapshot } from '../scripts/policy.mjs'
import { capture, operate } from '../scripts/case.mjs'
import { desktopEnvironment } from '../scripts/desktop.mjs'
import { fixture, replay, withServer } from './loopback.mjs'

function location(t) {
  const base = mkdtempSync(join(tmpdir(), 'dsh-check-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  return join(base, 'copy')
}
const read = (dir, name = 'active.json') => readFileSync(join(dir, name))
const clean = { NO_PROXY: fixture.NO_PROXY }
const canonical = obj => JSON.stringify(obj, null, 2) + '\n'
const exe = fileURLToPath(new URL('../scripts/doctor.mjs', import.meta.url))
const secret = 'do-not-record-this-sentinel'
function cli(...args) {
  const env = { DSH_FAKE_SECRET: secret }
  for (const k of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'SystemDrive'])
    if (process.env[k]) env[k] = process.env[k]
  const r = spawnSync(process.execPath, [exe, ...args], { encoding: 'utf8', env, timeout: 10000 })
  assert.equal(r.stderr, '')
  assert.ok(!r.stdout.includes(secret))
  return { code: r.status, body: JSON.parse(r.stdout) }
}

for (const [name, delta, code] of [
  ['conflicting lowercase override', { https_proxy: fixture.HTTP_PROXY }, 'DUPLICATE_PROXY_VARIABLE'],
  ['mixed-case spelling', { Http_PrOxY: fixture.HTTP_PROXY }, 'AMBIGUOUS_CASE'],
  ['additional proxy', { ALL_PROXY: 'socks5://example.test' }, 'OTHER_PROXY_IN_USE'],
  ['different targets', { HTTP_PROXY: 'http://127.0.0.1:7898' }, 'PROXY_PAIR_MISMATCH'],
  ['destination bypass', { NO_PROXY: '*' }, 'CUSTOM_BYPASS'],
  ['additional network', { NO_PROXY: 'localhost,.internal' }, 'CUSTOM_BYPASS'],
]) {
  test('capture rejects ' + name + ' before writing', t => {
    const dir = location(t)
    assert.throws(() => capture(dir, { ...fixture, ...delta }, 'process'), { code })
    assert.ok(!existsSync(dir))
  })
}

test('restricted proxy grammar prevents credentials or arbitrary hosts in backups', () => {
  for (const bad of ['http://user:pass@127.0.0.1:7777', 'http://proxy.test:7897', 'http://127.0.0.1:80',
    'http://127.0.0.1:70000', 'http://127.0.0.1:7897/?x', 'http://[::1]:1080', 'socks5://127.0.0.1:7897'])
    assert.throws(() => select({ HTTP_PROXY: bad, HTTPS_PROXY: bad }), { code: 'OUT_OF_SCOPE_PROXY' })
})

test('no pair or a single key cannot trigger an edit', () => {
  assert.throws(() => select(clean), { code: 'NO_PROXY_PAIR' })
  assert.throws(() => select({ HTTPS_PROXY: fixture.HTTPS_PROXY }), { code: 'PROXY_PAIR_MISMATCH' })
})

test('launch environment changes only the two selected variables and leaves the source intact', () => {
  for (const before of [fixture, { http_proxy: fixture.HTTP_PROXY, https_proxy: fixture.HTTPS_PROXY, ...clean }]) {
    const original = { ...before, PATH: 'unchanged', LANG: 'C' }
    const copy = { ...original }
    assert.deepEqual(desktopEnvironment(original), { ...clean, PATH: 'unchanged', LANG: 'C' })
    assert.deepEqual(original, copy)
  }
})

test('no secret or raw path in case logs or CLI output', t => {
  const dir = location(t)
  capture(dir, { ...fixture, DEEPSEEK_API_KEY: secret, EXTRA: secret }, 'process')
  for (const f of readdirSync(dir)) assert.ok(!read(dir, f).includes(secret))
  const file = join(dir, 'sample.txt')
  writeFileSync(file, 'HTTP/1.1 401 Unauthorized\nname=' + secret)
  const result = cli('triage', file)
  assert.deepEqual(result.body.signals, ['HTTP_401'])
  assert.ok(!JSON.stringify(result).includes(dir))
  const invalid = cli('triage', join(dir, secret))
  assert.equal(invalid.code, 1)
})

test('status parser ignores plain byte counts, timestamps and file identifiers', t => {
  const file = location(t)
  writeFileSync(file, 'session-431-xx 401 bytes 09:15:23.401Z\nError: desktop welcome: Web authentication failed')
  assert.deepEqual(triage(file).signals, ['WELCOME_AUTH'])
  writeFileSync(file, '\uFEFFHTTP/2 431\n{"status":401}\nNO_ADAPTER\nsessionController is unavailable\n' +
    'Unknown agent preset\ncontext compaction failed\nDeepSeek Messages transport failed', 'utf16le')
  assert.deepEqual(triage(file).signals, ['HEADERS_431','HTTP_401','ADAPTER_MISSING','PRESET_MISSING',
    'SESSION_CONTROLLER','COMPACTION','TRANSPORT'])
})

test('only explicit key=value lines, never source a shell or a complete env', t => {
  const file = location(t)
  writeFileSync(file, 'NO_PROXY=localhost\r\nNO_PROXY=::1')
  assert.throws(() => readSnapshot(file), { code: 'INVALID_SNAPSHOT' })
  writeFileSync(file, 'PATH=unsafe')
  assert.throws(() => readSnapshot(file), { code: 'INVALID_SNAPSHOT' })
})

test('command line refuses implicit direct access and unknown flags', t => {
  const dir = location(t)
  capture(dir, fixture, 'snapshot')
  assert.equal(cli('repair', dir).body.reason, 'DIRECT_NOT_AUTHORIZED')
  assert.equal(cli('verify', dir, '--allow-direct', '--url').body.reason, 'USAGE')
  assert.equal(cli('repair', dir, '--allow-direct', '--debug').code, 1)
  assert.ok(!existsSync(join(dir, 'before.json')))
})

test('CLI imports a small snapshot without changing the file or accepting a second capture', t => {
  const dir = location(t), path = dir + '.env'
  const original = Object.entries(fixture).map(([k, v]) => k + '=' + v).join('\r\n')
  writeFileSync(path, original)
  assert.equal(cli('capture', dir, '--env', path).code, 0)
  assert.equal(cli('capture', dir, '--env', path).code, 1)
  assert.equal(cli('status', dir).body.status, 'ORIGINAL')
  assert.equal(readFileSync(path, 'utf8'), original)
})

test('active loopback listener is left alone, without sending an HTTP request', async t => {
  const dir = location(t)
  let bytes = 0
  const server = createServer(socket => {
    socket.on('data', data => { bytes += data.length })
    socket.on('error', () => socket.destroy())
    socket.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const proxy = 'http://127.0.0.1:' + server.address().port
  capture(dir, { HTTPS_PROXY: proxy, HTTP_PROXY: proxy }, 'process')
  const original = read(dir)
  const result = await operate(dir, 'repair')
  assert.equal(result.status, 'NO_CHANGE')
  assert.equal(result.portState, 'LISTENING')
  assert.equal(bytes, 0)
  assert.ok(!existsSync(join(dir, 'before.json')))
  assert.deepEqual(read(dir), original)
})

test('a changed current file cannot be clobbered by rollback', t => {
  const dir = location(t)
  capture(dir, fixture, 'process')
  writeFileSync(join(dir, 'active.json'), 'other editor')
  assert.equal(cli('rollback', dir).body.reason, 'PROFILE_CHANGED')
  assert.equal(read(dir).toString(), 'other editor')
})

test('tampered backup is never restored', t => {
  const dir = location(t)
  capture(dir, fixture, 'process')
  writeFileSync(join(dir, 'before.json'), '{}')
  writeFileSync(join(dir, 'active.json'), canonical(clean))
  assert.equal(cli('rollback', dir).body.reason, 'BACKUP_MISMATCH')
  assert.equal(read(dir).toString(), canonical(clean))
})

test('reject hard-linked audit logs before writing a byte to their target', t => {
  const dir = location(t)
  capture(dir, fixture, 'process')
  const log = join(dir, 'events.jsonl')
  const before = readFileSync(log)
  linkSync(log, join(dir, 'external'))
  assert.equal(cli('status', dir).body.reason, 'UNSAFE_LOG')
  assert.deepEqual(readFileSync(log), before)
})

test('concurrent requests cannot remove a live lock or alter the profile', t => {
  const dir = location(t)
  capture(dir, fixture, 'process')
  const file = join(dir, 'busy.lock')
  writeFileSync(file, String(process.pid))
  assert.equal(cli('rollback', dir).body.reason, 'BUSY')
  assert.equal(cli('diagnose', dir).body.reason, 'BUSY')
  assert.equal(readFileSync(file, 'utf8'), String(process.pid))
})

test('interrupted transaction cannot launch and can be rolled back twice', t => {
  const dir = location(t)
  capture(dir, fixture, 'process')
  const original = read(dir)
  writeFileSync(join(dir, 'before.json'), original)
  writeFileSync(join(dir, 'active.json'), canonical(clean))
  assert.equal(cli('verify', dir, '--allow-direct').body.reason, 'NO_VERIFIED_PROFILE')
  for (let i = 0; i < 2; i++) {
    assert.equal(cli('rollback', dir).body.status, 'RESTORED')
    assert.deepEqual(read(dir), original)
  }
})

test('a snapshot is not accepted as the current desktop configuration', async t => {
  const dir = location(t)
  capture(dir, fixture, 'snapshot')
  await assert.rejects(operate(dir, 'verify', { match: fixture }), { code: 'SOURCE_CHANGED' })
})

test('an unrelated directory is never adopted, even on rollback', t => {
  const dir = location(t)
  capture(dir, fixture, 'process')
  unlinkSync(join(dir, 'case.json'))
  const original = readdirSync(dir)
  assert.equal(cli('rollback', dir).code, 1)
  assert.deepEqual(readdirSync(dir), original)
})

test('TLS replay, second-process verification, recurrence, and rollback on HTTP 503', async () => {
  const report = await replay()
  assert.equal(report.negative.check.curlHttp, 503)
  assert.equal(report.negative.check.node, '503')
  assert.equal(report.negative.restored, true)
})

test('repair is idempotent, new verification checks the network and cannot reuse lab results', async () => {
  await withServer(async ({ base, target, peer }) => {
    const dir = join(base, 'work')
    capture(dir, fixture, 'process')
    const before = read(dir)
    assert.equal((await operate(dir, 'repair', { target })).status, 'REPAIRED')
    assert.equal((await operate(dir, 'repair', { target })).status, 'REVERIFIED')
    assert.deepEqual(read(dir, 'before.json'), before)
    await assert.rejects(operate(dir, 'verify'), { code: 'NO_VERIFIED_PROFILE' })
    peer.status = 302
    assert.equal((await operate(dir, 'verify', { target })).status, 'VERIFY_FAILED')
    assert.equal((await operate(dir, 'rollback')).status, 'RESTORED')
    assert.deepEqual(read(dir), before)
  })
})
