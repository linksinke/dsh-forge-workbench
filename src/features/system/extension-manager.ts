import type { EngineRpc } from '../mission/scene-sessions.ts'
import { serializeFactoryRegistration } from '../engine-presets/factory-presets.ts'

export type ExtensionKind = 'plugin' | 'skill' | 'mcp'
export interface ExtensionInspection {
  id: string; kind: ExtensionKind; name: string; version: string; rawSkill: boolean; license?: string
  dependencies: string[]; lockfiles: string[]; dependencyState: string; sha256: string
  files: { path: string; bytes: number; sha256: string }[]; fileCount: number; bytes: number; directory: string
}
export interface VaultVersion {
  id: string; revision: string; kind: ExtensionKind; name: string; version: string; sha256: string
  sourceDirectory: string; packageDirectory: string; createdAt: string; note?: string; dependencyState: string
}
export interface ExtensionCandidate { id: string; requestId: string; baseRevision: string; version: string; directory: string; note?: string; createdAt: string }
export interface ExtensionOperation {
  requestId: string; id: string; revision: string; operation: string; profile: string
  outcome?: 'succeeded' | 'failed' | 'uncertain'; previousRevision?: string; previousEnabled?: boolean
  officialReceipt?: { id?: string; name?: string; version?: string; enabled?: boolean; status?: string; errorCode?: string }
}
export interface ExtensionVersionView extends VaultVersion {
  installed: boolean; selected: boolean; enabled?: boolean; runtimeActive?: boolean; pendingRestart: boolean; conflict?: string
}
export interface ExtensionRoots { sources: string; installed: string; upgrades: string; state: string }
export interface ExtensionSnapshot {
  roots: ExtensionRoots; versions: ExtensionVersionView[]; candidates: ExtensionCandidate[]; pendingOperations: ExtensionOperation[]
  runtimeAvailable: boolean; runtimeError?: string; conflicts: string[]
  mcp: { name: string; enabled: boolean; connected?: boolean }[]; factory: { id: string; name: string; version: string }[]
}
export interface VaultSnapshot {
  schemaVersion: 1; roots: ExtensionRoots; versions: VaultVersion[]; candidates: ExtensionCandidate[]
  installRecords: ExtensionOperation[]; pendingOperations: ExtensionOperation[]; lock?: unknown; factory: ExtensionSnapshot['factory']
}
export type VaultCall = <T>(action: string, input?: Record<string, unknown>) => Promise<T>
export interface ExtensionManager {
  refresh(running: boolean): Promise<ExtensionSnapshot>
  inspect(directory: string, kind: ExtensionKind): Promise<ExtensionInspection>
  importSource(directory: string, kind: ExtensionKind, note?: string, expectedSha256?: string): Promise<VaultVersion>
  install(id: string, revision: string): Promise<void>
  activate(id: string, revision: string): Promise<void>
  setEnabled(id: string, revision: string, enabled: boolean): Promise<void>
  candidate(id: string, revision: string, version: string, note?: string): Promise<ExtensionCandidate>
  forkFactory(bundleId: string): Promise<VaultVersion>
  setMcpEnabled(name: string, enabled: boolean): Promise<void>
  reconcile(requestId: string): Promise<void>
  openPath(path: string): Promise<void>
}
export interface ManagedMcp { name: string; configured: boolean; status: { state: string } }
export interface ConnectorState { available: boolean; revision?: string; servers?: { id: string; name: string; enabled: boolean }[] }
export interface ExtensionManagerDeps {
  vault: VaultCall; rpc: EngineRpc; uid: () => string; openPath: (path: string) => Promise<void>
  epoch?: () => Promise<string>; readMcp?: () => Promise<ManagedMcp[] | undefined>; readConnectors?: () => Promise<ConnectorState | undefined>
}
export interface BundleView {
  name: string; version?: string; installed: boolean; enabled: boolean; source?: string; removable: boolean
  error?: { code: string }; rows: { entryId?: string; rowId: string; moduleName: string }[]
}
interface RuntimePlugin { entryId: string | null; moduleName: string; enabled: boolean | 'conditional'; fiberPhase: string | null }
interface ChangeResult { application: 'applied' | 'restart-required' | 'failed' | 'overridden' | 'cancelled'; error?: { code: string }; version?: string; enabled?: boolean; bundle?: string; pendingBuilds?: string[] }
interface SettingsView { writable: boolean; namespaces: { ns: string; revision: number; value: { servers?: Record<string, { enabled?: boolean }> } }[] }
const normalized = (value: string) => { const path = value.replace(/^(?:link:|file:)/, '').replaceAll('\\', '/').replace(/\/+$/, ''); return /^(?:[a-z]:\/|\/\/)/i.test(path) ? path.toLowerCase() : path }
export const bundleMatchesVersion = (bundle: BundleView | undefined, version: VaultVersion) => Boolean(bundle?.installed && bundle.name === version.name && bundle.version === version.version && bundle.source && normalized(bundle.source) === normalized(version.packageDirectory))
const requireApplied = (result: ChangeResult) => {
  if (!result || !['applied', 'restart-required'].includes(result.application)) throw new DefiniteFailure(result?.error?.code || result?.application || 'INVALID_RECEIPT')
  return result
}
class DefiniteFailure extends Error {}

