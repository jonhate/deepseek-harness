# DSH 代理诊断与修复 1.0

用于 Windows 上的 DeepSeek Harness。仅处理一种故障，即 HTTP_PROXY 和 HTTPS_PROXY 残留为同一个已拒绝连接的本机 HTTP 代理。工具生成一个可回滚的启动配置副本，不需要管理员权限。不会清空系统代理、删除 Cookie、改密钥、改模型或重写会话。

## 使用前

确认 DSH 使用官方地址，所在网络允许直连 api.deepseek.com。若必须通过代理、使用企业网关或自定义服务，请只做检测。探测不读取账户凭证，不会发送对话。双击前请核对来源和包内校验清单，完整解压到自己的目录。便携包提供 Node.js 24 x64。源码版可使用 DSH 随附的 Node.js 24 或系统 Node.js 24，另需系统 curl.exe。

## Windows 操作

1. 双击 **Start.cmd**，选 **1**。只有看到 `STALE_LOOPBACK_PAIR` 才进入下一步。若刚关闭代理软件且平时依赖它，优先恢复软件并再检查。
2. 选 **2** 新建工单。设备使用者同意本次无密钥直连后，输入 `DIRECT`。工具备份代理变量副本，移除两个失效值，保留 NO_PROXY，再分别运行 curl 与 Node fetch。记下工单编号。出现 `AUTO_ROLLED_BACK` 时不要启动。
3. 出现 `REPAIRED` 后，选 **4**，选择同一工单，输入 `DIRECT`，确认 `REVERIFIED`。无密钥 HEAD 收到 HTTP 401 代表传输可达，实际带密钥的业务请求返回 401 需排查鉴权。
4. 设备使用者若授权启动，请先保存工作并从托盘完全退出 DSH。选 **3**，选择同一工单，输入 `START`。工具检查当前进程变量、代理端口、官方响应和程序运行状态，仅向这次新启动的 DSH 及其子进程移除两项代理。只支持默认位置安装且包含 CLI 的 Windows 版。启动会使用自己的现有账户和工作区，选择此项前确认。工具不会杀进程或自动发消息。
5. `SPAWNED` 只说明系统接受了启动请求。由设备使用者确认原会话仍能打开，在新会话自行发送一次无敏感信息的测试消息。若有计费需本人同意。未得到模型回复前，只记录“传输已通过”。
6. 撤销时退出此次启动的 DSH，选 **5**，选择原工单，输入 `RESTORE`。核对 `RESTORED`。普通快捷方式启动始终继承原来的环境，副本修复不会永久改变该快捷方式。若系统代理配置仍未修正，下次可复用菜单 3，它会重新验证。代理恢复监听后工具会停止。

工单保存在 `%LOCALAPPDATA%\DshProxyDoctor\cases\case-时间戳-随机号`。菜单显示最近 10 个，老工单可以通过命令行处理。备份是这对变量及允许的 NO_PROXY 的规范化 JSON，不能当作全机备份。工单应保存在可信私有目录。不要发送整个目录，对外只提供必要的状态、退出码和校验结果。

## 判断依据

| 症状或结果 | 可作出的判断 | 动作 |
|---|---|---|
| 两个变量相同，指向 http://127.0.0.1 的 1024–65535 端口，两次连接被拒，curl 7 且 Node 拒绝连接 | 本进程配置存在已失效的本机代理 | 仅在直连获准后修副本 |
| 端口活跃、超时、代理不一致、代理带凭证、ALL_PROXY、自定义 NO_PROXY、冲突大小写 | 不符合本工具的窄条件 | 保留原状，人工确认系统代理、进程继承或网络策略 |
| HTTP 431 | 请求头过大；只有登录失败提示不足以判定 | 核对真实 HTTP 状态、登录分区及请求头，保留会话，不自动删除 Cookie |
| NO_ADAPTER 或 unknown agent preset | 引用的提供方或预设未注册 | 先核对当前 profile、插件与会话引用，避免直接切模型 |
| HTTP 401 | 无密钥探测收到应答，带密钥的请求可能鉴权失败 | 分开核查，不读取、打印或更换密钥 |
| sessionController / workspaceController unavailable | 控制器不可用 | 比对宿主与插件版本，核对服务启动日志，勿删数据库 |
| 会话事件序号异常、上下文压缩失败 | 可能涉及事件引用、模型或预设 | 对副本检查版本、序号和引用，禁止盲目重编号 |
| Web authentication failed / Web RPC failed 或宿主、渲染器崩溃 | 对应阶段出现异常 | 只读分类，需额外证据确定原因 |

