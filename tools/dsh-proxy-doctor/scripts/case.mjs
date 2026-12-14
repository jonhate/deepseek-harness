import {
  closeSync, constants, existsSync, fsyncSync, lstatSync, mkdirSync, openSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { digest, Fault, reason, regular, requireState, select } from './policy.mjs'
import { checkPort, official, probe } from './transport.mjs'

const encode = obj => JSON.stringify(obj, null, 2) + '\n'
function json(bytes) {
  try { return JSON.parse(bytes) } catch { throw new Fault('INVALID_CASE_JSON') }
}

function durable(path, text, append = false) {
  const fd = openSync(path, (append ? constants.O_APPEND : constants.O_EXCL) |
    constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600)
  try { writeFileSync(fd, text); fsyncSync(fd) } finally { closeSync(fd) }
}

function exchange(file, bytes, expected) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  durable(tmp, bytes)
  try {
    if (expected) requireState(digest(regular(file)) === expected, 'PROFILE_CHANGED')
    else requireState(!existsSync(file), 'PROFILE_CHANGED')
    renameSync(tmp, file)
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
  }
}

function at(dir) {
  const base = resolve(dir)
  requireState(lstatSync(base).isDirectory() && !lstatSync(base).isSymbolicLink(), 'UNSAFE_DIRECTORY')
  const root = realpathSync(base)
  if (process.platform !== 'win32') {
    const stat = lstatSync(root)
    requireState(stat.uid === process.getuid() && (stat.mode & 0o077) === 0, 'PRIVATE_DIRECTORY_REQUIRED')
  }
  const file = name => join(root, name)
  const log = file('events.jsonl')
  function record(event, detail = {}) {
    if (existsSync(log)) {
      const s = lstatSync(log)
      requireState(s.isFile() && s.nlink === 1 && !s.isSymbolicLink() && s.size < 4194304, 'UNSAFE_LOG')
    }
    durable(log, JSON.stringify({ time: new Date().toISOString(), event, ...detail }) + '\n', true)
  }
  return { file, record }
}

// Never point active.json at the original device, registry, shell profile or an existing .env.
export function capture(dir, env, source) {
  const { before, after } = select(env)
  mkdirSync(dir, { mode: 0o700 })
  const { file, record } = at(dir)
  const meta = { format: 'dsh-proxy-doctor/1', id: randomUUID(), original: digest(encode(before)),
    candidate: digest(encode(after)), source }
  durable(file('case.json'), encode(meta))
  durable(file('active.json'), encode(before))
  record('CAPTURED', { source, before: meta.original })
  return { status: 'CAPTURED', id: meta.id, proxyKeys: Object.keys(before), sha256: meta.original }
}

function readCase(io) {
  const { file } = io
  const meta = json(regular(file('case.json')))
  requireState(meta?.format === 'dsh-proxy-doctor/1' && /^[a-f0-9-]{36}$/.test(meta.id)
    && ['process', 'snapshot'].includes(meta.source), 'NOT_A_CASE')
  const current = regular(file('active.json'))
  const hash = digest(current), candidate = hash === meta.candidate
  requireState(candidate || hash === meta.original, 'PROFILE_CHANGED')
  const saved = file('before.json')
  const original = existsSync(saved) ? regular(saved) : current
  requireState(digest(original) === meta.original, 'BACKUP_MISMATCH')
  const pair = select(json(original))
  requireState(digest(encode(pair.before)) === meta.original && digest(encode(pair.after)) === meta.candidate,
    'CASE_MISMATCH')
  return { ...io, meta, hash, current, original, saved, candidate, ...pair }
}

function locked(dir, action, task) {
  const io = at(dir)
  readCase(io) // Reject unrelated directories before creating any file.
  const lock = io.file('busy.lock')
  // Only rollback may reclaim a lock from a demonstrably dead local process.
  if (action === 'rollback' && existsSync(lock)) {
    const pid = Number(regular(lock, 32).toString())
    requireState(Number.isSafeInteger(pid) && pid > 0, 'BUSY')
    try { process.kill(pid, 0) } catch (e) {
      if (e.code === 'ESRCH' && String(pid) === regular(lock, 32).toString()) unlinkSync(lock)
    }
  }
  try { durable(lock, String(process.pid)) } catch (e) {
    if (e.code === 'EEXIST') throw new Fault('BUSY')
    throw e
  }
  return (async () => {
    try {
      const state = readCase(io)
      if (action !== 'rollback') io.record('BEGIN', { action })
      return await task(state)
    } catch (e) {
      try { io.record('STOP', { reason: reason(e) }) } catch { /* Preserve original failure. */ }
      throw e
    } finally { unlinkSync(lock) }
  })()
}

function receiptValid(s, scope) {
  const path = s.file('verified.json')
  if (!existsSync(path)) return false
  const receipt = json(regular(path))
  return receipt?.id === s.meta.id && receipt.hash === s.hash && receipt.scope === scope
}

