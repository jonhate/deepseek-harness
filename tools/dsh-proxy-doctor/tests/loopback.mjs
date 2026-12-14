import { createServer } from 'node:https'
import { randomBytes, createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { capture, operate } from '../scripts/case.mjs'
import { readSnapshot } from '../scripts/policy.mjs'

export const fixture = { HTTP_PROXY: 'http://127.0.0.1:7897', HTTPS_PROXY: 'http://127.0.0.1:7897',
  NO_PROXY: 'localhost,127.0.0.1,::1' }
const checksum = bytes => createHash('sha256').update(bytes).digest('hex')

// Real TCP, TLS and HTTP clients. The peer is an isolated fixture, never the provider.
export async function withServer(work) {
  const base = mkdtempSync(join(tmpdir(), 'dsh-loop-'))
  let server
  const cert = join(base, 'ca.crt'), key = join(base, 'server.key')
  const path = '/' + randomBytes(16).toString('hex')
  try {
    const safe = {}
    for (const k of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'SystemDrive', 'PATH']) {
      if (process.env[k]) safe[k] = process.env[k]
    }
    const openssl = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=loopback.test',
      '-addext', 'subjectAltName=IP:127.0.0.2'], { timeout: 20000, env: safe })
    assert.equal(openssl.status, 0, 'OpenSSL 3 is needed for this isolated test')
    const peer = { status: 401, seen: [] }
    server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
      const clean = req.url === path && req.method === 'HEAD' && !req.headers.authorization &&
        !req.headers.cookie && !req.headers['proxy-authorization']
      peer.seen.push({ clean, client: req.headers['user-agent']?.startsWith('curl/') ? 'curl' : 'other' })
      res.writeHead(clean ? peer.status : 403, { connection: 'close' })
      res.end()
    })
    server.listen(0, '127.0.0.2')
    await once(server, 'listening')
    const target = { scope: 'ISOLATED_TLS', url: 'https://127.0.0.2:' + server.address().port + path, ca: cert }
    await work({ base, target, peer })
  } finally {
    if (server?.listening) {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
    rmSync(base, { recursive: true, force: true })
  }
}

export async function replay(snapshot) {
  const env = snapshot ? readSnapshot(snapshot) : fixture
  const evidence = { started: new Date().toISOString(), platform: process.platform,
    node: process.versions.node, endpoint: 'LOCAL_TLS_FIXTURE_NOT_DEEPSEEK',
    input: snapshot ? 'SUPPLIED_PROXY_SNAPSHOT' : 'TEST_PAIR' }
  await withServer(async ({ base, target, peer }) => {
    const dir = join(base, 'copy')
    const bytes = name => readFileSync(join(dir, name))
    const run = action => operate(dir, action, { target })
    capture(dir, env, 'snapshot')
    const before = bytes('active.json')
    const original = checksum(before)
    assert.deepEqual(JSON.parse(before), env)
    evidence.diagnosis = await run('diagnose')
    assert.equal(evidence.diagnosis.status, 'STALE_LOOPBACK_PAIR')
    evidence.repair = await run('repair')
    assert.equal(evidence.repair.status, 'REPAIRED')
    assert.equal(checksum(bytes('before.json')), original)
    assert.deepEqual(JSON.parse(bytes('active.json')), { NO_PROXY: env.NO_PROXY })
    evidence.verify = await run('verify')
    assert.equal(evidence.verify.status, 'REVERIFIED')
    assert.equal(peer.seen.length, 4)
    assert.ok(peer.seen.every(x => x.clean))
    assert.equal(peer.seen.filter(x => x.client === 'curl').length, 2)
    evidence.independentServer = { requests: peer.seen.length, keylessHead: true,
      curlRequests: 2, otherRequests: 2, status: peer.status }
    await assert.rejects(operate(dir, 'verify'), { code: 'NO_VERIFIED_PROFILE' })
    evidence.manual = await run('rollback')
    assert.equal(checksum(bytes('active.json')), original)
    evidence.recurrence = await run('diagnose')
    assert.equal(evidence.recurrence.status, 'STALE_LOOPBACK_PAIR')
    peer.status = 503
    evidence.negative = await run('repair')
    assert.equal(evidence.negative.status, 'AUTO_ROLLED_BACK')
    assert.equal(checksum(bytes('active.json')), original)
    assert.equal(checksum(bytes('before.json')), original)
    evidence.finalHash = original
    evidence.events = bytes('events.jsonl').toString().trim().split('\n').map(line => JSON.parse(line))
  })
  return evidence
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = await replay(process.argv[2])
  console.log(JSON.stringify(report, null, 2))
}
