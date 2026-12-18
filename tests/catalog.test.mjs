import assert from 'node:assert/strict'
import { test } from 'node:test'

import { normalizeModel, parseCatalog } from '../src/accio.mjs'
import { accioClientVersion } from '../src/client-version.mjs'

const raw = (over = {}) => ({
  modelCode: '1Drift-T3TB6WS9a23w',
  modelDisplayName: 'Qwen 3.8 Max',
  visible: true,
  locked: null,
  contextWindow: 1_000_000,
  multimodal: true,
  effectiveMultiple: 0.44,
  reasoningEfforts: ['low', 'high'],
  defaultReasoningEffort: 'high',
  ...over,
})

test('目录条目：不可见的不要', () => {
  assert.equal(normalizeModel(raw({ visible: false })), undefined)
})

test('目录条目：套餐不够（locked 非空）的不要', () => {
  assert.equal(normalizeModel(raw({ locked: 'upgrade' })), undefined)
  assert.equal(normalizeModel(raw({ locked: {} })), undefined)
  assert.ok(normalizeModel(raw({ locked: null })) !== undefined)
})

test('目录条目：没有 modelCode 的不要', () => {
  assert.equal(normalizeModel(raw({ modelCode: '' })), undefined)
})

test('目录条目：倍率、上下文、收图、档位照抄上游', () => {
  const model = normalizeModel(raw())
  assert.equal(model.id, '1Drift-T3TB6WS9a23w')
  assert.equal(model.name, 'Qwen 3.8 Max')
  assert.equal(model.multiple, 0.44)
  assert.equal(model.contextWindow, 1_000_000)
  assert.equal(model.supportsImage, true)
  assert.deepEqual(model.efforts, ['low', 'high'])
  assert.equal(model.defaultEffort, 'high')
})

test('目录：按倍率升序，缺倍率的排最后', () => {
  const list = parseCatalog({
    data: [{
      modelList: [
        raw({ modelCode: 'b', modelDisplayName: 'B', effectiveMultiple: 2 }),
        raw({ modelCode: 'c', modelDisplayName: 'C', effectiveMultiple: undefined }),
        raw({ modelCode: 'a', modelDisplayName: 'A', effectiveMultiple: 0.1 }),
      ],
    }],
  })
  assert.deepEqual(list.map((m) => m.id), ['a', 'b', 'c'])
})

test('媒体档位（画图/画视频）也在目录里，并标了输出类型', async () => {
  const { IMAGE_MODELS, VIDEO_MODELS, MEDIA_MODELS } = await import('../src/accio.mjs')
  const imageTiers = MEDIA_MODELS.filter((m) => m.media === 'image').map((m) => m.tier)
  const videoTiers = MEDIA_MODELS.filter((m) => m.media === 'video').map((m) => m.tier)
  assert.deepEqual(imageTiers, ['auto', 'standard', 'pro', 'ultra'])
  assert.deepEqual(videoTiers, Object.keys(VIDEO_MODELS))
  assert.equal(IMAGE_MODELS.standard.model, 'gpt-image-2')
  assert.equal(IMAGE_MODELS.pro.model, 'gemini-3-pro-image')
})

test('对话请求上报当前官方客户端版本，而不是固定的旧版本', async () => {
  const { accioChannel } = await import('../src/accio.mjs')
  let headers
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    headers = init.headers
    return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
  }
  try {
    await accioChannel.chat({ access_token: 'test' }, {
      body: { model: 'qwen-3-8-flash', messages: [{ role: 'user', content: 'ping' }] },
    })
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.equal(headers.version, accioClientVersion())
  assert.notEqual(headers.version, '0.34.4')
  assert.equal(headers.appKey, 'OneChat')
  assert.ok(headers.utdid)
})

test('目录里媒体模型声明 output.image / output.video，对话模型不声明', async () => {
  const { AccioPlugin } = await import('../index.mjs')
  process.env.MAGPIE_AUTH_PATH = '/nonexistent/plugin-auth.json'
  const plugin = await AccioPlugin({ client: { auth: { set: async () => ({ data: true }) }, tui: { showToast: async () => ({ data: true }) }, app: { log: async () => ({ data: true }) } } })
  const models = await plugin.provider.models({ models: {} }, {})
  assert.equal(models['image-standard'].capabilities.output.image, true)
  assert.equal(models['image-standard'].capabilities.output.video, false)
  assert.equal(models['video-standard'].capabilities.output.video, true)
  assert.equal(models['kimi-k2-6']?.capabilities?.output?.image ?? false, false)
})

