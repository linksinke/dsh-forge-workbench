import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

test('Windows音频管道阻塞等待、松开保留尾段且有界，不使用麦克风', { skip: process.platform !== 'win32' }, () => {
  const helper = fileURLToPath(new URL('../src-tauri/src/speech_stream.ps1', import.meta.url))
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-SelfTest'], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /audio_buffer_ok/)
})
