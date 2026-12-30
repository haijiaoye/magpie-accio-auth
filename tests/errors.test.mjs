import assert from 'node:assert/strict'
import { test } from 'node:test'

const sse = (...frames) => new Response(frames.map((f) => `data:${JSON.stringify(f)}\n`).join(''), {
  status: 200,
  headers: { 'content-type': 'text/event-stream' },
})

const riskFrame = { error_code: '5022', error_message: 'content risk rejected' }

test('流内 5022 content risk rejected → 400 invalid_request_error，并提示不是账号风控', async () => {
  const { accioChannel } = await import('../src/accio.mjs')
  const real = globalThis.fetch
  globalThis.fetch = async () => sse(riskFrame)
  try {
    const res = await accioChannel.chat({ access_token: 'a', region: 'cn' }, {
      body: { model: 'qwen-3-8-flash', messages: [{ role: 'user', content: 'ping' }] },
    })
    assert.equal(res.status, 400)
    const json = await res.json()
    assert.equal(json.error.type, 'invalid_request_error')
    assert.equal(json.error.code, 'CONTENT_RISK_REJECTED')
    assert.match(json.error.message, /5022/)
    assert.match(json.error.message, /不是账号被风控/)
    assert.match(json.error.message, /新建会话/)
  } finally {
    globalThis.fetch = real
  }
})

test('非流式同样把 5022 映射为 400', async () => {
  const { accioChannel } = await import('../src/accio.mjs')
  const real = globalThis.fetch
  globalThis.fetch = async () => sse(riskFrame)
  try {
    const res = await accioChannel.chat({ access_token: 'a', region: 'cn' }, {
      body: { model: 'qwen-3-8-flash', messages: [{ role: 'user', content: 'ping' }], stream: false },
    })
    assert.equal(res.status, 400)
    const json = await res.json()
    assert.equal(json.error.code, 'CONTENT_RISK_REJECTED')
  } finally {
    globalThis.fetch = real
  }
})

test('loader 收到 CONTENT_RISK_REJECTED 返回 400 而不是 502', async () => {
  const { AccioPlugin } = await import('../index.mjs')
  process.env.MAGPIE_AUTH_PATH = '/tmp/empty-auth.json'
  const real = globalThis.fetch
  globalThis.fetch = async () => sse(riskFrame)
  try {
    const plugin = await AccioPlugin({ client: { auth: { set: async () => ({ data: true }) }, tui: { showToast: async () => ({ data: true }) }, app: { log: async () => ({ data: true }) } } })
    const opts = await plugin.auth.loader(async () => ({ type: 'oauth', access: 'a', refresh: 'r', expires: Date.now() + 3_600_000 }))
    const res = await opts.fetch('https://accio.invalid/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'accio/qwen-3-8-flash', messages: [{ role: 'user', content: 'ping' }], stream: true }),
    })
    assert.equal(res.status, 400)
    const json = await res.json()
    assert.equal(json.error.type, 'invalid_request_error')
    assert.equal(json.error.code, 'CONTENT_RISK_REJECTED')
  } finally {
    globalThis.fetch = real
  }
})

test('已经出内容后才遇到 5022：保持 200 流，中途报错带内容审核提示', async () => {
  const { accioChannel } = await import('../src/accio.mjs')
  const real = globalThis.fetch
  globalThis.fetch = async () => sse({ content: { parts: [{ text: 'hello' }] } }, riskFrame)
  try {
    const res = await accioChannel.chat({ access_token: 'a', region: 'cn' }, {
      body: { model: 'qwen-3-8-flash', messages: [{ role: 'user', content: 'ping' }] },
    })
    assert.equal(res.status, 200)
    const reader = res.body.getReader()
    const first = await reader.read()
    assert.equal(first.done, false)
    assert.match(new TextDecoder().decode(first.value), /hello/)
    await assert.rejects(async () => {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
      }
    }, /内容安全审查/)
  } finally {
    globalThis.fetch = real
  }
})

test('生图收到 5022 也识别为内容审核拒答', async () => {
  const { accioChannel } = await import('../src/accio.mjs')
  const real = globalThis.fetch
  globalThis.fetch = async () => sse(riskFrame)
  try {
    await assert.rejects(
      accioChannel.generateImage({ access_token: 'a' }, { prompt: 'x', model: 'image-standard' }),
      (error) => error?.code === 'CONTENT_RISK_REJECTED' && error?.status === 400,
    )
  } finally {
    globalThis.fetch = real
  }
})
