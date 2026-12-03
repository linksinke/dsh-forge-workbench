import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMeteorEvent, buildStarField, nextMeteor, selectSpaceQuality, workingPulse } from '../src/features/mission/neural-celestial.ts'

test('星海使用固定种子复现，并保持近中远层的数量、距离与尺寸差异', () => {
  const profile = selectSpaceQuality(40, 1200, 2)
  const first = buildStarField(20261203, profile)
  assert.deepEqual(first, buildStarField(20261203, profile))
  assert.equal(first.length, profile.starCounts.reduce((sum, count) => sum + count, 0))
  const layers = ['near', 'middle', 'far'] as const
  const means = layers.map(layer => {
    const values = first.filter(star => star.layer === layer)
    return {
      depth: values.reduce((sum, star) => sum + Math.hypot(star.x, star.y, star.z), 0) / values.length,
      size: values.reduce((sum, star) => sum + star.size, 0) / values.length,
    }
  })
  assert.ok(means[0].depth < means[1].depth && means[1].depth < means[2].depth)
  assert.ok(means[0].size > means[1].size && means[1].size > means[2].size)
})

test('160节点和窄栏进入节能档，高画质DPR也保持有界', () => {
  assert.equal(selectSpaceQuality(160, 1200, 2).name, 'eco')
  assert.equal(selectSpaceQuality(40, 470, 2).name, 'eco')
  assert.equal(selectSpaceQuality(40, 1200, 3).pixelRatio, 1.5)
})

test('工作呼吸周期低频且谷值不熄灭，减少动态时固定为稳定亮态', () => {
  const samples = Array.from({ length: 80 }, (_, index) => workingPulse('scene:learning', index * 50))
  assert.ok(samples.every(sample => sample.periodMs >= 1800 && sample.periodMs <= 2800))
  assert.ok(Math.min(...samples.map(sample => sample.intensity)) >= .7)
  assert.ok(Math.max(...samples.map(sample => sample.intensity)) <= 1)
  assert.deepEqual(workingPulse('scene:learning', 0, true), workingPulse('scene:learning', 9000, true))
})

test('流星调度以分钟计，单颗与流星雨容量和时长受限', () => {
  const schedule = nextMeteor(18, 1000)
  assert.ok(schedule.nextAt >= 121_000 && schedule.nextAt <= 301_000)
  const single = buildMeteorEvent(19, 'single', 0)
  const shower = buildMeteorEvent(20, 'shower', 0)
  assert.equal(single.tracks.length, 1)
  assert.ok(single.durationMs >= 650 && single.durationMs <= 1350)
  assert.ok(shower.tracks.length >= 8 && shower.tracks.length <= 12)
  assert.ok(shower.durationMs >= 6000 && shower.durationMs <= 12000)
  assert.ok(shower.tracks.every(track => track.delayMs + track.durationMs <= shower.durationMs))
})
