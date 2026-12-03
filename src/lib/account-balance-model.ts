export interface BalanceWallet {
  currency: string;
  total: string;
  granted: string;
  toppedUp: string;
}
export interface BalanceAccount {
  id: string;
  provider: string;
  models?: string[];
  balances: BalanceWallet[];
}
export type BalanceResult = {
  provider: "DeepSeek";
  source: "direct" | "plugin";
  checkedAt?: number;
} & (
  | {
      status: "ready";
      available: boolean;
      balances: BalanceWallet[];
      accounts?: BalanceAccount[];
    }
  | { status: "error" | "not-configured"; code: string; message: string }
);
export interface BalanceApi {
  available: boolean;
  read: (force: boolean) => Promise<BalanceResult>;
}


/**
 * 将余额金额格式化为带币种符号的展示文本。
 *
 * 仅接受十进制数字字符串，原样保留服务商返回的小数精度；
 * 非法或未知金额返回 “—”，不显示成 0。
 *
 * @param value 服务商返回的金额字符串，需为十进制数字（可含负号与小数）
 * @param currency ISO 4217 币种代码，CNY/USD 使用 ¥/$ 符号，其余按「代码 金额」展示
 * @returns 格式化后的金额文本；输入不合法时返回 “—”
 */
export function balanceAmount(value: string, currency: string) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return "—";
  return `${currency === "CNY" ? "¥" : currency === "USD" ? "$" : currency + " "}${value}`;
}


/**
 * 判断钱包余额是否处于低位。
 *
 * 按币种采用不同阈值：CNY 总额 ≤ 5、USD 总额 ≤ 1（负数余额同样判低）；
 * 其他币种一律视为不低位。total 非数字时按 NaN 比较，结果为 false。
 *
 * @param wallet 服务商返回的钱包余额，total 为十进制金额字符串
 * @returns 总额小于或等于对应币种阈值时返回 true，否则返回 false
 */
export function balanceIsLow(wallet: BalanceWallet) {
  return (
    (wallet.currency === "CNY" && Number(wallet.total) <= 5) ||
    (wallet.currency === "USD" && Number(wallet.total) <= 1)
  );
}


/**
 * 使用 BigInt 按十进制定点方式精确累加金额字符串，避免浮点误差。
 *
 * @param values 金额字符串数组，每项需匹配 `-?\d+(?:\.\d+)?`
 * @returns 累加结果字符串：按最大小数位对齐后求和，并去掉小数末尾多余的 0；任一项格式非法时返回 "—"
 */
function sumDecimals(values: string[]) {
  const parsed = values.map((value) => {
    if (!/^-?\d+(?:\.\d+)?$/.test(value)) return undefined;
    const negative = value.startsWith("-");
    const [whole, fraction = ""] = value.replace("-", "").split(".");
    return {
      amount: BigInt(`${negative ? "-" : ""}${whole}${fraction}`),
      scale: fraction.length,
    };
  });
  if (parsed.some((value) => !value)) return "—";
  const scale = Math.max(0, ...parsed.map((value) => value!.scale));
  const total = parsed.reduce(
    (sum, value) => sum + value!.amount * 10n ** BigInt(scale - value!.scale),
    0n,
  );
  const negative = total < 0n;
  const digits = (negative ? -total : total)
    .toString()
    .padStart(scale + 1, "0");
  if (!scale) return `${negative ? "-" : ""}${digits}`;
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return `${negative ? "-" : ""}${digits.slice(0, -scale)}${fraction ? `.${fraction}` : ""}`;
}



/**
 * 合并多账户余额，按币种汇总为展示用的钱包列表。
 *
 * 多模型可共享同一账户，因此先按 `provider:id` 去重；结果未携带 accounts 时，
 * 退回使用顶层 balances 作为唯一钱包。随后过滤掉非三位大写字母的币种，
 * 只合并相同币种，不做任何隐含汇率换算。各金额按十进制定点方式精确累加，
 * 返回结果按币种代码升序排列。
 *
 * @param value 状态为 ready 的余额结果，含默认钱包及可选的多账户列表
 * @returns 按币种汇总的钱包数组，每项含币种与总额、赠送额、充值额
 */
export function mergedBalanceWallets(value: Extract<BalanceResult, { status: "ready" }>,) {
  const accounts = value.accounts?.length
    ? [
        ...new Map(
          value.accounts.map((account) => [
            `${account.provider}:${account.id}`,
            account,
          ]),
        ).values(),
      ]
    : [{ id: "current", provider: value.provider, balances: value.balances }];
  const currencies = new Map<string, BalanceWallet[]>();
  for (const wallet of accounts.flatMap((account) => account.balances)) {
    if (!/^[A-Z]{3}$/.test(wallet.currency)) continue;
    currencies.set(wallet.currency, [
      ...(currencies.get(wallet.currency) || []),
      wallet,
    ]);
  }
  return [...currencies.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, wallets]) => ({
      currency,
      total: sumDecimals(wallets.map((wallet) => wallet.total)),
      granted: sumDecimals(wallets.map((wallet) => wallet.granted)),
      toppedUp: sumDecimals(wallets.map((wallet) => wallet.toppedUp)),
    }));
}


/**
 * 将金额字符串格式化为紧凑的金额展示文本。
 *
 * 非数字输入统一显示为占位符 `—`；CNY 与 USD 使用中文区域货币格式，
 * 其余币种统一输出 `币种 金额` 形式。
 *
 * @param value 金额字符串，需为可解析的十进制数字
 * @param currency 三位币种代码，如 `CNY`、`USD`
 * @returns 格式化后的金额文本；无法解析数字时为原始格式化结果或占位符
 */
export function compactBalanceAmount(value: string, currency: string) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return "—";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return balanceAmount(value, currency);
  if (currency === "CNY" || currency === "USD") {
    return new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  }
  return `${currency} ${amount.toFixed(2)}`;
}


/**
 * 将钱包列表的总额拼接为单行摘要文本。
 *
 * 逐个钱包使用 `compactBalanceAmount` 格式化总额，再以 ` + ` 连接；
 * 不做币种合并或换算，多币种各自展示。
 *
 * @param wallets 待展示的钱包数组，每项含币种与总额字符串
 * @returns 以 ` + ` 连接的金额摘要；钱包为空时返回 “—”
 */
export function balanceSummaryLabel(wallets: BalanceWallet[]) {
  return wallets.length
    ? wallets
        .map((wallet) => compactBalanceAmount(wallet.total, wallet.currency))
        .join(" + ")
    : "—";
}
