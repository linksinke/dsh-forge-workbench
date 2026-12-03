import type { EngineStatus, WorkNotification } from "../model/index.ts";

export type SavePhase = "loading" | "pending" | "saving" | "saved" | "error";
export interface SessionSnapshot {
  loaded: boolean;
  syncing: boolean;
  lastSync?: number;
  generation?: number;
  error?: string;
}
export interface RuntimeSnapshot {
  sampledAt: number;
  uptimeSeconds: number;
  supported: boolean;
  scope: string;
  cpuPercent: number | null;
  memoryBytes: number | null;
  totalMemoryBytes: number | null;
  logicalCpuCount: number | null;
  processCount: number | null;
  sampledProcessCount: number;
  partial: boolean;
  warning: string | null;
}
export type StatusPanel =
  | "sessions"
  | "running"
  | "storage"
  | "engine"
  | "resources"
  | "more";


/**
 * 汇总会话状态，判断快照是否过期并统计会话总数与运行中数量
 *
 * 以下任一情况视为过期（stale）：快照未加载、引擎未处于运行状态、引擎未连接、
 * 快照存在错误、缺少有效同步时间、当前时间早于上次同步时间、距上次同步超过 12 秒，
 * 或快照代次与引擎代次不一致。过期时不返回计数，避免展示不可信数据。
 *
 * @param sessions 会话列表，仅使用其 running 字段
 * @param snapshot 会话快照，提供 loaded、lastSync、generation、error 等状态
 * @param engine 引擎状态，提供 status、connected、generation
 * @param time 当前时间戳（毫秒），用于判断快照新鲜度
 * @returns 包含 stale 标记，以及 total（会话总数）和 running（运行中会话数）的对象；过期时后两者为 null
 */
export function sessionSummary(sessions: { running: boolean }[],snapshot: SessionSnapshot,engine: EngineStatus,time: number,) {
  const stale =
    !snapshot.loaded ||
    engine.status !== "running" ||
    engine.connected === false ||
    Boolean(snapshot.error) ||
    !snapshot.lastSync ||
    !Number.isFinite(snapshot.lastSync) ||
    time < snapshot.lastSync ||
    time - snapshot.lastSync > 12_000 ||
    (engine.generation !== undefined &&
      snapshot.generation !== engine.generation);
  return {
    stale,
    total: stale ? null : sessions.length,
    running: stale
      ? null
      : sessions.filter((session) => session.running).length,
  };
}


/**
 * 将运行时长格式化为 `HH:MM:SS` 字符串
 *
 * 秒数向下取整后按小时、分钟、秒拆分，各段补齐为两位；小时不做上限截断，
 * 超过 24 小时时继续累加。
 *
 * @param seconds 运行时长（秒）；为 null、undefined、非有限数或负数时视为无效
 * @returns 格式化后的时长字符串，无效输入返回占位符 "—"
 */
export function formatUptime(seconds: number | null | undefined) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.floor(seconds);
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}


/**
 * 将数值格式化为百分比显示文本
 *
 * 输入值按百分数直接展示，不做 0–1 到 0–100 的换算；保留一位小数（四舍五入）
 * 并在末尾追加 "%"。
 *
 * @param value 待格式化的数值；为 null、undefined、非有限数或负数时视为无效
 * @returns 格式化后的百分比字符串，无效输入返回占位符 "—"
 */
export function formatPercent(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) || value < 0
    ? "—"
    : `${Math.round(value * 10) / 10}%`;
}


/**
 * 计算运行时快照中的内存占用百分比
 *
 * 以 memoryBytes 除以 totalMemoryBytes 再乘 100 得到百分比数值（不做四舍五入）。
 * 当快照缺失、内存字节数或总内存字节数不可用、总内存不大于 0、内存字节数为负数，
 * 或计算结果非有限数时返回 null，交由调用方决定展示方式。
 *
 * @param snapshot 运行时资源快照，提供 memoryBytes 与 totalMemoryBytes
 * @returns 内存占用百分比数值；无法计算时返回 null
 */
export function memoryPercent(snapshot?: RuntimeSnapshot) {
  if (
    snapshot?.memoryBytes == null ||
    snapshot.totalMemoryBytes == null ||
    snapshot.totalMemoryBytes <= 0 ||
    snapshot.memoryBytes < 0
  )
    return null;
  const result = (snapshot.memoryBytes / snapshot.totalMemoryBytes) * 100;
  return Number.isFinite(result) ? result : null;
}


/**
 * 将字节数格式化为便于阅读的容量文本
 *
 * 小于 1 GB 时以 MB 展示（保留 1 位小数），大于等于 1 GB 时以 GB 展示（保留 2 位小数）。
 *
 * @param value 字节数；允许为 null 或 undefined
 * @returns 格式化后的容量文本；值为空、非有限数或负数时返回占位符 "—"
 */
export function formatBytes(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value) || value < 0) return "—";
  return value >= 1024 ** 3
    ? `${(value / 1024 ** 3).toFixed(2)} GB`
    : `${(value / 1024 ** 2).toFixed(1)} MB`;
}


/**
 * 计算工作通知的增量，供状态栏提示新完成的任务
 *
 * 以已读通知 ID 集合为基线，合并本次全部通知 ID 得到新的已知集合；
 * 仅当基线存在时，才从基线之外筛选出完成类事件（ended、verified、done）作为新增提示，
 * 首次进入（无基线）时只建立集合、不产生提示，避免历史通知重复弹出。
 *
 * @param seen 上一轮已处理的通知 ID 集合；首次调用时为 undefined
 * @param notifications 当前完整的工作通知列表
 * @returns 新的已知 ID 集合与该轮新增的完成类通知
 */
export function completionUpdates(seen: Set<string> | undefined,notifications: WorkNotification[],) {
  const known = new Set([
    ...(seen || []),
    ...notifications.map((item) => item.id),
  ]);
  const additions = seen
    ? notifications.filter(
        (item) =>
          !seen.has(item.id) &&
          ["ended", "verified", "done"].includes(item.event),
      )
    : [];
  return { known, additions };
}
