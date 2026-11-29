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
