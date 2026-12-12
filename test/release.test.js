import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import manifest from '../package.json' with { type: 'json' }

test('发行版本和构建号与中英文首页及使用说明一致', () => {
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
  assert.ok(Number.isSafeInteger(manifest.build) && manifest.build > 0)
  for (const file of ['README.md', 'README_EN.md', 'docs/macOS使用说明.md']) {
    const contents = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.ok(contents.includes(manifest.version + ' / build ' + manifest.build), file + ' 中的发行版本需要同步')
  }
})
