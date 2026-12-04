import type { AppData } from '../../model/index.ts'
import { addWatchAlias, nativeWatchConfig, parseWatchConfig, visibleWatchEvents, watchName, type WatchChannel, type WatchConfig, type WatchEvent } from '../operations/wechat-watch-model.ts'

export interface CommandDefinition { id: string; version: 1; title: string; effect: string; capability: 'query' | 'local-config' | 'native-read' | 'creative-job'; fields: readonly string[]; required: readonly string[]; example: string; mutation?: boolean }
const define = (id: string, title: string, effect: string, fields: string[], required: string[], example: string, mutation = false): CommandDefinition => ({ id, version: 1, title, effect, capability: mutation ? 'local-config' : id === 'message.detect' ? 'native-read' : 'query', fields, required, example, mutation })
export const commands: CommandDefinition[] = [
  { ...define('design.status', '查看 Blender 配置', '查询可用配方和作业占用', [], [], '/design status'), capability: 'native-read' },
  { ...define('design.configure', '设置 Blender 位置', '仅保存本机工具路径；不启动图形界面', ['blender'], ['blender'], '/design configure --blender "工具目录/blender.exe"'), capability: 'local-config' },
  { ...define('design.submit', '生成三维初稿', '当前场景内独立生成源稿、透明预览和 GLB；尺寸单位为米，需另行审稿', ['shape', 'width', 'depth', 'height', 'bevel', 'color'], [], '/design submit --shape box --width 2 --height 1 --color "#36a9c9"'), capability: 'creative-job' },
  { ...define('design.list', '查看建模作业', '查看持久进度与产物位置，每页50个；next可作为下一页起点', ['after'], [], '/design list'), capability: 'native-read' },
  { ...define('design.job', '查询建模进度', '核对指定作业的执行、核验及产物', ['job'], ['job'], '/design job --job 请求标识'), capability: 'native-read' },
  { ...define('design.cancel', '停止建模作业', '请求停止所属后台进程；不会关闭其他 Blender 工程', ['job'], ['job'], '/design cancel --job 请求标识'), capability: 'creative-job' },
  define('command.list', '查看可用指令', '仅查看注册表', [], [], '/command list'),
  define('command.history', '查看执行回执', '仅查看本地元数据，不保存消息正文', [], [], '/command history'),
  define('work.status', '查看任务进度', '仅查看工作台任务状态', [], [], '/work status'),
  define('issue.list', '查看未解决问题', '仅查看问题账', [], [], '/issue list'),
  define('workspace.diagnose', '诊断场景空间绑定', '仅查看已保存绑定，不创建空间', [], [], '/workspace diagnose'),
  define('message.status', '查看消息渠道状态', '仅查看当前接入状态', ['channel'], [], '/message status --channel wechat'),
  define('message.inbox', '查看本次消息观察', '仅查看当前内存中的观察记录', ['channel'], [], '/message inbox --channel qq'),
  define('message.names', '查看昵称与备注映射', '仅查看本地名称映射，平台身份未核实', ['channel'], [], '/message names --channel qq'),
  define('message.connectors', '查看 MCP 接入建议', '候选信息；不会安装或连接', [], [], '/message connectors'),
  define('message.detect', '检测消息接入', '调用现有只读检测；可能读取关注会话预览', ['channel'], ['channel'], '/message detect --channel qq'),
  define('message.start', '开始只读跟踪', '保存后开始后台只读轮询；不会回复', ['channel'], ['channel'], '/message start --channel wechat', true),
  define('message.pause', '暂停消息跟踪', '保存后暂停本渠道跟踪', ['channel'], ['channel'], '/qq pause', true),
  define('message.watch', '添加关注会话', '按完整名称关注；群聊强制只关注提及', ['channel', 'name', 'kind'], ['channel', 'name', 'kind'], '/qq watch --name "示例客户" --kind contact', true),
  define('message.isolate', '隔离会话及其别名', '优先排除采集；不会读取隔离会话正文', ['channel', 'name'], ['channel', 'name'], '/wechat isolate --name "示例群"', true),
  define('message.alias.add', '关联已核对的昵称', '手工确认关联；拒绝重名冲突，不自动猜测身份', ['channel', 'target', 'alias'], ['channel', 'target', 'alias'], '/qq alias add --target "示例客户" --alias "新备注"', true),
]
export const connectorAdvice = [
  { name: 'Forge 微信 / QQ 只读 MCP', state: '本地可部署服务；实际加载状态请在工作台引擎MCP配置核对，名单默认暂停且为空', identity: '沿用UIA/系统通知与本地精确别名；平台账号ID未核实', url: '' },
  { name: 'Windows 原生观察（当前）', state: '已接线，真实可读性受客户端限制', identity: '会话名称 / 本地映射；无法验证平台账号ID', url: '' },
  { name: 'OmniQQ-MCP + NapCat / OneBot11', state: '候选，未安装；上游声明自动启动/清理冲突进程，不能整包默认接入；QQ / TIM 兼容性待验', identity: '协议提供 user_id / group_id，需绑定登录账号', url: 'https://github.com/haoan33/OmniQQ-MCP' },
  { name: 'wxauto-mcp', state: 'Windows 候选，依赖 wxautox4 激活；当前微信版本兼容性待验', identity: '显示名称不能直接当平台稳定ID', url: 'https://github.com/cluic/wxauto-mcp' },
  { name: 'mcp_server_wechat', state: '基于 pywechat 的候选，未安装，版本需验证', identity: 'to_user 使用昵称/备注，不能自行解决重名', url: 'https://github.com/panxingfeng/mcp_server_wechat' },
  { name: 'WeChat-MCP', state: 'macOS Accessibility，不适用于当前 Windows', identity: '需单独核对联系人寻址', url: 'https://github.com/BiboyQG/WeChat-MCP' },
  { name: 'qq-bridge', state: '已归档，仅作架构参考', identity: '不作为新接入默认方案', url: 'https://github.com/Derpyu520/qq-bridge' },
]
export interface CommandRequest { commandId: string; args: Record<string, string> }
export function parseCommand(text: string): CommandRequest {
  if (text.length > 2048 || /[\r\n\0]/.test(text)) throw new Error('指令过长或包含无效字符')
  const tokens: string[] = []
  let token = '', quote = '', started = false
  for (const char of text.trim().replace(/^\//, '')) {
    if (quote) { if (char === quote) quote = ''; else token += char; started = true }
    else if (char === '"' || char === "'") { quote = char; started = true }
    else if (/\s/.test(char)) { if (started) { tokens.push(token); token = ''; started = false } }
    else { token += char; started = true }
  }
  if (quote) throw new Error('名称引号未闭合')
  if (started) tokens.push(token)
  const head = tokens.findIndex(t => t.startsWith('--'))
  const words = tokens.slice(0, head < 0 ? tokens.length : head)
  const args: Record<string, string> = Object.create(null)
  if (words[0] === 'wechat' || words[0] === 'qq') { args.channel = words[0]; words[0] = 'message' }
  const commandId = words.join('.')
  for (let i = head < 0 ? tokens.length : head; i < tokens.length; i += 2) {
    const key = tokens[i].replace(/^--/, '')
    if (!tokens[i].startsWith('--') || !/^[a-z]+$/.test(key) || key in args || tokens[i + 1] === undefined || tokens[i + 1].startsWith('--')) throw new Error('参数格式无效或重复')
    args[key] = tokens[i + 1]
  }
  return validateCommand({ commandId, args })
}
export function validateCommand(request: CommandRequest): CommandRequest {
  const definition = commands.find(c => c.id === request.commandId)
  if (!definition) throw new Error('未知指令；仅允许注册表中的动作')
  if (Object.entries(request.args).some(([key, value]) => !definition.fields.includes(key) || typeof value !== 'string' || value.length > 128 || /[\r\n\0]/.test(value))) throw new Error('未知参数或参数内容无效')
  for (const key of definition.required) if (!request.args[key]?.trim()) throw new Error(`请填写 ${key}`)
  if (request.args.channel && !['wechat', 'qq'].includes(request.args.channel)) throw new Error('channel 仅支持 wechat / qq')
  if (request.args.kind && !['contact', 'group'].includes(request.args.kind)) throw new Error('kind 仅支持 contact / group')
  return { commandId: definition.id, args: { ...request.args } }
}

export type CommandPhase = 'prepared' | 'applied' | 'uncertain'
export interface CommandReceipt { requestId: string; commandId: string; argsHash: string; channel?: WatchChannel; phase: CommandPhase; createdAt: string; updatedAt: string }
export function validateCommandJournal(value: unknown): CommandReceipt[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 300) throw new Error('指令回执账损坏，已保留原数据；禁止丢弃回执后重放')
  const ids = new Set<string>()
  return value.map(v => {
    if (!v || typeof v !== 'object' || typeof v.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(v.requestId) || ids.has(v.requestId) || !commands.some(c => c.id === v.commandId && c.mutation) || typeof v.argsHash !== 'string' || !/^[a-f0-9]{64}$/.test(v.argsHash) || !['prepared', 'applied', 'uncertain'].includes(v.phase) || !['wechat', 'qq'].includes(v.channel) || typeof v.createdAt !== 'string' || !Number.isFinite(Date.parse(v.createdAt)) || typeof v.updatedAt !== 'string' || !Number.isFinite(Date.parse(v.updatedAt))) throw new Error('指令回执账字段无效，已停止载入；原数据需核对')
    ids.add(v.requestId)
    return { requestId: v.requestId, commandId: v.commandId, argsHash: v.argsHash, channel: v.channel, phase: v.phase, createdAt: v.createdAt, updatedAt: v.updatedAt } as CommandReceipt
  })
}
export interface CommandFeed {
  readConfig(): WatchConfig
  updateConfig(config: WatchConfig): boolean
  poll(): Promise<void>
  events: WatchEvent[]
  snapshot?: { state: string; reason: string }
}
export interface CommandRuntime {
  current(): AppData | undefined
  persist(change: (data: AppData) => AppData): Promise<void>
  feeds: Record<WatchChannel, CommandFeed>
  native: boolean
  creative?(commandId: string, args: Record<string, string>, requestId: string, sceneId: string): Promise<unknown>
}
export interface CommandResult { summary: string; data?: unknown; receipt?: CommandReceipt }
const active = new Set<string>()
export async function executeCommand(input: CommandRequest, runtime: CommandRuntime, requestId: string): Promise<CommandResult> {
  const request = validateCommand(input)
  const definition = commands.find(c => c.id === request.commandId)!
  const data = runtime.current()
  if (!data) throw new Error('工作台未就绪')
  if (definition.id.startsWith('design.')) {
    if (!runtime.native || !runtime.creative) throw new Error('建模操作需要已接入的桌面程序')
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(requestId)) throw new Error('请求标识无效')
    return { summary: definition.id === 'design.submit' ? '已提交建模请求；请按返回的作业标识查询实际进度' : '建模操作结果', data: await runtime.creative(definition.id, request.args, requestId, data.sceneId) }
  }
  const selected = request.args.channel ? [request.args.channel as WatchChannel] : ['wechat', 'qq'] as const
  const channel = request.args.channel as WatchChannel
  const feed = runtime.feeds[channel]
  if (!definition.mutation) {
    switch (definition.id) {
      case 'command.list': return { summary: `${commands.length} 条已注册指令`, data: commands }
      case 'command.history': return { summary: '本地执行元数据（不含参数正文）', data: data.commandJournal || [] }
      case 'work.status': return { summary: '任务当前状态；不等于执行回执', data: data.missions.map(m => ({ id: m.id, title: m.title, status: m.status, sceneId: m.sceneId, sessionId: m.sessionId })) }
      case 'issue.list': return { summary: '未解决问题', data: data.workLedger?.issues.filter(i => i.state === 'open') || [] }
      case 'workspace.diagnose': return { summary: '本地绑定事实；没有调用创建接口', data: { sceneId: data.sceneId, scenes: data.scenes.map(s => ({ id: s.id, directory: s.directory })), bindings: data.sceneSessions || [] } }
      case 'message.connectors': return { summary: '消息接入方式与限制；实际连接状态请在引擎MCP配置核对', data: connectorAdvice }
      case 'message.status': return { summary: '消息渠道状态', data: selected.map(c => ({ channel: c, enabled: runtime.feeds[c].readConfig().enabled, native: runtime.native, rules: runtime.feeds[c].readConfig().rules.length, state: runtime.feeds[c].snapshot?.state || '未检测', reason: runtime.feeds[c].snapshot?.reason || '' })) }
      case 'message.names': return { summary: '仅本地映射，平台账号身份未核实', data: selected.map(c => ({ channel: c, rules: runtime.feeds[c].readConfig().rules })) }
      case 'message.inbox': return { summary: '仅本次内存观察，隔离名单优先', data: selected.map(c => ({ channel: c, events: visibleWatchEvents(runtime.feeds[c].readConfig(), runtime.feeds[c].events) })) }
      case 'message.detect':
        if (!runtime.native) throw new Error('浏览器预览不能检测本地客户端')
        await feed.poll()
        return { summary: '检测请求已结束；是否接通请查看渠道状态，检测不等于消息可读' }
    }
    throw new Error('指令未接线')
  }
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(requestId)) throw new Error('请求标识无效')
  const root = data.portableRoot
  const lock = JSON.stringify([root, requestId])
  if (active.has(lock)) throw new Error('此请求正在执行，请等待回执')
  active.add(lock)
  try {
    const payload = JSON.stringify([root, request.commandId, Object.entries(request.args).sort(([a], [b]) => a.localeCompare(b))])
    const argsHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload)))].map(b => b.toString(16).padStart(2, '0')).join('')
    const old = runtime.current()?.commandJournal?.find(r => r.requestId === requestId)
    if (old) {
      if (old.argsHash !== argsHash || old.commandId !== request.commandId) throw new Error('同一请求标识的内容已改变，请新建请求')
      return { summary: old.phase === 'applied' ? '此请求已应用，没有重复执行' : '原请求结果待核对，没有自动重放', receipt: old }
    }
    const config = feed.readConfig()
    let next = config
    if (definition.id === 'message.start') {
      if (!runtime.native || !nativeWatchConfig(config).rules.length) throw new Error('需要原生客户端及有效、未隔离的关注规则')
      next = { ...config, enabled: true }
    } else if (definition.id === 'message.pause') next = { ...config, enabled: false }
    else if (definition.id === 'message.watch') {
      const name = watchName(request.args.name)
      if (config.rules.some(r => r.name === name || r.aliases?.includes(name))) throw new Error('名称已存在，请核对现有规则')
      next = { ...config, rules: [...config.rules, { name, kind: request.args.kind as 'contact' | 'group', mentionsOnly: request.args.kind === 'group', identityId: crypto.randomUUID() }] }
    } else if (definition.id === 'message.isolate') {
      const name = watchName(request.args.name)
      next = { ...config, isolated: [...config.isolated.filter(r => r.name !== name), { name, reason: 'other' }] }
    } else if (definition.id === 'message.alias.add') next = addWatchAlias(config, request.args.target, request.args.alias, crypto.randomUUID())
    else throw new Error('动作未接线')
    next = parseWatchConfig(next, true)
    nativeWatchConfig(next)
    const at = new Date().toISOString()
    const receipt: CommandReceipt = { requestId, commandId: request.commandId, argsHash, channel, phase: 'prepared', createdAt: at, updatedAt: at }
    await runtime.persist(current => {
      if (current.portableRoot !== root) throw new Error('工作台目录已改变')
      const journal = current.commandJournal || []
      if (journal.some(r => r.requestId === requestId)) throw new Error('请求标识已预留')
      const removable = journal.findIndex(r => r.phase === 'applied')
      if (journal.length >= 300 && removable < 0) throw new Error('回执账已满且含未核对请求，请先核对')
      return { ...current, commandJournal: [...journal.filter((_, i) => journal.length < 300 || i !== removable), receipt] }
    })
    if (runtime.current()?.portableRoot !== root || JSON.stringify(feed.readConfig()) !== JSON.stringify(config)) throw new Error('目录或消息规则已改变，请核对原请求；未应用')
    let phase: CommandPhase = 'uncertain'
    try {
      if (!feed.updateConfig(next)) throw new Error('规则保存失败，未应用')
      phase = 'applied'
    } finally {
      await runtime.persist(current => {
        if (current.portableRoot !== root) throw new Error('工作台目录已改变，结果待核对')
        return { ...current, commandJournal: current.commandJournal?.map(r => r.requestId === requestId ? { ...r, phase, updatedAt: new Date().toISOString() } : r) }
      })
    }
    return { summary: '配置已保存应用；不代表消息已经接通或任务已经完成', receipt: { ...receipt, phase, updatedAt: new Date().toISOString() } }
  } finally { active.delete(lock) }
}
