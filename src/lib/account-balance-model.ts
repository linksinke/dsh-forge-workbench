export interface BalanceWallet { currency: string; total: string; granted: string; toppedUp: string }
export interface BalanceAccount { id: string; provider: string; models?: string[]; balances: BalanceWallet[] }
export type BalanceResult = {
  provider: 'DeepSeek'; source: 'direct' | 'plugin'; checkedAt?: number
} & ({ status: 'ready'; available: boolean; balances: BalanceWallet[]; accounts?: BalanceAccount[] } | { status: 'error' | 'not-configured'; code: string; message: string })
export interface BalanceApi { available: boolean; read: (force: boolean) => Promise<BalanceResult> }

/** 保留服务商返回的小数精度；未知不显示成0。 */
export function balanceAmount(value: string, currency: string) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return '—'
  return `${currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : currency + ' '}${value}`
}
export function balanceIsLow(wallet: BalanceWallet) {
  return wallet.currency === 'CNY' && Number(wallet.total) <= 5 || wallet.currency === 'USD' && Number(wallet.total) <= 1
}

function sumDecimals(values: string[]) {
  const parsed = values.map(value => {
    if (!/^-?\d+(?:\.\d+)?$/.test(value)) return undefined
    const negative = value.startsWith('-')
    const [whole, fraction = ''] = value.replace('-', '').split('.')
    return { amount: BigInt(`${negative ? '-' : ''}${whole}${fraction}`), scale: fraction.length }
  })
  if (parsed.some(value => !value)) return '—'
  const scale = Math.max(0, ...parsed.map(value => value!.scale))
  const total = parsed.reduce((sum, value) => sum + value!.amount * 10n ** BigInt(scale - value!.scale), 0n)
  const negative = total < 0n
  const digits = (negative ? -total : total).toString().padStart(scale + 1, '0')
  if (!scale) return `${negative ? '-' : ''}${digits}`
  const fraction = digits.slice(-scale).replace(/0+$/, '')
  return `${negative ? '-' : ''}${digits.slice(0, -scale)}${fraction ? `.${fraction}` : ''}`
}

/** 多模型可共享同一账户；按账户去重后只合并相同币种，不做隐含汇率换算。 */
export function mergedBalanceWallets(value: Extract<BalanceResult, { status: 'ready' }>) {
  const accounts = value.accounts?.length
    ? [...new Map(value.accounts.map(account => [`${account.provider}:${account.id}`, account])).values()]
    : [{ id: 'current', provider: value.provider, balances: value.balances }]
  const currencies = new Map<string, BalanceWallet[]>()
  for (const wallet of accounts.flatMap(account => account.balances)) {
    if (!/^[A-Z]{3}$/.test(wallet.currency)) continue
    currencies.set(wallet.currency, [...(currencies.get(wallet.currency) || []), wallet])
  }
  return [...currencies.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([currency, wallets]) => ({
    currency,
    total: sumDecimals(wallets.map(wallet => wallet.total)),
    granted: sumDecimals(wallets.map(wallet => wallet.granted)),
    toppedUp: sumDecimals(wallets.map(wallet => wallet.toppedUp)),
  }))
}

export function compactBalanceAmount(value: string, currency: string) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return '—'
  const amount = Number(value)
  if (!Number.isFinite(amount)) return balanceAmount(value, currency)
  if (currency === 'CNY' || currency === 'USD') {
    return new Intl.NumberFormat('zh-CN', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount)
  }
  return `${currency} ${amount.toFixed(2)}`
}

export function balanceSummaryLabel(wallets: BalanceWallet[]) {
  return wallets.length ? wallets.map(wallet => compactBalanceAmount(wallet.total, wallet.currency)).join(' + ') : '—'
}
