// A fresh process reads the candidate environment at startup, just as a restarted client does.
const url = process.argv[2]
if (url !== 'https://api.deepseek.com/' && !/^https:\/\/127\.0\.0\.2:\d+\/[a-f0-9]+$/.test(url))
  process.exit(2)
try {
  const response = await fetch(url, { method: 'HEAD', redirect: 'manual',
    credentials: 'omit', signal: AbortSignal.timeout(12000) })
  console.log(response.status)
} catch (e) {
  const code = e.cause?.code
  console.log(code === 'ECONNREFUSED' ? 'REFUSED'
    : e.name === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT' ? 'TIMEOUT'
    : /CERT|TLS/.test(code ?? '') ? 'TLS' : 'OTHER')
}
