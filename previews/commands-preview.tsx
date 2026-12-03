/// <reference types="vite/client" />
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CommandPalette } from '../src/app/layout/CommandPalette'
import { WechatWatchProvider } from '../src/features/operations/WechatWatch'
import { watchStorageKey } from '../src/features/operations/wechat-watch-model'
import { initialData, type AppData } from '../src/model/index'
import '../src/styles/global.css'

// 测试用例，用于调试和演示命令面板的功能。
const fixtureRoot = '/synthetic-command-qa-20261203'
function Fixture() {
  const [data, setData] = useState(() => initialData(fixtureRoot))
  const current = useRef(data); current.current = data
  useEffect(() => { document.documentElement.dataset.theme = data.theme }, [data.theme])
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(true)
  const persist = async (change: (d: AppData) => AppData) => { const next = change(current.current); current.current = next; setData(next) }
  return <div style={{ minHeight: '100vh', background: 'var(--base)' }}><button onClick={() => { void persist(d => ({ ...d, theme: d.theme === 'dark' ? 'light' : 'dark' })) }}>切换主题</button><button onClick={() => setOpen(true)}>打开指令</button><button onClick={() => { for (const channel of ['wechat', 'qq'] as const) localStorage.removeItem(watchStorageKey(fixtureRoot, channel)); location.reload() }}>重置合成数据</button><output>{data.commandJournal?.length || 0} 条合成回执</output><WechatWatchProvider root={fixtureRoot}>{open && <CommandPalette query={query} onQueryChange={setQuery} items={[]} onSelect={() => {}} onClose={() => setOpen(false)} services={{ current: () => current.current, persist }} />}</WechatWatchProvider></div>
}
const root = import.meta.hot?.data.root || createRoot(document.getElementById('root')!)
root.render(<Fixture />)
if (import.meta.hot) import.meta.hot.data.root = root
