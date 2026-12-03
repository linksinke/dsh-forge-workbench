import { ExternalLink, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import type { AccountBalanceState } from '@/hooks/useAccountBalance'
import { balanceAmount, balanceIsLow, mergedBalanceWallets } from '@/lib/account-balance-model'
import { call, native } from '@/lib/native'

export function AccountUsage({ balance, onShowUsage, onSettings }: { balance: AccountBalanceState; onShowUsage: () => void; onSettings: () => void }) {
  const [openError, setOpenError] = useState('')
  const value = balance.result?.status === 'ready' ? balance.result : balance.lastGood
  const wallets = value ? mergedBalanceWallets(value) : []
  const stale = balance.result?.status === 'error' || Boolean(value && Date.now() - (value.checkedAt || 0) > 90_000)
  return <section className="account-usage" aria-label="模型用量与账户余额">
    <div className="account-usage-heading"><h3>模型账户余额汇总</h3><button aria-label="刷新账户余额" title="重新查询余额" disabled={!balance.available || balance.loading} onClick={balance.refresh}><RefreshCw size={13} className={balance.loading ? 'spin' : ''} />{balance.loading ? '查询中' : '刷新'}</button></div>
    {!balance.available ? <p>桌面程序可查询当前引擎配置的 DeepSeek API 账户余额。</p> : <>
      {balance.loading && !value && <p role="status">正在查询服务商余额…</p>}
      {balance.result && balance.result.status !== 'ready' && <p className="footer-warning" role="status">{balance.result.message}{value ? '；以下为上次成功查询的余额。' : ''}</p>}
      {value && <>
        <dl>{wallets.map(wallet => <div className="account-wallet" key={wallet.currency}>
          <div className="footer-detail-row"><dt>汇总余量 · {wallet.currency}</dt><dd className={!value.available || balanceIsLow(wallet) ? 'footer-warning' : ''}>{balanceAmount(wallet.total, wallet.currency)}{balanceIsLow(wallet) && ' · 余额较低'}</dd></div>
          <div className="footer-detail-row"><dt>赠金余额</dt><dd>{balanceAmount(wallet.granted, wallet.currency)}</dd></div>
          <div className="footer-detail-row"><dt>充值余额</dt><dd>{balanceAmount(wallet.toppedUp, wallet.currency)}</dd></div>
        </div>)}</dl>
        <p className={stale || !value.available ? 'footer-warning' : ''}>{!value.available && '账户当前不可用 · '}{stale && '上次数据 · '}更新于 {value.checkedAt ? new Date(value.checkedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '—'}</p>
      </>}
    </>}
    <p>同一账户下的多个模型共用账户余量，不重复相加；多个账户按币种合并，不同币种不做汇率换算。当前可直接查询 DeepSeek 配置，其他服务商以其开放能力为准。</p>
    <div className="footer-panel-actions"><button onClick={onSettings}>模型设置</button><button onClick={onShowUsage}>查看模型用量</button><a href="https://platform.deepseek.com/usage" target="_blank" rel="noreferrer" onClick={event => { if (native) { event.preventDefault(); setOpenError(''); void call('open_account_usage').catch(() => setOpenError('无法打开开放平台用量页面，请稍后重试')) } }}>开放平台用量<ExternalLink size={12} /></a></div>
    {openError && <p className="footer-warning" role="status">{openError}</p>}
  </section>
}
