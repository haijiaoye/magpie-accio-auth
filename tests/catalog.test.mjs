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

test('媒体兜底表：7 个生图 + 6 个生视频，旧 id 保持不变', async () => {
  const { IMAGE_MODELS, VIDEO_MODELS, MEDIA_MODELS } = await import('../src/accio.mjs')
  const ids = (media) => MEDIA_MODELS.filter((m) => m.media === media).map((m) => m.id)
  assert.deepEqual(ids('image'), ['image-auto', 'image-standard', 'image-pro', 'image-ultra', 'image-26-fast', 'image-26-pro', 'image-26-ultra'])
  assert.deepEqual(ids('video'), ['video-auto', 'video-standard', 'video-pro', 'video-ultra', 'video-happywan', 'video-sd26'])
  assert.deepEqual(Object.keys(VIDEO_MODELS), MEDIA_MODELS.filter((m) => m.media === 'video').map((m) => m.code))
  assert.equal(IMAGE_MODELS.standard.code, 'image_standard')
  assert.equal(IMAGE_MODELS['26-fast'].code, '1Helix-F26aR8wL3pN7')
  assert.ok(Object.values(IMAGE_MODELS).every((m) => m.model === 'gpt-image-2'))
  assert.equal(IMAGE_MODELS.auto.fallback, 'gemini-3.1-flash-image')
  assert.equal(IMAGE_MODELS.pro.fallback, undefined)
})

