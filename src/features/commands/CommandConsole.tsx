import { useRef, useState } from 'react'
import { useMessageWatchFeed } from '../operations/WechatWatch'
import { native } from '../../lib/native'
import { commands, executeCommand, parseCommand, type CommandResult, type CommandRuntime, type CommandRequest } from './commands'
import './commands.css'
import { creativeCommand } from './creative'
import { CreativeJobResult } from './CreativeJobResult'

export type CommandServices = Pick<CommandRuntime, 'current' | 'persist'>
export function CommandConsole({ services, query, onQueryChange }: { services: CommandServices; query: string; onQueryChange(value: string): void }) {
  const feeds = useMessageWatchFeed()
  const [selected, setSelected] = useState('')
  const [args, setArgs] = useState<Record<string, string>>({})
  const [result, setResult] = useState<{ value: CommandResult; policy: string }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const policy = JSON.stringify([feeds?.wechat.config, feeds?.qq.config])
  const [pending, setPending] = useState<{ request: CommandRequest; id: string }>()
  const commandText = query.trim().startsWith('/')
  let parsed: CommandRequest | undefined
  let parseError = ''
  if (commandText) { try { parsed = parseCommand(query) } catch (reason) { parseError = String(reason) } }
  const definition = commands.find(c => c.id === (commandText ? parsed?.commandId : selected))
  const run = async (retry = false) => {
    if (!feeds || inFlight.current) return
    try {
      inFlight.current = true; setBusy(true); setError(''); setResult(undefined)
      const request = retry && pending ? pending.request : commandText ? parseCommand(query) : { commandId: selected, args: Object.fromEntries(Object.entries(args).filter(([, value]) => value.trim())) }
      const id = retry && pending ? pending.id : crypto.randomUUID()
      setPending({ request, id })
      const value = await executeCommand(request, { ...services, feeds, native, creative: creativeCommand }, id)
      setResult({ value, policy: JSON.stringify([feeds.wechat.readConfig(), feeds.qq.readConfig()]) })
    } catch (reason) { setError(String(reason)) }
    finally { inFlight.current = false; setBusy(false) }
  }
  return <section className="command-console" aria-label="业务指令">
    <p className="muted">输入 / 指令，或选择操作。仅点击执行后生效；当前消息能力为只读。</p>
    {!commandText && <div className="command-options">{commands.filter(c => !query || `${c.id} ${c.title}`.toLowerCase().includes(query.toLowerCase())).map(c => <button className="button" key={c.id} aria-pressed={selected === c.id} disabled={busy} onClick={() => { setSelected(c.id); setArgs({}); setError(''); setResult(undefined); setPending(undefined) }}>{c.title}<small>{c.id}</small></button>)}</div>}
    {parseError && <p role="alert">{parseError}</p>}
    {definition && <form onSubmit={e => { e.preventDefault(); void run() }}>
      <strong>{definition.title}</strong><p>{definition.effect}</p>
      {!commandText && definition.fields.map(field => <label key={field}>{({ channel: '渠道', name: '会话完整名称', kind: '会话类型', target: '已核对的会话名称或本地标识', alias: '当前昵称或备注', blender: 'Blender 可执行文件完整路径', shape: '形状（box / cylinder）', width: '宽度（米）', depth: '深度（米）', height: '高度（米）', bevel: '圆角半径（米）', color: '颜色（#RRGGBB）', job: '作业标识' } as Record<string, string>)[field] || field}
        {field === 'channel' || field === 'kind' ? <select required={definition.required.includes(field)} value={args[field] || ''} disabled={busy} onChange={e => setArgs({ ...args, [field]: e.target.value })}><option value="">{definition.required.includes(field) ? '请选择' : '全部'}</option>{(field === 'channel' ? [['wechat', '微信'], ['qq', 'QQ / TIM']] : [['contact', '联系人'], ['group', '群聊 · 只关注提及']]).map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select> : <input required={definition.required.includes(field)} maxLength={128} value={args[field] || ''} disabled={busy} onChange={e => setArgs({ ...args, [field]: e.target.value })} />}
      </label>)}
      <code>{definition.example}</code><div className="command-actions"><button className="button primary" disabled={busy || !feeds}>{busy ? '执行中…' : definition.capability === 'creative-job' ? '执行操作' : definition.mutation || definition.capability === 'local-config' ? '执行并保存配置' : '执行查询'}</button>{!commandText && <button type="button" className="button" disabled={busy} onClick={() => onQueryChange(definition.example)}>填入示例</button>}</div>
    </form>}
    {error && <div role="alert"><p>{error}</p>{pending && <button className="button" disabled={busy} onClick={() => { void run(true) }}>核对原请求（同一标识）</button>}<p className="muted">结果不明时不会自动重放，请先查看渠道状态与执行回执。</p></div>}
    {result && <div className="command-result" role="status"><strong>{result.value.summary}</strong>{result.value.receipt && <p>请求 {result.value.receipt.requestId} · {result.value.receipt.phase === 'applied' ? '配置已应用' : '结果待核对'}</p>}{result.value.data !== undefined && (result.policy === policy ? isCreativeJob(result.value.data) ? <CreativeJobResult key={result.value.data.id} initial={result.value.data} /> : <pre>{JSON.stringify(result.value.data, null, 2)}</pre> : <p>消息规则已改变，请重新查询。</p>)}</div>}
  </section>
}
function isCreativeJob(value: unknown): value is { id: string; state: string; stage: string } {
  return Boolean(value && typeof value === 'object' && 'id' in value && 'state' in value && 'stage' in value)
}