/** Vault ownership and official profile observations remain independent. No profile files are edited here. */
export function createExtensionManager(deps: ExtensionManagerDeps): ExtensionManager {
  const readVault = () => deps.vault<VaultSnapshot>('list')
  const epoch = () => deps.epoch ? deps.epoch() : Promise.resolve('unobserved-engine')
  const versionIn = (snapshot: VaultSnapshot, id: string, revision: string) => {
    const item = snapshot.versions.find(version => version.id === id && version.revision === revision)
    if (!item) throw Error('所选扩展版本已不存在，请刷新目录')
    return item
  }
  const noActiveWork = async () => {
    const sessions = await deps.rpc<{ items: { running: boolean }[] }>('session/list', { _request: {} })
    if (!Array.isArray(sessions.items) || sessions.items.some(item => item.running)) throw Error('还有运行中的任务，请待任务空闲后切换或停用扩展')
  }
  const verifySnapshot = async (version: VaultVersion) => {
    const result = await deps.vault<ExtensionInspection>('inspect', { directory: version.packageDirectory, kind: version.kind })
    if (result.name !== version.name || result.version !== version.version || result.sha256 !== version.sha256) throw Error('版本包已被外部修改，禁止使用旧摘要安装；请重新导入为新版本')
  }
  const observe = async () => {
    const [bundles, plugins] = await Promise.all([
      deps.rpc<BundleView[]>('pluginManager/listBundles', {}), deps.rpc<RuntimePlugin[]>('pluginManager/listPlugins', {}),
    ])
    if (!Array.isArray(bundles) || !Array.isArray(plugins)) throw Error('官方扩展状态回执无效')
    return { bundles, plugins }
  }
  const refresh = async (running: boolean): Promise<ExtensionSnapshot> => {
    const vault = await readVault(), conflicts: string[] = []
    let runtime: Awaited<ReturnType<typeof observe>> | undefined, engineId: string | undefined, runtimeError: string | undefined
    const mcp: ExtensionSnapshot['mcp'] = []
    if (running) {
      try { runtime = await observe(); engineId = await epoch() } catch { runtimeError = '官方引擎状态未能完整读取，安装与运行版本尚未核对' }
      const results = await Promise.allSettled([
        deps.rpc<SettingsView>('settings/describe', {}), deps.readMcp?.() || Promise.resolve(undefined), deps.readConnectors?.() || Promise.resolve(undefined),
      ])
      const settings = results[0].status === 'fulfilled' ? results[0].value as SettingsView : undefined
      const streams = results[1].status === 'fulfilled' ? results[1].value as ManagedMcp[] | undefined : undefined
      const connectors = results[2].status === 'fulfilled' ? results[2].value as ConnectorState | undefined : undefined
      for (const [name, value] of Object.entries(settings?.namespaces.find(ns => ns.ns === 'mcp-manager')?.value.servers || {})) mcp.push({ name, enabled: value.enabled !== false, connected: streams?.find(item => item.name === name)?.status.state === 'connected' ? true : streams?.some(item => item.name === name) ? false : undefined })
      for (const server of connectors?.available ? connectors.servers || [] : []) if (!mcp.some(item => item.name === server.name)) mcp.push({ name: server.name, enabled: server.enabled, connected: streams?.find(item => item.name === server.name)?.status.state === 'connected' ? true : undefined })
    }
    const versions = vault.versions.map((version): ExtensionVersionView => {
      const sameName = runtime?.bundles.filter(bundle => bundle.name === version.name && bundle.installed) || []
      const bundle = sameName[0], matched = bundleMatchesVersion(bundle, version)
      const record = vault.installRecords.slice().reverse().find(item => item.id === version.id && item.revision === version.revision && item.outcome === 'succeeded')
      const pendingRestart = matched && record?.officialReceipt?.status === 'restart-required' && (!engineId || !record.officialReceipt.id || record.officialReceipt.id === engineId)
      const live = matched ? bundle?.rows.map(row => runtime?.plugins.find(plugin => plugin.entryId === row.entryId)).filter((row): row is RuntimePlugin => Boolean(row)) || [] : []
      const runtimeActive = matched && bundle?.enabled && !pendingRestart && live.length && live.length === bundle.rows.length ? live.every(row => row.enabled === true && row.fiberPhase === 'active') : undefined
      const conflict = sameName.length > 1 ? '官方引擎返回多个同名安装，已停止自动切换' : bundle?.error?.code ? `官方状态：${bundle.error.code}` : undefined
      if (conflict && !conflicts.includes(`${version.name}: ${conflict}`)) conflicts.push(`${version.name}: ${conflict}`)
      return { ...version, installed: matched, selected: matched, enabled: matched ? bundle?.enabled : undefined, runtimeActive, pendingRestart: Boolean(pendingRestart), conflict }
    })
    return { roots: vault.roots, versions, candidates: vault.candidates, pendingOperations: vault.pendingOperations, runtimeAvailable: Boolean(runtime), runtimeError, conflicts, mcp, factory: vault.factory }
  }
  const finish = async (requestId: string, outcome: ExtensionOperation['outcome'], version: VaultVersion, status: string, engineId: string, enabled?: boolean, errorCode?: string) => {
    await deps.vault('install-finish', { requestId, outcome, officialReceipt: { id: engineId, name: version.name, version: version.version, status, ...(enabled === undefined ? {} : { enabled }), ...(errorCode ? { errorCode } : {}) } })
  }
  const change = (id: string, revision: string, operation: 'install' | 'activate' | 'disable') => serializeFactoryRegistration(async () => {
    const vault = await readVault(), version = versionIn(vault, id, revision)
    if (vault.pendingOperations.some(item => item.id === id)) throw Error('该扩展还有未确认的操作，请先核对原回执')
    await verifySnapshot(version)
    const before = await observe(), candidates = before.bundles.filter(bundle => bundle.name === version.name && bundle.installed)
    if (candidates.length > 1) throw Error('同名扩展状态冲突，请在官方管理器核对')
    const current = candidates[0], matched = bundleMatchesVersion(current, version)
    if (operation === 'install' && current && !matched) throw Error('已有同名版本安装；新版本已归档。请使用“启用此版本”进行受控切换，旧版保持原状态')
    if (operation === 'disable' && !matched) throw Error('此版本不是当前安装版本，未停用其他版本')
    if (operation !== 'install') await noActiveWork()
    const previous = current && vault.versions.find(item => bundleMatchesVersion(current, item))
    if (current && !matched && (!current.removable || !previous && !vault.factory.some(item => item.name === current.name))) throw Error('当前同名包尚未纳入版本库或不可移除；请先归档其来源，保留可恢复版本')
    if (previous) await verifySnapshot(previous)
    const requestId = deps.uid(), engineId = await epoch()
    await deps.vault('install-begin', { requestId, id, revision, profile: vault.roots.state, operation, ...(previous ? { previousRevision: previous.revision } : {}), ...(current ? { previousEnabled: current.enabled, ...(current.source ? { previousSpec: current.source } : {}) } : {}) })
    let result: ChangeResult | undefined, removed = false
    try {
      if (matched) {
        if (operation === 'install') { await finish(requestId, 'succeeded', version, 'applied', engineId, current.enabled); return }
        result = requireApplied(await deps.rpc<ChangeResult>('pluginManager/setBundleEnabled', { name: version.name, enabled: operation === 'activate' }))
      } else {
        if (current) {
          const disabled = requireApplied(await deps.rpc<ChangeResult>('pluginManager/setBundleEnabled', { name: current.name, enabled: false }))
          if (disabled.application !== 'applied') throw Error('旧版停用尚待重启，未继续替换包')
          const stopped = await observe()
          if (stopped.bundles.some(bundle => bundle.name === current.name && bundle.enabled) || current.rows.some(row => stopped.plugins.some(plugin => plugin.entryId === row.entryId && ['active', 'loading', 'unloading'].includes(plugin.fiberPhase || '')))) throw Error('旧版尚未确认停止，未安装另一版本')
          const removal = requireApplied(await deps.rpc<ChangeResult>('pluginManager/removeBundle', { name: current.name }))
          if (removal.application !== 'applied') throw Error('旧版移除尚待重启，未继续安装')
          removed = true
        }
        result = requireApplied(await deps.rpc<ChangeResult>('pluginManager/installBundle', { spec: `link:${version.packageDirectory}`, options: { enabled: false, saveExact: true, requestId, expected: { name: version.name, version: version.version } } }))
        if (result.application === 'applied' && operation === 'activate') result = requireApplied(await deps.rpc<ChangeResult>('pluginManager/setBundleEnabled', { name: version.name, enabled: true }))
      }
      const after = await observe(), observed = after.bundles.find(bundle => bundleMatchesVersion(bundle, version))
      if (!observed || result.application === 'applied' && operation !== 'install' && observed.enabled !== (operation === 'activate')) throw Error('实际版本或开关尚未核对，保留原操作标识')
      await finish(requestId, 'succeeded', version, result.application, engineId, observed.enabled)
    } catch (error) {
      // Only a definitive failed install can trigger restoration. A lost reply may already have applied.
      if (error instanceof DefiniteFailure && removed && current?.source) {
        try {
          const state = await observe()
          if (!state.bundles.some(bundle => bundle.name === current.name && bundle.installed)) {
            const restored = requireApplied(await deps.rpc<ChangeResult>('pluginManager/installBundle', { spec: current.source, options: { enabled: current.enabled, saveExact: true, requestId: `${requestId}-restore`, expected: { name: current.name, version: current.version! } } }))
            if (restored.application === 'applied') { await finish(requestId, 'failed', version, 'rolled-back', engineId, current.enabled, 'INSTALL_FAILED_RESTORED'); throw new RestoredFailure('新版本安装失败，已恢复上一版本；失败记录保留') }
          }
        } catch (restoreError) { if (restoreError instanceof RestoredFailure) throw restoreError }
      }
      await finish(requestId, 'uncertain', version, 'uncertain', engineId, undefined, error instanceof DefiniteFailure ? error.message.slice(0, 120) : 'RESULT_UNCONFIRMED')
      throw Error('扩展变更未完成或回执待确认。请核对原操作；程序未重试未知安装，也未自动批准包脚本')
    }
  })
  return {
    refresh,
    inspect: (directory, kind) => deps.vault('inspect', { directory, kind }),
    importSource: async (directory, kind, note, expectedSha256) => {
      const inspection = await deps.vault<ExtensionInspection>('inspect', { directory, kind }), requestId = deps.uid()
      if (expectedSha256 && inspection.sha256 !== expectedSha256) throw Error('检查后来源已变化，请重新检查再导入')
      return deps.vault<VaultVersion>(inspection.rawSkill ? 'wrap-skill' : 'import', { requestId, directory, expectedSha256: inspection.sha256, ...(inspection.rawSkill ? {} : { kind }), ...(note ? { note } : {}) })
    },
    install: (id, revision) => change(id, revision, 'install'), activate: (id, revision) => change(id, revision, 'activate'),
    setEnabled: (id, revision, enabled) => change(id, revision, enabled ? 'activate' : 'disable'),
    candidate: (id, baseRevision, version, note) => deps.vault('candidate', { requestId: deps.uid(), id, baseRevision, version, ...(note ? { note } : {}) }),
    forkFactory: bundleId => deps.vault('fork', { requestId: deps.uid(), bundleId }),
    setMcpEnabled: (name, enabled) => serializeFactoryRegistration(async () => {
      await noActiveWork()
      const settings = await deps.rpc<SettingsView>('settings/describe', {}), ns = settings.namespaces.find(item => item.ns === 'mcp-manager')
      if (ns && Object.hasOwn(ns.value.servers || {}, name)) {
        if (!settings.writable) throw Error('MCP 配置当前不可写')
        await deps.rpc('settings/mutate', { ns: ns.ns, expectedRevision: ns.revision, ops: [{ op: 'set', path: ['servers', name, 'enabled'], value: enabled }] })
        return
      }
      const connectors = await deps.readConnectors?.(), matches = connectors?.servers?.filter(item => item.name === name) || []
      if (!connectors?.available || !connectors.revision || matches.length !== 1) throw Error('此MCP尚无唯一可管理配置，请在官方管理器核对；未写入无效开关')
      await deps.rpc('connectors/setServerEnabled', { id: matches[0].id, enabled, revision: connectors.revision })
    }),
    reconcile: requestId => serializeFactoryRegistration(async () => {
      const vault = await readVault(), operation = vault.installRecords.find(item => item.requestId === requestId)
      if (!operation || operation.outcome && operation.outcome !== 'uncertain') throw Error('此操作不处于待确认状态')
      const version = versionIn(vault, operation.id, operation.revision), waiting = await deps.rpc<ChangeResult | null>('pluginManager/waitForInstall', { requestId })
      const state = await observe(), current = state.bundles.find(bundle => bundleMatchesVersion(bundle, version))
      if (current && (operation.operation === 'install' || current.enabled === (operation.operation !== 'disable'))) {
        await finish(requestId, 'succeeded', version, waiting?.application === 'restart-required' ? 'restart-required' : 'applied', await epoch(), current.enabled); return
      }
      throw Error('尚无足够证据确认目标版本生效；原请求和候选已保留，不会因空回执重复安装')
    }),
    openPath: deps.openPath,
  }
}
class RestoredFailure extends Error {}
