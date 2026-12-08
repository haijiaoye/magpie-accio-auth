import assert from 'node:assert/strict'
import { test } from 'node:test'

import { normalizeModel, parseCatalog } from '../src/accio.mjs'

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
