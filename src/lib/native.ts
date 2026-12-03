import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { Bootstrap, EngineStatus } from "@/model";

export const native = isTauri();
export const bootstrap = () => call<Bootstrap>("bootstrap");
export const engineStatus = () => call<EngineStatus>("engine_status");


/**
 * 调用原生侧注册的 Tauri 命令。
 *
 * 非桌面环境下不执行 `invoke`，直接返回带提示信息的拒绝结果，
 * 便于上层统一处理“需要桌面程序”的场景。
 *
 * @typeParam T 命令返回值的类型
 * @param command 原生命令名
 * @param args 命令参数
 * @returns 命令执行结果
 */
export const call = <T>(command: string,args?: Record<string, unknown>,): Promise<T> => {
  if (!native)
    return Promise.reject(new Error("此操作需要打开 DSH Forge 桌面程序"));
  return invoke<T>(command, args);
};


export const rpc = <T = unknown>(method: string,args: Record<string, unknown> = {},) => call<T>("engine_rpc", { method, args });
/**
 * 订阅引擎事件流。
 *
 * 通过 Tauri Channel 建立订阅；事件到达时解析帧结构，
 * 将 `item` 类型帧解包为 `value` 后回调，其他帧按原样传递。
 *
 * @param method 引擎侧订阅方法名
 * @param args 订阅方法参数
 * @param callback 事件到达时的回调，接收解析后的事件数据
 * @returns 取消订阅的清理函数，内部忽略取消请求的失败
 */
export async function subscribe(
  method: string,  args: Record<string, unknown>,
  callback: (event: unknown) => void,
) {
  const channel = new Channel<unknown>();
  channel.onmessage = (event) => {
    const frame = event as { type?: string; value?: unknown };
    callback(frame?.type === "item" ? frame.value : event);
  };
  const id = await call<string>("engine_subscribe", {
    method,
    args,
    onEvent: channel,
  });
  return () => {
    void call("engine_unsubscribe", { subscriptionId: id }).catch(
      () => undefined,
    );
  };
}
