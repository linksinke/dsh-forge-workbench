export interface GesturePoint { clientX: number; clientY: number; screenX: number; screenY: number }
export interface NodeGesture extends GesturePoint { pointerId: number; button: number; at: number }
export const nodeGesture = (event: GesturePoint & { pointerId: number; button: number }, at: number): NodeGesture => ({ clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY, pointerId: event.pointerId, button: event.button, at })
export function isNodeClick(start: NodeGesture, end: GesturePoint & { pointerId: number; button: number }, moved: boolean, at: number) {
  return !moved && start.pointerId === end.pointerId && start.button === 0 && end.button === 0
    && at - start.at < 650 && at >= start.at
    && Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) <= 4
    && Math.hypot(end.screenX - start.screenX, end.screenY - start.screenY) <= 4
}
