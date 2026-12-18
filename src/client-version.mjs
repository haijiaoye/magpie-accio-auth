// Accio 在 LLM 请求头里上报官方桌面客户端版本，不是插件自身的版本。

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const FALLBACK_VERSION = '0.42.1'
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/

const validVersion = (value) => {
  const version = typeof value === 'string' ? value.trim() : ''
  return VERSION_PATTERN.test(version) ? version : undefined
}

/** 与官方客户端一致：从应用版本取值；没有安装客户端时才用已核对的默认版本。 */
export function accioClientVersion({ platform = process.platform, env = process.env } = {}) {
  const override = validVersion(env.MAGPIE_ACCIO_CLIENT_VERSION)
  if (override) return override
  if (platform === 'darwin') {
    const plist = '/Applications/Accio.app/Contents/Info.plist'
    if (existsSync(plist)) {
      try {
        const installed = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', plist], {
          encoding: 'utf8',
          timeout: 2_000,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
        const version = validVersion(installed)
        if (version) return version
      } catch { /* 未安装或无法读取时走默认值。 */ }
    }
  }
  return FALLBACK_VERSION
}
