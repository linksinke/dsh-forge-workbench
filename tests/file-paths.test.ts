import assert from 'node:assert/strict'
import test from 'node:test'
import { parentDirectory } from '../src/features/files/file-paths.ts'

test('父目录：Windows 盘符、尾斜线与根保持不变', () => {
  assert.equal(parentDirectory('D:\\Work\\a'), 'D:\\Work')
  assert.equal(parentDirectory('D:/Work/a/'), 'D:/Work')
  assert.equal(parentDirectory('D:\\Work'), 'D:\\')
  assert.equal(parentDirectory('D:\\'), 'D:\\')
  assert.equal(parentDirectory('D:'), 'D:')
})

test('父目录：POSIX 与相对路径', () => {
  assert.equal(parentDirectory('/home/user/x'), '/home/user')
  assert.equal(parentDirectory('/home'), '/')
  assert.equal(parentDirectory('/'), '/')
  assert.equal(parentDirectory('relative'), 'relative')
})