function clearReceipt(s) {
  const path = s.file('verified.json')
  if (existsSync(path)) { regular(path); unlinkSync(path) }
}

function rollback(s, failure) {
  const actual = digest(regular(s.file('active.json')))
  requireState([s.meta.candidate, s.meta.original].includes(actual), 'PROFILE_CHANGED')
  if (actual !== s.meta.original) {
    const backup = regular(s.saved)
    requireState(digest(backup) === s.meta.original, 'BACKUP_MISMATCH')
    exchange(s.file('active.json'), backup, s.meta.candidate)
  }
  const hash = digest(regular(s.file('active.json')))
  requireState(hash === s.meta.original, 'RESTORE_FAILED')
  clearReceipt(s)
  const result = { status: failure ? 'AUTO_ROLLED_BACK' : 'RESTORED', sha256: hash,
    restored: true, ...(failure ? { failure } : {}) }
  try { s.record(result.status, result) } catch { result.auditWriteFailed = true }
  return result
}

export async function identify(pair) {
  const state = await checkPort(pair.port)
  if (state !== 'REFUSED') return { status: 'NO_CHANGE', portState: state }
  const before = await probe(pair.before)
  return { status: before.bothRefused ? 'STALE_LOOPBACK_PAIR' : 'NO_CHANGE', portState: state, before }
}

// Reopen profile after the write. Neither process receives any key or session data.
async function measure(s, target) {
  const reread = readCase(s)
  requireState(reread.candidate, 'PROFILE_CHANGED')
  const result = await probe(json(reread.current), target)
  s.record('MEASURED', result)
  requireState(readCase(s).candidate, 'PROFILE_CHANGED')
  return result
}

function report(status, s, check) {
  return { status, sha256: s.meta.candidate, backupSha256: s.meta.original, check,
    scope: check.scope, app: 'NOT_TESTED' }
}

// The only lab target comes from tests. No case input controls the URL, probe executable or CA.
export function operate(dir, action, { target = official, match } = {}) {
  return locked(dir, action, async s => {
    if (action === 'rollback') return rollback(s)
    if (action === 'status') return { status: s.candidate
      ? receiptValid(s, official.scope) ? 'LIVE_RECEIPT' : 'NO_LIVE_RECEIPT'
      : 'ORIGINAL', sha256: s.hash, hasBackup: existsSync(s.saved) }
    if (action === 'diagnose') {
      requireState(!s.candidate, 'ALREADY_CHANGED')
      const diagnosis = await identify(s)
      s.record('DIAGNOSIS', diagnosis)
      return diagnosis
    }
    requireState(['verify', 'repair'].includes(action), 'INVALID_OPERATION')
    if (match) {
      requireState(s.meta.source === 'process' && digest(encode(select(match).before)) === s.meta.original,
        'SOURCE_CHANGED')
      requireState(await checkPort(s.port) === 'REFUSED', 'PORT_STATE_CHANGED')
    }
    if (action === 'verify' || s.candidate) {
      requireState(s.candidate && receiptValid(s, target.scope), 'NO_VERIFIED_PROFILE')
      const check = await measure(s, target)
      if (match) requireState(await checkPort(s.port) === 'REFUSED', 'PORT_STATE_CHANGED')
      return report(check.reachable ? 'REVERIFIED' : 'VERIFY_FAILED', s, check)
    }
    const diagnosis = await identify(s)
    s.record('DIAGNOSIS', diagnosis)
    if (diagnosis.status !== 'STALE_LOOPBACK_PAIR') return diagnosis
    if (!existsSync(s.saved)) durable(s.saved, s.original)
    requireState(digest(regular(s.saved)) === s.meta.original, 'BACKUP_MISMATCH')
    s.record('BACKED_UP', { sha256: s.meta.original })
    clearReceipt(s)
    requireState(await checkPort(s.port) === 'REFUSED', 'PORT_STATE_CHANGED')
    exchange(s.file('active.json'), encode(s.after), s.meta.original)
    let check
    try {
      s.record('STAGED', { sha256: s.meta.candidate })
      check = await measure(s, target)
      requireState(check.reachable, 'VERIFY_FAILED')
      requireState(await checkPort(s.port) === 'REFUSED', 'PORT_STATE_CHANGED')
      const receipt = { id: s.meta.id, hash: s.meta.candidate, scope: target.scope, time: new Date().toISOString() }
      exchange(s.file('verified.json'), encode(receipt))
      requireState(receiptValid(readCase(s), target.scope), 'RECEIPT_FAILED')
      const result = report('REPAIRED', s, check)
      s.record('COMMITTED', result)
      return result
    } catch (e) {
      try { return { ...rollback(s, reason(e)), check } } catch (restore) {
        const fault = { status: 'RECOVERY_REQUIRED', failure: reason(e), error: reason(restore), restored: false }
        try { s.record('RECOVERY_REQUIRED', fault) } catch { fault.auditWriteFailed = true }
        return fault
      }
    }
  })
}