test('媒体目录解析：过滤锁定 / 停用 / 不支持生图的条目，按 order 排序', async () => {
  const { parseMediaCatalog } = await import('../src/accio.mjs')
  const parsed = parseMediaCatalog({
    success: true,
    data: {
      image: [{ provider: 'p', modelList: [
        { modelCode: 'image_26_pro', modelDisplayName: '全能图片 2.6 Pro', order: 13, effectiveMultiple: 9 },
        { modelCode: 'auto', modelDisplayName: '自动', order: 0, isDefault: true, effectiveMultiple: 0.35 },
        { modelCode: '1Helix-F26aR8wL3pN7', modelDisplayName: 'Omni Image 2.6 Fast', order: 12, effectiveMultiple: 7 },
        { modelCode: 'image_locked', order: 5, locked: { reason: 'plan' } },
        { modelCode: 'image_off', order: 6, enabled: false },
        { modelCode: 'image_edit_only', order: 7, ext: { generate: { supported: false } } },
      ] }],
      video: [{ provider: 'p', modelList: [
        { modelCode: 'video_sd26', modelDisplayName: '全能视频 2.6', order: 5, effectiveMultiple: 1.89 },
        { modelCode: 'video_auto', modelDisplayName: '自动', order: 0 },
      ] }],
    },
  })
  assert.deepEqual(parsed.image.map((m) => m.id), ['image-auto', 'image-26-fast', 'image-26-pro'])
  assert.equal(parsed.image[1].code, '1Helix-F26aR8wL3pN7')
  assert.equal(parsed.image[0].isDefault, true)
  assert.equal(parsed.image[2].multiple, 9)
  assert.deepEqual(parsed.video.map((m) => m.id), ['video-auto', 'video-sd26'])
  assert.deepEqual(parseMediaCatalog({ data: null }), { image: [], video: [] })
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

test('loader 收到 /v1/images/generations 时回 OpenAI 图片格式，且按所选模型上行 media_model_code', async () => {
  const { AccioPlugin } = await import('../index.mjs')
  process.env.MAGPIE_AUTH_PATH = '/tmp/empty-auth.json'
  const real = globalThis.fetch
  const bodies = []
  globalThis.fetch = async (_url, init = {}) => {
    bodies.push(JSON.parse(String(init.body ?? '{}')))
    return new Response('data:{"content":{"parts":[{"inline_data":{"mime_type":"image/png","data":"aGk="}}]}}\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  try {
    const plugin = await AccioPlugin({ client: { auth: { set: async () => ({ data: true }) }, tui: { showToast: async () => ({ data: true }) }, app: { log: async () => ({ data: true }) } } })
    const opts = await plugin.auth.loader(async () => ({ type: 'oauth', access: 'a', refresh: 'r', expires: Date.now() + 3_600_000 }))
    for (const [model, code] of [['accio/image-standard', 'image_standard'], ['accio/image-ultra', 'image_ultra'], ['accio/image-26-pro', 'image_26_pro'], ['accio/image-auto', 'auto']]) {
      bodies.length = 0
      const res = await opts.fetch('https://accio.invalid/v1/images/generations', { method: 'POST', body: JSON.stringify({ model, prompt: 'a red apple', size: '1000x1000', aspect_ratio: '1:1' }) })
      const json = await res.json()
      assert.equal(json.error, undefined, JSON.stringify(json).slice(0, 300))
      assert.equal(json.data[0].b64_json, 'aGk=')
      assert.equal(bodies.length, 1)
      assert.equal(bodies[0].model, 'gpt-image-2')
      assert.equal(bodies[0].properties.media_model_code, code)
      assert.equal(bodies[0].properties.media_catalog_version, '1')
      assert.equal(bodies[0].properties.media_operation, 'IMAGE_GENERATION')
      assert.equal(bodies[0].properties.normalized_response, 'true')
      assert.equal(bodies[0].generation_config.image_config.aspect_ratio, '1:1')
      assert.equal(bodies[0].generation_config.image_config.layout_size, '1008x1008')
      assert.deepEqual(JSON.parse(bodies[0].properties.generationConfig).imageConfig, { aspectRatio: '1:1', imageSize: '1K', layoutSize: '1008x1008' })
    }
  } finally {
    globalThis.fetch = real
  }
})

test('生图：只有「自动」在没出图时回退 gemini（且回退不带 media_model_code），具体模型直接报错', async () => {
  const { generateImage } = await import('../src/accio.mjs')
  const real = globalThis.fetch
  const bodies = []
  globalThis.fetch = async (_url, init = {}) => {
    const body = JSON.parse(String(init.body ?? '{}'))
    bodies.push(body)
    const frame = body.model === 'gpt-image-2'
      ? '{"content":{"parts":[{"text":"busy"}]}}'
      : '{"content":{"parts":[{"inline_data":{"mime_type":"image/png","data":"aGk="}}]}}'
    return new Response(`data:${frame}\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  try {
    const images = await generateImage({ access_token: 'a' }, { prompt: 'x', model: 'image-auto' })
    assert.equal(images.length, 1)
    assert.deepEqual(bodies.map((b) => b.model), ['gpt-image-2', 'gemini-3.1-flash-image'])
    assert.equal(bodies[0].properties.media_model_code, 'auto')
    assert.equal(bodies[1].properties.media_model_code, undefined)

    bodies.length = 0
    await assert.rejects(generateImage({ access_token: 'a' }, { prompt: 'x', model: 'image-26-pro' }), /没有出图/)
    assert.equal(bodies.length, 1)
    assert.equal(bodies[0].properties.media_model_code, 'image_26_pro')
  } finally {
    globalThis.fetch = real
  }
})

test('生视频：旧档位、对外 id、未收录的新 video_* code 都按原 code 交给 route', async () => {
  const { submitVideo } = await import('../src/accio.mjs')
  const real = globalThis.fetch
  const routed = []
  globalThis.fetch = async (url, init = {}) => {
    const body = JSON.parse(String(init.body ?? '{}'))
    if (String(url).includes('/api/video/model/route')) {
      routed.push(body.mediaModelCode)
      return Response.json({ success: true, data: { model: 'm', modePolicy: {} } })
    }
    return Response.json({ success: true, data: { taskId: 't1' } })
  }
  try {
    for (const tier of ['video_auto', 'video-happywan', 'video_sd26', 'video_brand_new', 'nonsense']) {
      await submitVideo({ access_token: 'a' }, { prompt: 'a boat', tier })
    }
    assert.deepEqual(routed, ['video_auto', 'video_happywan', 'video_sd26', 'video_brand_new', 'video_auto'])
  } finally {
    globalThis.fetch = real
  }
})

test('catalog 合并实时媒体目录；媒体模型只声明图像 / 视频输出，新模型可直接调用', async () => {
  const { accioChannel } = await import('../src/accio.mjs')
  const real = globalThis.fetch
  const routed = []
  let catalogRequest
  globalThis.fetch = async (url, init = {}) => {
    const body = JSON.parse(String(init.body ?? '{}'))
    if (String(url).includes('/api/llm/config/v2')) return new Response('nope', { status: 500 })
    if (String(url).includes('/api/media/catalog')) {
      catalogRequest = { headers: init.headers, body }
      return Response.json({ success: true, data: {
        image: [{ modelList: [{ modelCode: 'auto', modelDisplayName: '自动', order: 0, effectiveMultiple: 0.35 }] }],
        video: [{ modelList: [{ modelCode: 'video_sd27', modelDisplayName: '全能视频 2.7', order: 6, effectiveMultiple: 2 }] }],
      } })
    }
    if (String(url).includes('/api/video/model/route')) {
      routed.push(body.mediaModelCode)
      return Response.json({ success: true, data: { model: 'm', modePolicy: {} } })
    }
    if (String(url).includes('/api/video/generate')) return Response.json({ success: true, data: { taskId: 't1' } })
    return Response.json({ success: true, data: { taskStatus: 'SUCCESS', videoUrl: 'https://cdn/x.mp4' } })
  }
  const previousWait = process.env.MAGPIE_ACCIO_VIDEO_WAIT_MS
  process.env.MAGPIE_ACCIO_VIDEO_WAIT_MS = '0'
  try {
    const cred = { access_token: 'tok', region: 'cn', team_id: '42' }
    const models = await accioChannel.catalog(cred)
    assert.deepEqual(catalogRequest.body.mediaTypeList, ['image', 'video'])
    assert.equal(catalogRequest.body.token, 'tok')
    assert.equal(catalogRequest.body.supportAuto, true)
    assert.equal(catalogRequest.headers['x-team-id'], '42')
    assert.equal(models['video-sd27'].name, '视频 · 全能视频 2.7 · x2')
    assert.equal(models['video-sd27'].capabilities.output.video, true)
    assert.equal(models['video-sd27'].capabilities.output.text, false)
    assert.equal(models['image-auto'].capabilities.output.image, true)
    assert.equal(models['image-auto'].capabilities.output.text, false)
    assert.equal(models['video-standard'], undefined)
    assert.ok(models['qwen-3-8-flash'] !== undefined)
    assert.equal(models['qwen-3-8-flash'].capabilities.output.text, true)

    const res = await accioChannel.chat(cred, { body: { model: 'video-sd27', prompt: 'a boat' } })
    assert.equal(res.status, 200)
    assert.deepEqual(routed, ['video_sd27'])
  } finally {
    globalThis.fetch = real
    if (previousWait === undefined) delete process.env.MAGPIE_ACCIO_VIDEO_WAIT_MS
    else process.env.MAGPIE_ACCIO_VIDEO_WAIT_MS = previousWait
  }
})
