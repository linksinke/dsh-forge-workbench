export type SpaceQuality = 'eco' | 'balanced' | 'high'
export type StarLayer = 'near' | 'middle' | 'far'
export type MeteorKind = 'single' | 'shower'

export interface SpaceQualityProfile {
  name: SpaceQuality
  pixelRatio: number
  starCounts: [number, number, number]
}

export interface CelestialStar {
  layer: StarLayer
  x: number
  y: number
  z: number
  size: number
  brightness: number
  temperature: 0 | 1 | 2
  phase: number
  twinkle: number
}

export interface WorkingPulse {
  intensity: number
  radius: number
  periodMs: number
}

export interface MeteorTrack {
  delayMs: number
  durationMs: number
  startX: number
  startY: number
  depth: number
  deltaX: number
  deltaY: number
  length: number
  brightness: number
}

export interface MeteorEvent {
  kind: MeteorKind
  startedAt: number
  durationMs: number
  tracks: MeteorTrack[]
}

const layerNames: StarLayer[] = ['near', 'middle', 'far']
const layerRanges = [
  { depth: [620, 1250], size: [1.8, 4.4], brightness: [.55, .98] },
  { depth: [1150, 2350], size: [1.05, 2.8], brightness: [.38, .82] },
  { depth: [2200, 5200], size: [.65, 1.7], brightness: [.2, .62] },
] as const

export function celestialSeed(value: string | number): number {
  const text = String(value)
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function randomSource(seed: number) {
  let state = seed >>> 0
  return () => {
    state += 0x6d2b79f5
    let value = state
    value = Math.imul(value ^ value >>> 15, value | 1)
    value ^= value + Math.imul(value ^ value >>> 7, value | 61)
    return ((value ^ value >>> 14) >>> 0) / 4294967296
  }
}

export function selectSpaceQuality(nodeCount: number, width: number, deviceRatio: number): SpaceQualityProfile {
  const name: SpaceQuality = nodeCount > 120 || width < 520 ? 'eco' : nodeCount > 60 ? 'balanced' : 'high'
  const maxRatio = name === 'eco' ? 1.25 : name === 'balanced' ? 1.35 : 1.5
  const starCounts: [number, number, number] = name === 'eco' ? [38, 66, 116] : name === 'balanced' ? [56, 96, 168] : [72, 128, 220]
  return { name, pixelRatio: Math.min(Math.max(1, deviceRatio || 1), maxRatio), starCounts }
}

export function buildStarField(seed: number, quality: SpaceQualityProfile): CelestialStar[] {
  const random = randomSource(seed)
  const stars: CelestialStar[] = []
  quality.starCounts.forEach((count, layerIndex) => {
    const config = layerRanges[layerIndex]
    for (let index = 0; index < count; index++) {
      const y = random() * 2 - 1
      const angle = random() * Math.PI * 2
      const ring = Math.sqrt(Math.max(0, 1 - y * y))
      const radius = config.depth[0] + (config.depth[1] - config.depth[0]) * Math.cbrt(random())
      const sizeBias = Math.pow(random(), 2.25)
      const temperatureRoll = random()
      stars.push({
        layer: layerNames[layerIndex],
        x: Math.cos(angle) * ring * radius,
        y: y * radius,
        z: Math.sin(angle) * ring * radius,
        size: config.size[0] + (config.size[1] - config.size[0]) * sizeBias,
        brightness: config.brightness[0] + (config.brightness[1] - config.brightness[0]) * (.35 * sizeBias + .65 * random()),
        temperature: temperatureRoll < .13 ? 0 : temperatureRoll > .9 ? 2 : 1,
        phase: random() * Math.PI * 2,
        twinkle: random() < .22 ? .12 + random() * .2 : 0,
      })
    }
  })
  return stars
}

export function workingPulse(id: string, timeMs: number, reducedMotion = false): WorkingPulse {
  const seed = celestialSeed(id)
  const periodMs = 1800 + seed % 1001
  if (reducedMotion) return { intensity: .88, radius: 1.04, periodMs }
  const phase = (seed % 6283) / 1000
  const wave = .5 - .5 * Math.cos(timeMs / periodMs * Math.PI * 2 + phase)
  return { intensity: .7 + wave * .3, radius: .96 + wave * .12, periodMs }
}

export function nextMeteor(seed: number, now: number) {
  const random = randomSource(seed)
  const delayMs = 120_000 + Math.round(random() * 180_000)
  const kind: MeteorKind = random() < .075 ? 'shower' : 'single'
  return { kind, nextAt: now + delayMs, seed: Math.floor(random() * 0xffffffff) >>> 0 }
}

export function buildMeteorEvent(seed: number, kind: MeteorKind, startedAt: number): MeteorEvent {
  const random = randomSource(seed)
  const count = kind === 'single' ? 1 : 8 + Math.floor(random() * 5)
  const durationMs = kind === 'single' ? 650 + Math.round(random() * 700) : 6000 + Math.round(random() * 6000)
  const direction = .64 + random() * .24
  const tracks = Array.from({ length: count }, () => {
    const trackDuration = kind === 'single' ? durationMs : 700 + Math.round(random() * 750)
    return {
      delayMs: kind === 'single' ? 0 : Math.round(random() * Math.max(1, durationMs - trackDuration)),
      durationMs: trackDuration,
      startX: -.95 + random() * .95,
      startY: .35 + random() * .75,
      depth: -.12 + random() * .24,
      deltaX: .75 + random() * .65,
      deltaY: -(direction + random() * .35),
      length: .13 + random() * .18,
      brightness: .58 + random() * .42,
    }
  })
  return { kind, startedAt, durationMs, tracks }
}
