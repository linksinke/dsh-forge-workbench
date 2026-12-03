import test from 'node:test'
import assert from 'node:assert/strict'
import { stepWater, stillWater, waterGlow } from '../src/features/mission/neural-water.ts'

test('water responds with inertia and settles back without accumulating camera drift', () => {
  let state = stillWater()
  state = stepWater(state, 1, -.6, 1 / 30)
  assert.ok(state.x > 0 && state.x < .02)
  for (let i = 0; i < 180; i++) state = stepWater(state, 1, -.6, 1 / 30)
  assert.ok(Math.abs(state.x - 1) < .002 && Math.abs(state.y + .6) < .002)
  for (let i = 0; i < 240; i++) state = stepWater(state, 0, 0, 1 / 30)
  assert.ok(Math.hypot(state.x, state.y, state.vx, state.vy) < .0001)
})

test('water stays bounded on pointer spikes and background resume, at different frame rates', () => {
  const sample = (fps: number) => {
    let state = stillWater()
    for (let i = 0; i < fps * 2; i++) state = stepWater(state, 1, -1, 1 / fps)
    return state
  }
  assert.ok(Math.abs(sample(20).x - sample(60).x) < .01)
  let state = sample(30)
  for (let i = 0; i < 100; i++) {
    state = stepWater(state, i % 2 ? 1000 : -1000, 1000, 3600)
    assert.ok(Math.abs(state.x) <= 1.08 && Math.abs(state.y) <= 1.08)
  }
})

test('ready hub lights steadily, real work radiates, stopped and disconnected work stays dark', () => {
  const hub = { kind: 'workspace' as const, activity: 'working' as const, color: '#7ce7ff' }
  const idle = waterGlow(hub, true, false), busy = waterGlow(hub, true, true)
  assert.equal(idle.lit, true); assert.equal(idle.working, false)
  assert.ok(busy.radius > idle.radius * 2 && busy.strength > idle.strength)
  assert.equal(waterGlow({ ...hub, kind: 'session' }, true, false).working, true)
  assert.equal(waterGlow({ ...hub, kind: 'session' }, false, true).lit, false)
  assert.equal(waterGlow({ ...hub, activity: 'idle' }, true, true).lit, false)
})
