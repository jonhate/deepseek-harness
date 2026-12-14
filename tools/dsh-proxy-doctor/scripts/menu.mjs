import { createInterface } from 'node:readline/promises'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { capture, identify, operate } from './case.mjs'
import { installed, startDesktop } from './desktop.mjs'
import { reason, requireState, select } from './policy.mjs'
import { runtime } from './transport.mjs'

const tips = {
  STALE_LOOPBACK_PAIR: '两个进程都在本机代理端口连接失败。确认允许直连后可选 2。',
  NO_CHANGE: '未确认代理失效。保留原配置，查网络、代理软件和客户端日志。',
  NO_PROXY_PAIR: '本进程没有这对代理变量。不要重置账户或会话。',
  OTHER_PROXY_IN_USE: '发现 ALL_PROXY。请先人工核对代理优先级。',
  CUSTOM_BYPASS: 'NO_PROXY 含自定义规则。保留配置，转人工。',
  OUT_OF_SCOPE_PROXY: '只处理指向 127.0.0.1 高位端口的无凭证 HTTP 代理。',
  PROXY_PAIR_MISMATCH: 'HTTP 与 HTTPS 代理不相同或只存在一项。保留配置。',
  SOURCE_CHANGED: '当前进程与原始快照不一致。请重新检测。',
  PORT_STATE_CHANGED: '代理端口状态已变化，已阻止绕开当前代理。',
  RUNTIME_REQUIRED: '需要 Node.js 24 及以上和系统 curl.exe。',
  REPAIRED: '副本已修复，官方地址传输复验通过。选 3 可单独启动桌面端。',
  REVERIFIED: '官方地址传输复验通过。登录与模型可用性仍需单独确认。',
  AUTO_ROLLED_BACK: '复验未通过或环境变化。副本已自动回滚，原文件哈希一致。',
  RESTORED: '副本已恢复。正在运行的程序不受影响。',
  VERIFY_FAILED: '本次复验失败。不要使用该副本启动程序，请检查网络。',
  RECOVERY_REQUIRED: '恢复未确认。请保留整个工单目录，停止操作并人工核对备份。',
  NO_VERIFIED_PROFILE: '工单没有已验证的官方地址复验记录。',
  NO_DESKTOP: '未在默认位置识别到 DSH 桌面端。已停止启动。',
  ALREADY_RUNNING: '请先保存工作并从托盘完全退出 DSH。本工具不会强制关闭进程。',
  SPAWNED: '已请求以本次配置启动 DSH。请在应用中单独确认登录和新会话。',
  BUSY: '工单正被占用。确认原进程已结束后可选 5 恢复。',
  PROFILE_CHANGED: '检测到外部改动，保留现场，避免覆盖。',
  BACKUP_MISMATCH: '备份缺失或校验不一致，请人工核对，禁止继续启动。',
}
const root = join(process.env.LOCALAPPDATA || '.', 'DshProxyDoctor', 'cases')
function display(r) {
  const code = r.status ?? r.reason
  console.log('\n' + code + '  ' + (tips[code] ?? '本次操作未完成，保留工单并查看使用说明。'))
  if (r.portState) console.log('本机代理端口  ' + r.portState)
  const check = r.check ?? r.before
  if (check) {
    console.log('curl 退出码 %s    HTTP %s    Node %s', check.curlExit, check.curlHttp || '—', check.node)
    if (check.curlHttp === 401) console.log('探测未携带密钥。401 说明已收到响应，无法判断密钥是否有效。')
  }
  if (r.auditWriteFailed) console.log('警告  工单日志写入失败，请核对磁盘空间和权限。')
}

async function choose(ui) {
  const names = existsSync(root) ? readdirSync(root, { withFileTypes: true })
    .filter(e => e.isDirectory() && /^case-\d{13}-[a-f0-9]{8}$/.test(e.name))
    .map(e => e.name).sort().reverse().slice(0, 10) : []
  if (!names.length) { console.log('本机未找到工单。'); return }
  names.forEach((name, i) => console.log(i + 1, new Date(+name.split('-')[1]).toLocaleString(), name))
  const n = Number(await ui.question('选择最近的工单编号，回车取消  '))
  if (Number.isInteger(n) && n > 0 && n <= names.length) return join(root, names[n - 1])
}

async function menu() {
  const state = { ...runtime(), desktopDetected: installed(), platform: process.platform }
  if (process.argv[2] === '--check') {
    console.log(JSON.stringify(state))
    process.exitCode = state.nodeSupported && state.curlInstalled ? 0 : 1
    return
  }
  requireState(process.platform === 'win32' && process.env.LOCALAPPDATA, 'WINDOWS_REQUIRED')
  const ui = createInterface({ input: process.stdin, output: process.stdout })
  try {
    console.log('\nDSH 代理诊断与修复    1.0\n')
    console.log('Node %s    curl %s    DSH 默认安装 %s', process.versions.node,
      state.curlInstalled ? '已找到' : '未找到', state.desktopDetected ? '已识别' : '未识别')
    console.log('只改工单副本和授权启动的子进程。不会修改注册表、系统代理或历史会话。')
    console.log('工单位置  %LOCALAPPDATA%\\DshProxyDoctor\\cases')
    for (;;) {
      console.log('\n1  检测当前环境          2  新建工单并修复副本')
      console.log('3  用已验证副本启动 DSH  4  重新验证官方地址')
      console.log('5  回滚工单副本          0  退出')
      const answer = (await ui.question('\n请选择  ')).trim()
      try {
        if (answer === '0') break
        if (answer === '1') {
          display(await identify(select(process.env)))
        } else if (answer === '2') {
          console.log('将备份本机代理变量，仅在副本里移除失效代理，并向 api.deepseek.com 发送无密钥 HEAD 请求。')
          if (await ui.question('确认有权直连请输入 DIRECT，其他输入取消  ') !== 'DIRECT') continue
          select(process.env)
          mkdirSync(root, { recursive: true, mode: 0o700 })
          const name = 'case-' + Date.now() + '-' + randomUUID().slice(0, 8)
          const dir = join(root, name)
          capture(dir, process.env, 'process')
          console.log('工单  ' + name)
          display(await operate(dir, 'repair'))
        } else if (['3', '4', '5'].includes(answer)) {
          const dir = await choose(ui)
          if (!dir) continue
          if (answer === '3') {
            console.log('请先完全退出 DSH。此次将重新直连复验，仅在新启动的 DSH 进程中去掉两项代理。')
            if (await ui.question('获设备使用者授权后输入 START，其他输入取消  ') === 'START')
              display(await startDesktop(dir))
          } else if (answer === '4') {
            if (await ui.question('允许本次直连官方地址请输入 DIRECT  ') === 'DIRECT')
              display(await operate(dir, 'verify'))
          } else if (await ui.question('确认回滚该副本请输入 RESTORE  ') === 'RESTORE') {
            display(await operate(dir, 'rollback'))
          }
        }
      } catch (error) { display({ reason: reason(error) }) }
    }
  } finally { ui.close() }
}

menu().catch(e => { display({ reason: reason(e) }); process.exitCode = 1 })
