import assert from 'node:assert/strict'
import test from 'node:test'
import { createHoldSpeech, type SpeechFrame } from '../src/features/chat/hold-speech.ts'

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
const turn = () => new Promise<void>(resolve => setImmediate(resolve))

function fixture(blockBegin = false) {
  const begin = deferred(), finish = deferred()
  const frames: (SpeechFrame & { runId: string; sequence: number })[] = []
  const stops: { id: string; discard: boolean }[] = []
  const starts: string[] = []
  let onFrame: (frame: SpeechFrame) => void = () => {}
  const speech = createHoldSpeech({
    deliver: async frame => { if (blockBegin && frame.kind === 'begin') await begin.promise; frames.push(frame) },
    stop: async (id, discard) => { stops.push({ id, discard }) },
    recognize: async (id, callback) => { starts.push(id); onFrame = callback; await finish.promise },
  })
  return { speech, frames, stops, starts, begin, finish, emit: (kind: string, text = '') => onFrame({ kind, text }), action: (action: 'start' | 'stop' | 'cancel', runId = 'a') => speech.action({ action, runId }) }
}

test('启动窗口内松开仍在就绪时补发停止，末句按序投递后才完成', async () => {
  const f = fixture(); f.action('start'); await turn()
  f.action('stop'); f.emit('ready'); f.emit('final', '最后一句'); f.finish.resolve(); await f.speech.idle()
  assert.equal(f.stops.length, 2); assert.ok(f.stops.every(item => !item.discard))
  assert.deepEqual(f.frames.map(frame => frame.kind), ['begin', 'ready', 'final', 'done'])
  assert.deepEqual(f.frames.map(frame => frame.sequence), [1, 2, 3, 4])
})

test('begin投递之前已经松开不延迟打开麦克风，也不产生识别文字', async () => {
  const f = fixture(true); f.action('start'); await turn(); f.action('stop'); f.begin.resolve(); await f.speech.idle()
  assert.equal(f.starts.length, 0); assert.deepEqual(f.frames.map(frame => frame.kind), ['begin', 'done'])
})

test('启动途中取消后不投递任何后到句子，就绪时再次停止原生采集', async () => {
  const f = fixture(); f.action('start'); await turn(); f.action('cancel'); f.emit('ready'); f.emit('final', '不应写入')
  f.finish.resolve(); await f.speech.idle()
  assert.equal(f.stops.length, 2); assert.ok(f.stops.every(item => item.discard))
  assert.deepEqual(f.frames.map(frame => frame.kind), ['begin'])
})

test('旧手势停止不能影响新手势，取消旧采集完成前串行等待新采集', async () => {
  const f = fixture(); f.action('start'); await turn(); f.action('cancel'); f.action('start', 'b'); f.action('stop', 'a')
  assert.deepEqual(f.starts, ['a']); f.finish.resolve(); await f.speech.idle()
  assert.deepEqual(f.starts, ['a', 'b']); assert.equal(f.stops.length, 1)
  assert.equal(f.frames.filter(frame => frame.runId === 'a').length, 1)
})

test('卸载后忽略后到帧与新请求，重复开始不启动第二个采集', async () => {
  const f = fixture(); f.action('start'); f.action('start', 'b'); await turn(); assert.deepEqual(f.starts, ['a'])
  f.speech.dispose(); f.emit('ready'); f.emit('final', '晚到'); f.action('start', 'c'); f.finish.resolve(); await f.speech.idle()
  assert.deepEqual(f.frames.map(frame => frame.kind), ['begin']); assert.deepEqual(f.starts, ['a'])
})

test('投递失败会丢弃采集且不发done，原生识别异常只发无正文错误帧', async () => {
  let stopped = false
  const finish = deferred()
  let callback: (frame: SpeechFrame) => void = () => {}
  const speech = createHoldSpeech({ deliver: async frame => { if (frame.kind === 'final') throw Error('delivery') }, stop: async () => { stopped = true }, recognize: async (_, emit) => { callback = emit; await finish.promise } })
  speech.action({ action: 'start', runId: 'a' }); await turn(); callback({ kind: 'final', text: '私有正文' }); await turn(); finish.resolve(); await speech.idle(); assert.equal(stopped, true)
  const frames: SpeechFrame[] = []
  const failed = createHoldSpeech({ deliver: async frame => { frames.push(frame) }, stop: async () => {}, recognize: async () => { throw Error('私有错误') } })
  failed.action({ action: 'start', runId: 'b' }); await failed.idle()
  assert.deepEqual(frames.map(frame => [frame.kind, frame.text]), [['begin', ''], ['error', '']])
})
