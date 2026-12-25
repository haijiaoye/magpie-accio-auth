// 传输层小工具：网络重试与可选诊断日志。
//
// ⚠️ 本插件**不写** magpie 的配置目录：诊断日志只在
//    `MAGPIE_ACCIO_DEBUG=1` 时落到系统临时目录。

import { appendFileSync, mkdirSync } from 'node:fs'
import http2 from 'node:http2'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const NATIVE_FETCH = globalThis.fetch
const IS_BUN = typeof process.versions?.bun === 'string'
const GATEWAY_HOST = 'phoenix-gw.alibaba.com'
const H2_FORBIDDEN_HEADERS = new Set([
  'connection',
  'host',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
])

/** 全链路诊断日志（默认关闭）。 */
export function debugLog(line) {
  if (process.env.MAGPIE_ACCIO_DEBUG !== '1') return
  try {
    const dir = join(tmpdir(), 'magpie-accio')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'debug.log'), `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch { /* 忽略 */ }
}

const sleep = (ms) => (ms <= 0 ? Promise.resolve() : new Promise((r) => setTimeout(r, ms)))

/**
 * 这个错误是不是**传输层**的（值得重发）。
 *
 * ⚠️ 只认网络/证书/DNS 这类「包没到或被切断」的错误；HTTP 业务错误不在此列。
 * ⚠️ 追到 `cause` 链（Node 的 fetch 把真错误包在 `fetch failed` 外面）。
 */
export function isTransportError(error) {
  const seen = new Set()
  let current = error
  for (let depth = 0; current !== null && current !== undefined && depth < 6; depth += 1) {
    if (seen.has(current)) break
    seen.add(current)
    if (typeof current !== 'object') break
    const name = typeof current.name === 'string' ? current.name : ''
    const message = typeof current.message === 'string' ? current.message.toLowerCase() : ''
    const code = typeof current.code === 'string' ? current.code : ''
    if (name.startsWith('UND_ERR_') || code.startsWith('UND_ERR_')) return true
    if (code.startsWith('SELF_SIGNED_CERT') || code.startsWith('CERT_')
      || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') return true
    if (code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'EPIPE'
      || code === 'ETIMEDOUT' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') return true
    if (message.includes('fetch failed')) return true
    if (message.includes('socket hang up') || message.includes('terminated')
      || message.includes('other side closed')) return true
    current = current.cause
  }
  return false
}

/** 传输级重试：默认 2 次、400ms 指数退避；abort 绝不重试。 */
export async function fetchWithRetry(fetchOnce, signal, retries = 2) {
  let lastError
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fetchOnce()
    } catch (error) {
      lastError = error
      if (signal?.aborted === true) throw error
      if (!isTransportError(error)) throw error
      if (attempt === retries) break
      await sleep(400 * 2 ** attempt)
    }
  }
  throw lastError
}

const abortReasonOf = (signal) =>
  signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')

const normalizeBody = (body) => {
  if (body === undefined || body === null) return { supported: true, body: undefined }
  if (typeof body === 'string' || ArrayBuffer.isView(body) || body instanceof ArrayBuffer) {
    return { supported: true, body }
  }
  if (body instanceof URLSearchParams) return { supported: true, body: body.toString() }
  return { supported: false }
}

const responseHeadersOf = (raw) => {
  const headers = new Headers()
  for (const [name, value] of Object.entries(raw)) {
    if (name.startsWith(':')) continue
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) headers.append(name, String(item))
    }
  }
  return headers
}

/**
 * 用 Node 兼容的 http2 模块发请求。
 *
 * ⚠️ Bun 1.4 的全局 fetch 固定走 HTTP/1.1；Accio 网关会把它当成非官方客户端
 *    返回 200 + HTML 风控页。官方 Electron 客户端和 Node 26 的 fetch 都走
 *    HTTP/2。这里只替换传输层，不改请求头、凭据或签名。
 */
export function http2Fetch(input, init = {}) {
  let target
  try {
    target = input instanceof URL ? input : new URL(String(input))
  } catch (error) {
    return Promise.reject(new TypeError('Invalid URL', { cause: error }))
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    return Promise.reject(new TypeError(`Unsupported protocol: ${target.protocol}`))
  }
  const normalized = normalizeBody(init.body)
  if (!normalized.supported) {
    return Promise.reject(new TypeError('Unsupported HTTP/2 request body'))
  }
  const method = String(init.method ?? 'GET').toUpperCase()
  const signal = init.signal
  if (signal?.aborted) return Promise.reject(abortReasonOf(signal))

  const requestHeaders = {
    ':method': method,
    ':path': `${target.pathname}${target.search}`,
  }
  for (const [name, value] of new Headers(init.headers ?? {})) {
    const lower = name.toLowerCase()
    if (!H2_FORBIDDEN_HEADERS.has(lower)) requestHeaders[lower] = value
  }

  return new Promise((resolve, reject) => {
    const client = http2.connect(target.origin)
    let request
    let controller
    let settled = false
    let responseReceived = false
    let streamClosed = false

    const cleanupAbort = () => signal?.removeEventListener('abort', onAbort)
    const rejectOnce = (error) => {
      if (settled) return
      settled = true
      cleanupAbort()
      client.destroy()
      reject(signal?.aborted ? abortReasonOf(signal) : error)
    }
  const finishResponse = () => {
    streamClosed = true
    cleanupAbort()
    client.close()
  }
    const failStream = (error) => {
      if (streamClosed) return
      streamClosed = true
      cleanupAbort()
      try { controller?.error(error) } catch { /* 流已被消费方取消 */ }
      client.close()
    }
    const onAbort = () => {
      const reason = abortReasonOf(signal)
      if (!responseReceived) {
        rejectOnce(reason)
        return
      }
      try { request?.close(http2.constants.NGHTTP2_CANCEL) } catch { /* 已关闭 */ }
      failStream(reason)
    }

    client.on('error', (error) => {
      if (responseReceived) failStream(error)
      else rejectOnce(error)
    })
    client.once('close', () => {
      if (!responseReceived) rejectOnce(new Error('HTTP/2 会话已关闭'))
      else if (!streamClosed) failStream(new Error('HTTP/2 会话已关闭'))
    })
    if (signal) signal.addEventListener('abort', onAbort, { once: true })

    try {
      request = client.request(requestHeaders)
    } catch (error) {
      rejectOnce(error)
      return
    }
    request.on('error', (error) => {
      if (responseReceived) failStream(error)
      else rejectOnce(error)
    })
    request.on('aborted', () => {
      const error = new Error('HTTP/2 响应已中止')
      if (responseReceived) failStream(error)
      else rejectOnce(error)
    })
    request.once('response', (rawHeaders) => {
      if (settled) return
      responseReceived = true
      settled = true
      const status = Number(rawHeaders[':status'] ?? 0)
      if (!Number.isInteger(status) || status < 200 || status > 599) {
        cleanupAbort()
        client.destroy()
        reject(new Error(`HTTP/2 响应状态码无效：${rawHeaders[':status'] ?? '(空)'}`))
        return
      }
      const headers = responseHeadersOf(rawHeaders)
      if (method === 'HEAD' || [204, 205, 304].includes(status)) {
        request.resume()
      request.once('end', finishResponse)
        resolve(new Response(null, { status, headers }))
        return
      }
      const stream = new ReadableStream({
        start(streamController) {
          controller = streamController
          request.on('data', (chunk) => {
          // ⚠️ 消费方提前 cancel（例如流内错误帧让 SSE 解析器提前收尾）之后，
          //    上游 data/end 仍可能到达：enqueue/close 已关闭的 controller 会抛
          //    「Controller is already closed / Invalid state」，直接干掉插件宿主。
          if (streamClosed) return
          try { streamController.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)) } catch { /* 已被关闭 */ }
          })
          request.once('end', () => {
          if (streamClosed) return
          finishResponse()
          try { streamController.close() } catch { /* 已被关闭 */ }
          })
          if (signal?.aborted) onAbort()
        },
        cancel() {
        finishResponse()
          try { request.close(http2.constants.NGHTTP2_CANCEL) } catch { /* 已关闭 */ }
        },
      })
      resolve(new Response(stream, { status, headers }))
    })
    request.end(normalized.body)
  })
}

/**
 * 网关请求入口：Bun 的原生 fetch 走 HTTP/1.1 会被风控，改用 HTTP/2；
 * 被宿主/测试替换过的 fetch 保持原样，方便代理和 mock。
 */
export function gatewayFetch(input, init = {}) {
  const isPlainInput = typeof input === 'string' || input instanceof URL
  if (IS_BUN && globalThis.fetch === NATIVE_FETCH && isPlainInput && normalizeBody(init.body).supported) {
    let target
    try {
      target = input instanceof URL ? input : new URL(input)
    } catch { /* 交给 fetch 报错 */ }
    if (target?.protocol === 'https:' && target.hostname === GATEWAY_HOST) {
      return http2Fetch(target, init)
    }
  }
  return globalThis.fetch(input, init)
}
