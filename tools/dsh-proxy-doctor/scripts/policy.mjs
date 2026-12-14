import { lstatSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

export class Fault extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

export function requireState(ok, code) {
  if (!ok) throw new Fault(code)
}

export function reason(error) {
  if (error instanceof Fault) return error.code
  if (['EACCES', 'EPERM', 'EEXIST', 'ENOENT', 'ENOSPC', 'EROFS', 'EBUSY'].includes(error.code))
    return error.code
  return 'UNEXPECTED_FAILURE'
}

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function regular(file, max = 8192) {
  const s = lstatSync(file)
  requireState(s.isFile() && !s.isSymbolicLink() && s.nlink === 1 && s.size <= max, 'UNSAFE_FILE')
  return readFileSync(file)
}

const key = /^(http_proxy|https_proxy|all_proxy|no_proxy)$/i
const local = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/
const allowedBypass = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

// Store only a pair of identical local proxies and local bypass entries.
// Reject shadow values and credentials instead of redacting an unrestorable backup.
export function select(env) {
  const chosen = {}, seen = new Set()
  for (const name of Object.keys(env).filter(k => key.test(k)).sort()) {
    const upper = name.toUpperCase()
    requireState(name === upper || name === name.toLowerCase(), 'AMBIGUOUS_CASE')
    requireState(!seen.has(upper), 'DUPLICATE_PROXY_VARIABLE')
    seen.add(upper)
    chosen[name] = env[name]
  }
  if (seen.has('ALL_PROXY')) throw new Fault('OTHER_PROXY_IN_USE')
  const value = name => chosen[name] ?? chosen[name.toLowerCase()]
  const http = value('HTTP_PROXY'), https = value('HTTPS_PROXY')
  if (http === undefined && https === undefined) throw new Fault('NO_PROXY_PAIR')
  requireState(typeof http === 'string' && http === https, 'PROXY_PAIR_MISMATCH')
  const match = local.exec(http)
  requireState(match && +match[1] >= 1024 && +match[1] <= 65535, 'OUT_OF_SCOPE_PROXY')
  const bypass = value('NO_PROXY')
  if (bypass !== undefined) {
    requireState(typeof bypass === 'string' && bypass.length < 160 &&
      (!bypass || bypass.split(',').every(s => allowedBypass.has(s.trim()))), 'CUSTOM_BYPASS')
  }
  const after = Object.fromEntries(Object.entries(chosen).filter(([k]) => k.toUpperCase() === 'NO_PROXY'))
  return { before: chosen, after, port: +match[1] }
}

export function environment(env) {
  const names = [...new Set(Object.keys(env).filter(k => key.test(k)).map(k => k.toUpperCase()))].sort()
  return { os: process.platform, arch: process.arch, node: process.versions.node, names }
}

// Deliberately not a general dotenv, shell or PowerShell parser.
export function readSnapshot(path) {
  const entries = {}
  for (const line of regular(path).toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue
    const i = line.indexOf('='), k = line.slice(0, i)
    requireState(i > 0 && key.test(k) && !Object.hasOwn(entries, k), 'INVALID_SNAPSHOT')
    entries[k] = line.slice(i + 1)
  }
  return entries
}

// Match status in its HTTP context. A timestamp, path, port or byte count is not a response.
const http = n => new RegExp(
  '(?:\\bHTTP(?:\\/\\d(?:\\.\\d)?)?(?:\\s+(?:error|status))?|\\bstatus(?:Code)?|\\bresponse(?:\\s+code)?)["\\s:=_-]+'
  + n + '\\b', 'i')
const rules = [
  ['HEADERS_431', http(431)],
  ['HEADERS_431', /request header fields too large/i],
  ['HTTP_401', http(401)],
  ['HTTP_401', /\b401 (?:unauthori[sz]ed|authorization required)\b/i],
  ['ADAPTER_MISSING', /\bNO_ADAPTER\b|no adapter registered for provider/i],
  ['PRESET_MISSING', /unknown agent preset/i],
  ['SESSION_CONTROLLER', /sessionController is unavailable/i],
  ['WORKSPACE_CONTROLLER', /workspaceController is unavailable/i],
  ['SESSION_SEQUENCE', /(?:invalid|unexpected|missing|duplicate|non-contiguous) (?:event )?seq(?:uence)?\b/i],
  ['COMPACTION', /(?:context )?compaction (?:failed|failure)/i],
  ['WELCOME_AUTH', /desktop welcome: Web authentication failed/i],
  ['WELCOME_RPC', /desktop welcome: Web RPC failed/i],
  ['TRANSPORT', /DeepSeek Messages transport failed/i],
  ['LOOPBACK_CONNECT', /(?:Failed to connect to |ECONNREFUSED )127\.0\.0\.1(?: port |:)\d+/i],
  ['RENDERER_CRASH', /desktop renderer exited: crashed/i],
  ['HOST_EXIT', /dsh desktop host exited with/i],
]

export function triage(path) {
  const data = regular(path, 8 * 1024 * 1024)
  const log = data.toString(data[0] === 255 && data[1] === 254 ? 'utf16le' : 'utf8')
  const signals = [...new Set(rules.filter(([, rule]) => rule.test(log)).map(([s]) => s))]
  return { signals, action: 'READ_ONLY', inference: 'SIGNALS_ONLY' }
}