## CLI 与技能

将整个 `dsh-proxy-doctor` 文件夹放在 DSH 的 `~/.dsh/skills/`、项目 `.dsh/skills/` 或 Hermes 的 `~/.hermes/skills/` 下。确保 SKILL.md 在该文件夹的第一层。也可只复制 SKILL.md、README.md、scripts 和所需的 runtime。无需安装到其他客户端。

在工具根目录打开 PowerShell。使用全新目录。下列命令分步执行，仅在上一步通过且允许直连时继续。源码版将第一行解释器路径改成可信 Node 的完整路径。

```powershell
$node = (Resolve-Path .\runtime\node.exe).Path
$job = Join-Path $env:LOCALAPPDATA ('DSH-job-' + [guid]::NewGuid())
& $node scripts/doctor.mjs inspect
& $node scripts/doctor.mjs capture $job
& $node scripts/doctor.mjs diagnose $job
& $node scripts/doctor.mjs repair $job --allow-direct
& $node scripts/doctor.mjs verify $job --allow-direct
```

回滚用 `& $node scripts/doctor.mjs rollback $job`。查看快照状态用 `& $node scripts/doctor.mjs status $job`。只读识别指定日志用 `& $node scripts/doctor.mjs triage <日志副本>`，支持 UTF-8 和带 BOM 的 UTF-16LE 单文件，最大 8 MiB，不会递归扫描。输出仅有分类，不含原文。

测试导入可用 `capture 新目录 --env 样本文件`，只接受 HTTP_PROXY、HTTPS_PROXY 和可选的 NO_PROXY 三行 KEY=VALUE 纯文本。不要传完整 .env。导入的快照不能直接启动桌面端。仅接受字面量 127.0.0.1 和无凭证 http 代理。NO_PROXY 仅允许空值、本机地址及 localhost。大小写一致的单套大写或小写变量均可，重复键、外部地址及歧义一律停止。

| 退出码 | 含义 |
|---|---|
| 0 | 命令执行成功，仍须读取 status 及 scope。LIVE_RECEIPT 仅为上次的复验记录 |
| 1 / 2 | 拒绝、异常或没有可安全处理的故障，检查 reason |
| 3 | 本次写入后未通过复验，副本已恢复 |
| 4 | 已有副本本次重新验证失败，停止启动 |
| 5 / 6 | 恢复未确认或日志写入失败，保留现场转人工 |

## 核验和恢复

工单包含 case.json、active.json、首次修复前写入的 before.json、events.jsonl 和通过复验后才有的 verified.json。对备份核对 SHA-256，临时文件同目录原子替换。故障复验要求两种客户端均通过 TLS 校验、都返回相同的 200、204 或 401。不接受重定向或 5xx。修复后重新验证失败不会放行启动。遇到外部改动或损坏不会覆盖未知内容。哈希用于发现误改，无法防御能重写整个工单的攻击者。

异常断电时可能留下锁或未确认的候选副本。确认没有其他维修流程正在运行，先在原工单执行 rollback。仅当锁所指进程已经消失才尝试回收。出现 BUSY、PROFILE_CHANGED、BACKUP_MISMATCH 或 RECOVERY_REQUIRED 时保留现场，不手动删锁、不覆盖已有文件、不尝试启动。原始系统配置始终未写入。

## 可重复测试

- `Start.cmd --check` 只检查运行时。便携版可运行 `Start.cmd --live-check --allow-direct`，在临时子进程和目录中复演同一类代理残留。要求 7897 端口确实拒绝连接。若在使用，工具会停止，不要为了测试关闭正常服务。
- `node tests/live.mjs --allow-direct` 使用真实官方 HTTPS 端点，无密钥。独立 curl 复查，回滚后再次确认原故障。退出码 3 只表示失败回滚通过。
- `node --test tests/doctor.test.mjs` 或 `node tests/loopback.mjs` 需要 Node.js 24、curl 与 PATH 内可信 OpenSSL 3。测试使用临时证书和 127.0.0.2 本地 HTTPS 服务，401 和 503 为测试响应。禁止把该结果作为官方接口、账户或 DSH 应用验收。
- 测试不会操作已有 DSH 配置。真实客户端和 Agent 宿主加载需要在授权设备分别确认。
