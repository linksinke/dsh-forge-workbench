export interface EngineUiSelection { owner: string; scope: string; sessionId: string }
/** Only the visible workbench owner consumes its native selection notifications. */
export function ownedSession(payload: unknown, owner: string, scope: string, active: boolean): string | undefined {
  if (!active || !payload || typeof payload !== 'object') return
  const value = payload as Partial<EngineUiSelection>
  if (value.owner !== owner || value.scope !== scope || typeof value.sessionId !== 'string' || !value.sessionId || value.sessionId.length > 256 || /[\u0000-\u001f\u007f]/.test(value.sessionId)) return
  return value.sessionId
}
