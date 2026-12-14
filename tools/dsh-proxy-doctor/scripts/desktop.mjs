import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { operate } from './case.mjs'
import { requireState, select } from './policy.mjs'

export function desktopEnvironment(env) {
  select(env)
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^https?_proxy$/i.test(key)))
}

const exe = 'DeepSeek Harness.exe'
function running() {
  const system = process.env.SystemRoot
  const listing = execFileSync(join(system, 'System32', 'tasklist.exe'),
    ['/FO', 'CSV', '/NH'], { encoding: 'buffer', windowsHide: true, timeout: 10000,
      env: { SystemRoot: system, WINDIR: system }, maxBuffer: 4 * 1024 * 1024 }).toString('latin1')
  requireState(/^"[^"]+","\d+",/m.test(listing), 'CANNOT_CHECK_PROCESS')
  return listing.toLowerCase().includes('"' + exe.toLowerCase() + '",')
}

function installPath() {
  if (process.platform !== 'win32') return null
  const roots = []
  if (process.env.LOCALAPPDATA) roots.push(join(process.env.LOCALAPPDATA, 'Programs'))
  if (process.env.ProgramFiles) roots.push(process.env.ProgramFiles)
  for (const root of roots) {
    const folder = join(root, 'DeepSeek Harness')
    const file = join(folder, exe)
    if (existsSync(file) && !lstatSync(folder).isSymbolicLink() && lstatSync(file).isFile() &&
      existsSync(join(folder, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'))) return file
  }
  return null
}

export function installed() { return !!installPath() }

// No arbitrary shell or executable path. The menu asks for consent before calling this function.
export async function startDesktop(dir) {
  const program = installPath()
  requireState(program, 'NO_DESKTOP')
  requireState(!running(), 'ALREADY_RUNNING')
  const verified = await operate(dir, 'verify', { match: process.env })
  requireState(verified.status === 'REVERIFIED' && verified.scope === 'DEEPSEEK_HEAD', 'VERIFY_FAILED')
  requireState(!running(), 'ALREADY_RUNNING')
  const child = spawn(program, [], { env: desktopEnvironment(process.env),
    detached: true, stdio: 'ignore', windowsHide: false })
  await once(child, 'spawn')
  child.unref()
  return { status: 'SPAWNED', auth: 'NOT_TESTED', app: 'NOT_TESTED' }
}
