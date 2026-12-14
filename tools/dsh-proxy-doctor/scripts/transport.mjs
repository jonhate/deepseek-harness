import { createConnection } from 'node:net'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { requireState } from './policy.mjs'

const win = process.platform === 'win32'
const curlPath = win ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe') : '/usr/bin/curl'
const nullPath = win ? 'NUL' : '/dev/null'
const nodeProbe = fileURLToPath(new URL('./fetch-check.mjs', import.meta.url))
export const official = Object.freeze({ scope: 'DEEPSEEK_HEAD', url: 'https://api.deepseek.com/' })

export function runtime() {
  return { curlInstalled: existsSync(curlPath), nodeSupported: Number(process.versions.node.split('.')[0]) >= 24 }
}

// A refused connection is useful evidence. A timeout, policy error or live listener is inconclusive.
export function listener(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port })
    let state = 'UNKNOWN'
    socket.setTimeout(4200, () => socket.destroy())
    socket.once('connect', () => { state = 'LISTENING'; socket.destroy() })
    socket.once('error', err => { if (err.code === 'ECONNREFUSED') state = 'REFUSED' })
    socket.once('close', () => resolve(state))
  })
}

export async function checkPort(port) {
  const first = await listener(port)
  if (first !== 'REFUSED') return first
  return listener(port)
}

// Do not pass the user's credentials, startup options, curlrc or shell to a probe.
function run(binary, args, env) {
  const safe = {}
  for (const name of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'SystemDrive']) {
    if (win && process.env[name]) safe[name] = process.env[name]
  }
  return new Promise(resolve => {
    execFile(binary, args, { env: { ...safe, ...env }, windowsHide: true,
      maxBuffer: 4096, timeout: 15500, killSignal: 'SIGKILL', encoding: 'utf8' },
    (err, stdout) => {
      const status = !err ? 0 : typeof err.code === 'number' ? err.code : -1
      resolve({ status, output: stdout.trim() })
    })
  })
}

export async function probe(env, target = official) {
  // Only the test harness owns the loopback TLS endpoint. There is no URL or CA flag on the CLI.
  const lab = target.scope === 'ISOLATED_TLS'
  requireState(target === official || (lab && /^https:\/\/127\.0\.0\.2:\d+\/[a-f0-9]+$/.test(target.url)
    && target.ca), 'UNKNOWN_ENDPOINT')
  const tools = runtime()
  requireState(tools.nodeSupported && tools.curlInstalled, 'RUNTIME_REQUIRED')
  const [curl, node] = await Promise.all([
    run(curlPath, ['-q', '--silent', '--head', '--proto', '=https', '--connect-timeout', '7',
      '--max-time', '12', '--output', nullPath, '--write-out', '%{http_code} %{ssl_verify_result}',
      ...(lab ? ['--cacert', target.ca] : []), target.url], env),
    run(process.execPath, [nodeProbe, target.url], { ...env, NODE_USE_ENV_PROXY: '1',
      ...(lab ? { NODE_EXTRA_CA_CERTS: target.ca } : {}) }),
  ])
  const result = /^(\d{3}) (\d+)$/.exec(curl.output)
  const curlHttp = result && curl.status === 0 && result[2] === '0' ? Number(result[1]) : 0
  const nodeResult = node.status === 0 && /^(?:[1-5]\d\d|REFUSED|TIMEOUT|TLS|OTHER)$/.test(node.output)
    ? node.output : 'PROBE_ERROR'
  const nodeHttp = Number(nodeResult) || 0
  const match = curlHttp === nodeHttp && [200, 204, 401].includes(curlHttp)
  return { scope: target.scope, curlExit: curl.status, curlHttp, node: nodeResult,
    bothRefused: curl.status === 7 && nodeResult === 'REFUSED',
    reachable: match, auth: 'NOT_TESTED' }
}
