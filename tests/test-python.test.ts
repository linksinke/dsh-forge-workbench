import assert from 'node:assert/strict'
import test from 'node:test'
import { resolve } from 'node:path'
import { resolveTestPython } from '../scripts/resolve-test-python.mjs'

const success = (executable: string) => ({ status: 0, stdout: JSON.stringify({ executable, version: '6.0.3' }) })
const failure = { status: 1, stdout: '' }

test('Python自动选择解析Windows批处理shim并跳过缺依赖环境', () => {
  const seen: string[] = []
  const result = resolveTestPython({ platform: 'win32', env: {}, exists: () => false,
    run: (command: string) => {
      seen.push(command)
      if (command === 'powershell.exe') return { status: 0, stdout: JSON.stringify(['C:/bad/python.exe', 'C:/good/python.exe']) }
      return command === 'C:/good/python.exe' ? success(command) : failure
    },
  })
  assert.equal(result.executable, 'C:/good/python.exe')
  assert.deepEqual(seen, ['powershell.exe', 'C:/bad/python.exe', 'C:/good/python.exe'])
})

test('项目虚拟环境优先且路径由项目根推导', () => {
  const root = resolve('synthetic-project')
  const local = resolve(root, '.venv/bin/python')
  const result = resolveTestPython({ platform: 'linux', root, env: {}, exists: (path: string) => path === local,
    run: (command: string) => { assert.equal(command, local); return success(command) },
  })
  assert.equal(result.executable, local)
})

test('显式Python覆盖失败会明确报错，不静默切换或跳过测试', () => {
  const seen: string[] = []
  assert.throws(() => resolveTestPython({ platform: 'linux', env: { DSH_FORGE_PYTHON: '/chosen/python' }, exists: () => false,
    run: (command: string) => { seen.push(command); return failure },
  }), /DSH_FORGE_PYTHON.*PyYAML/)
  assert.deepEqual(seen, ['/chosen/python'])
})

test('没有可用Python时给出依赖准备提示，不触发安装', () => {
  assert.throws(() => resolveTestPython({ platform: 'linux', env: {}, exists: () => false,
    run: (_command: string, args: string[]) => { assert.ok(args.includes('-c')); assert.ok(!args.includes('install')); return failure },
  }), /未找到能导入 PyYAML/)
})
