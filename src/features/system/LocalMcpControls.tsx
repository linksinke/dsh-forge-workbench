import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui'
import { call } from '@/lib/native'
import './local-mcp.css'

type Ability = { enabled: boolean; installed: boolean; configured?: boolean; supported?: boolean; busy?: boolean; tools: number }
type State = { blender: Ability; desktop: Ability }


/**
 * 本地 MCP 开关面板
 *
 * 展示 Blender 与桌面操控两项本地能力的安装、可用和启用状态，并提供刷新与开关操作。
 *
 * @param props 组件属性
 * @param props.revision 外部版本号，变化时重新拉取能力状态
 * @returns 本地 MCP 能力开关区块
 */
export function LocalMcpControls({ revision }: { revision: number }) {
  const [state, setState] = useState<State>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const mounted = useRef(false)
  const request = useRef(0)
  const saving = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; request.current++ } }, [])
  /**
   * 拉取本地 MCP 能力的最新状态
   *
   * 保存操作进行中时跳过刷新，避免覆盖尚未提交的开关结果；
   * 只采纳最新一次请求的响应，忽略过期请求与组件卸载后的回调。
   */
  async function refresh() {
    if (saving.current) return
    const id = ++request.current
    setBusy(true)
    try {
      const value = await call<State>('local_mcp_control', { action: 'status', input: {} })
      if (mounted.current && id === request.current) { setState(value); setError('') }
    } catch (e) { if (mounted.current && id === request.current) { setError(String(e)); setState(undefined) } }
    finally { if (mounted.current && id === request.current) setBusy(false) }
  }
  useEffect(() => { void refresh() }, [revision])
  /**
   * 切换指定本地 MCP 能力的启用状态
   *
   * 以当前状态的相反值提交变更，成功后更新状态并给出提示；失败时清空状态并提示刷新核对。
   *
   * @param ability 能力标识，可选值为 blender 或 desktop
   */
  async function toggle(ability: keyof State) {
    if (!state || busy) return
    const id = ++request.current
    saving.current = true
    setBusy(true); setMessage(''); setError('')
    try {
      const value = await call<State>('local_mcp_control', { action: 'set', input: { ability, enabled: !state[ability].enabled } })
      if (mounted.current && id === request.current) {
        setState(value)
        setMessage(value[ability].enabled ? '已允许调用。引擎连接状态请在官方扩展配置中核对。' : ability === 'blender' ? '已关闭新建；所属作业正在停止，可继续查看历史作品。' : '已关闭。后续桌面操作将被拒绝。')
      }
    } catch (e) { if (mounted.current && id === request.current) { setError(`${String(e)}，请刷新核对当前状态。`); setState(undefined) } }
    finally { saving.current = false; if (mounted.current && id === request.current) setBusy(false) }
  }
  return <section className="panel catalog-panel local-mcp-controls" aria-label="本地 MCP 开关">
    <div className="panel-header"><h3>本地 MCP 开关</h3><Button disabled={busy} onClick={() => { void refresh() }}>刷新状态</Button></div>
    <p>由你分别开启或关闭。关闭会收回执行权限；已发送的单次桌面操作会先结束，最多等待八秒。</p>
    {error && <p role="alert" className="catalog-error">{error}</p>}
    {!state && !error && <p className="catalog-empty">正在读取本地能力</p>}
    {state && <ul className="catalog-list">{(['blender', 'desktop'] as const).map(name => {
      const value = state[name]
      const available = value.installed && (name === 'blender' ? value.configured : value.supported)
      return <li key={name}>
        <div className="catalog-row-heading"><strong>{name === 'blender' ? 'Blender' : '桌面操控'}</strong><span className="tag">{!value.installed ? '组件未安装' : !available ? name === 'blender' ? '程序位置待配置' : '当前系统不支持' : value.enabled ? value.busy ? '已开启 · 正在处理' : '已开启' : '已关闭'}</span>
          <button type="button" role="switch" aria-checked={value.enabled} aria-label={`${name === 'blender' ? 'Blender' : '桌面操控'}开关`} disabled={busy || (!value.enabled && !available)} onClick={() => { void toggle(name) }}>{value.enabled ? '关闭' : '开启'}</button>
        </div>
        <p>{name === 'blender' ? '参数建模、源稿、预览图和 GLB 导出；停止所属任务后保留作品。' : '查找窗口、聚焦、截屏、点击、输入和摆位；默认关闭，不提供任意脚本执行。'}</p>
        <small>{value.tools} 个已实现工具 · {name === 'blender' ? '关闭后仍可查询和取消' : '关闭后隐藏工具并拒绝调用'}</small>
      </li>
    })}</ul>}
    {message && <p role="status">{message}</p>}
  </section>
}
