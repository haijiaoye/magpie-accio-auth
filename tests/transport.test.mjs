import assert from 'node:assert/strict'
import http2 from 'node:http2'
import { test } from 'node:test'

import { gatewayFetch, http2Fetch } from '../src/transport.mjs'

test('http2Fetch 以 HTTP/2 发送请求并流式读取响应', async () => {
  let releaseSecondChunk
  let requestHeaders
  let requestBody = ''
  let requestFinished
  const finished = new Promise((resolve) => { requestFinished = resolve })
  const server = http2.createServer()
  server.on('stream', (stream, headers) => {
    requestHeaders = headers
    stream.on('data', (chunk) => { requestBody += chunk.toString() })
    stream.on('end', () => requestFinished())
    stream.respond({
      ':status': 200,
      'content-type': 'text/event-stream',
      'x-team-id': '10478012',
    })
    stream.write('data: first\n\n')
    releaseSecondChunk = () => stream.end('data: second\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  try {
    const response = await http2Fetch(`http://127.0.0.1:${port}/api/adk/llm/generateContent?sg_k=abc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        utdid: 'test-device',
        version: '0.42.1',
        appKey: 'OneChat',
        'x-team-id': '10478012',
      },
      body: '{"ping":true}',
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'text/event-stream')
    assert.equal(response.headers.get('x-team-id'), '10478012')

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const first = await reader.read()
    assert.equal(first.done, false)
    assert.match(decoder.decode(first.value, { stream: true }), /data: first/)
    releaseSecondChunk()
    let rest = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      rest += decoder.decode(value, { stream: true })
    }
    await finished
    assert.match(rest, /data: second/)
    assert.equal(requestHeaders[':method'], 'POST')
    assert.equal(requestHeaders[':path'], '/api/adk/llm/generateContent?sg_k=abc')
    assert.equal(requestHeaders.utdid, 'test-device')
    assert.equal(requestHeaders.version, '0.42.1')
    assert.equal(requestHeaders.appkey, 'OneChat')
    assert.equal(requestHeaders['x-team-id'], '10478012')
    assert.equal(requestBody, '{"ping":true}')
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

test('gatewayFetch 尊重宿主或测试替换过的 fetch', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return Response.json({ ok: true })
  }
  try {
    const response = await gatewayFetch('https://phoenix-gw.alibaba.com/api/llm/config/v2', {
      method: 'POST',
      body: '{}',
    })
    assert.equal(response.status, 200)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://phoenix-gw.alibaba.com/api/llm/config/v2')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('http2Fetch：消费方取消读取后上游结束，不会因重复关闭抛未捕获异常', async () => {
  let serverStream
  const server = http2.createServer()
  server.on('stream', (stream) => {
    serverStream = stream
    stream.respond({ ':status': 200, 'content-type': 'text/event-stream' })
    stream.write('data: first\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const response = await http2Fetch(`http://127.0.0.1:${port}/stream`, { method: 'POST', body: '{}' })
    const reader = response.body.getReader()
    const first = await reader.read()
    assert.equal(first.done, false)
    await reader.cancel()
    serverStream.end('data: second\n\n')
    await new Promise((resolve) => setTimeout(resolve, 150))
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})
