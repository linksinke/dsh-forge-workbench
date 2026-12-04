import { call } from '../../lib/native'

export async function creativeCommand(commandId: string, args: Record<string, string>, requestId: string, sceneId: string) {
  const action = commandId.slice('design.'.length)
  let input: Record<string, unknown> = args
  if (action === 'submit') {
    const recipe: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(args)) recipe[key] = ['width', 'depth', 'height', 'bevel'].includes(key) ? Number(value) : value
    input = { request: requestId, recipe }
  }
  return call<unknown>('creative_command', { action, input, sceneId })
}