test('按模型 id 认出画图 / 画视频档位（magpie 的 /v1/images 只带 model）', async () => {
  const { accioChannel } = await import('../src/accio.mjs')
  const real = globalThis.fetch
  const bodies = []
  globalThis.fetch = async (url, init = {}) => {
    const body = JSON.parse(String(init.body ?? '{}'))
    bodies.push({ url: String(url), body })
    if (String(url).includes('/api/adk/llm/generateContent')) {
      return new Response('data:{"content":{"parts":[{"inline_data":{"mime_type":"image/png","data":"aGk="}}]}}\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    if (String(url).includes('/api/video/model/route')) {
      return Response.json({ success: true, data: { model: 'MiniMax-H3', resolution: '768P', ratio: '9:16', duration: 4, modePolicy: {} } })
    }
    if (String(url).includes('/api/video/generate')) return Response.json({ success: true, data: { taskId: 't1' } })
    if (String(url).includes('/api/video/query')) return Response.json({ success: true, data: { taskStatus: 'SUCCESS', videoUrl: 'https://cdn/x.mp4' } })
    return Response.json({})
  }
  try {
    const cred = { access_token: 'a', region: 'global' }
    const image = await accioChannel.chat(cred, { body: { model: 'image-standard', messages: [{ role: 'user', content: 'an apple' }] } })
    const imageBody = await image.json()
    assert.equal(imageBody.choices[0].message.images.length, 1)
    assert.ok(bodies[0].body.generation_config.response_modalities.includes('IMAGE'))

    const video = await accioChannel.chat(cred, { body: { model: 'video-standard', messages: [{ role: 'user', content: 'a boat' }] } })
    const videoBody = await video.json()
    assert.match(videoBody.choices[0].message.content, /mp4/)
  } finally {
    globalThis.fetch = real
  }
})

test('画图请求的 prompt 在顶层（magpie /v1/images 的形状）', async () => {
  const { accioChannel } = await import('../src/accio.mjs')
  const real = globalThis.fetch
  const bodies = []
  globalThis.fetch = async (url, init = {}) => {
    bodies.push(JSON.parse(String(init.body ?? '{}')))
    return new Response('data:{"content":{"parts":[{"inline_data":{"mime_type":"image/png","data":"aGk="}}]}}\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  try {
    const res = await accioChannel.chat({ access_token: 'a', region: 'global' }, {
      body: { model: 'image-standard', prompt: 'a red apple', size: '1024x1024' },
    })
    assert.equal(res.status, 200)
    assert.equal(bodies[0].contents[0].parts[0].text, 'a red apple')
    assert.equal(bodies[0].generation_config.image_config.image_size, '1K')
  } finally {
    globalThis.fetch = real
  }
})

test('loader 生图收到 200 HTML 时返回权限错误且不继续重试', async () => {
  const { AccioPlugin } = await import('../index.mjs')
  process.env.MAGPIE_AUTH_PATH = '/tmp/empty-auth.json'
  const real = globalThis.fetch
  let count = 0
  globalThis.fetch = async () => {
    count += 1
    return new Response('<html><!--rgv587_flag:sm--></html>', { status: 200, headers: { 'content-type': 'text/html;charset=utf-8' } })
  }
  try {
    const plugin = await AccioPlugin({ client: { auth: { set: async () => ({ data: true }) }, tui: { showToast: async () => ({ data: true }) }, app: { log: async () => ({ data: true }) } } })
    const opts = await plugin.auth.loader(async () => ({ type: 'oauth', access: 'a', refresh: 'r', expires: Date.now() + 3_600_000 }))
    const res = await opts.fetch('https://accio.invalid/v1/images/generations', { method: 'POST', body: JSON.stringify({ model: 'accio/image-standard', prompt: 'a red apple' }) })
    const json = await res.json()
    assert.equal(res.status, 403)
    assert.equal(json.error.type, 'permission_error')
    assert.equal(json.error.code, 'PERMISSION_DENIED')
    assert.match(json.error.message, /已停止续期和重试/)
    assert.equal(count, 1)
  } finally {
    globalThis.fetch = real
  }
})

test('loader 收到 /v1/images/generations 时回 OpenAI 图片格式', async () => {
  const { AccioPlugin } = await import('../index.mjs')
  process.env.MAGPIE_AUTH_PATH = '/tmp/empty-auth.json'
  const real = globalThis.fetch
  globalThis.fetch = async () => new Response('data:{"content":{"parts":[{"inline_data":{"mime_type":"image/png","data":"aGk="}}]}}\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  try {
    const plugin = await AccioPlugin({ client: { auth: { set: async () => ({ data: true }) }, tui: { showToast: async () => ({ data: true }) }, app: { log: async () => ({ data: true }) } } })
    const opts = await plugin.auth.loader(async () => ({ type: 'oauth', access: 'a', refresh: 'r', expires: Date.now() + 3_600_000 }))
    const res = await opts.fetch('https://accio.invalid/v1/images/generations', { method: 'POST', body: JSON.stringify({ model: 'accio/image-standard', prompt: 'a red apple', size: '1024x1024' }) })
    const json = await res.json()
    assert.equal(json.error, undefined, JSON.stringify(json).slice(0, 300))
    assert.equal(json.data[0].b64_json, 'aGk=')
  } finally {
    globalThis.fetch = real
  }
})
