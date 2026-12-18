import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { test } from 'node:test'

import { accioClientVersion } from '../src/client-version.mjs'

test('显式指定的客户端版本优先，并拒绝无效版本', () => {
  assert.equal(accioClientVersion({ platform: 'linux', env: { MAGPIE_ACCIO_CLIENT_VERSION: ' 0.43.0 ' } }), '0.43.0')
  assert.equal(accioClientVersion({ platform: 'linux', env: { MAGPIE_ACCIO_CLIENT_VERSION: 'not-a-version' } }), '0.42.1')
})

test('macOS 从已安装的官方 Accio 客户端读取版本', { skip: process.platform !== 'darwin' }, () => {
  const plist = '/Applications/Accio.app/Contents/Info.plist'
  const expected = existsSync(plist)
    ? execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', plist], { encoding: 'utf8' }).trim()
    : '0.42.1'
  assert.equal(accioClientVersion({ platform: 'darwin', env: {} }), expected)
})

test('没有官方客户端时保留已核对的版本，而不是退回旧版', () => {
  assert.equal(accioClientVersion({ platform: 'linux', env: {} }), '0.42.1')
})
