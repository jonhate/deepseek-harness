import { capture, identify, operate } from './case.mjs'
import { environment, Fault, readSnapshot, reason, requireState, select, triage } from './policy.mjs'
import { runtime } from './transport.mjs'

const [command, dir, ...rest] = process.argv.slice(2)
const help = [
  'node scripts/doctor.mjs inspect',
  'node scripts/doctor.mjs triage LOG',
  'node scripts/doctor.mjs capture NEW_DIR [--env SNAPSHOT]',
  'node scripts/doctor.mjs diagnose|status|rollback DIR',
  'node scripts/doctor.mjs repair|verify DIR --allow-direct',
  'node scripts/doctor.mjs verify DIR --allow-direct --match-process',
]
async function main() {
  if (!command || command === '--help') return { status: 'HELP', help }
  if (command === 'inspect') {
    requireState(!dir, 'USAGE')
    const data = { ...environment(process.env), ...runtime() }
    try { return { ...data, ...await identify(select(process.env)) } }
    catch (e) { return { ...data, status: 'NO_CHANGE', reason: reason(e) } }
  }
  requireState(dir && !dir.startsWith('-'), 'USAGE')
  if (command === 'capture') {
    if (!rest.length) return capture(dir, process.env, 'process')
    requireState(rest.length === 2 && rest[0] === '--env', 'USAGE')
    return capture(dir, readSnapshot(rest[1]), 'snapshot')
  }
  if (command === 'repair' || command === 'verify') {
    requireState(rest[0] === '--allow-direct', 'DIRECT_NOT_AUTHORIZED')
    const match = command === 'verify' && rest[1] === '--match-process'
    requireState(rest.length === (match ? 2 : 1), 'USAGE')
    return operate(dir, command, { match: match ? process.env : undefined })
  }
  requireState(rest.length === 0, 'USAGE')
  if (command === 'triage') return { status: 'TRIAGE', ...triage(dir) }
  if (['diagnose', 'status', 'rollback'].includes(command)) return operate(dir, command)
  throw new Fault('USAGE')
}

try {
  const result = await main()
  console.log(JSON.stringify(result))
  process.exitCode = result.auditWriteFailed ? 6 : ({
    NO_CHANGE: 2, AUTO_ROLLED_BACK: 3, VERIFY_FAILED: 4, RECOVERY_REQUIRED: 5,
  }[result.status] ?? 0)
} catch (e) {
  const code = reason(e)
  console.log(JSON.stringify({ status: 'STOP', reason: code, ...(code === 'USAGE' ? { help } : {}) }))
  process.exitCode = 1
}
