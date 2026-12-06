import test from 'node:test'
import assert from 'node:assert/strict'
import { initialData } from '../src/model/index.ts'
import { buildNeuralGraph } from '../src/features/mission/neural-graph.ts'
import { spatialLayout, spatialCameraDistance } from '../src/features/mission/neural-spatial.ts'
import { neuralAppearance } from '../src/features/mission/neural-appearance.ts'
import { TEST_PATHS } from './fixtures/paths.ts'

test('引擎空闲启动也点亮中枢，场景未执行保持暗态；停止与断连不借用旧任务点亮', () => {
  const data = initialData(TEST_PATHS.root)
  const started = buildNeuralGraph(data, [], { status: 'running', connected: true })
  assert.equal(neuralAppearance(started.nodes[0]).glowing, true)
  assert.ok(started.nodes.filter(node => node.kind === 'scene').every(node => !neuralAppearance(node).glowing))
  data.missions = [{id:'m',sessionId:'s',requestId:'r',title:'旧任务',goal:'',directory:'',sceneId:'daily',mode:'auto',status:'running',createdAt:'',updatedAt:''}]
  for (const engine of [{status:'stopped' as const},{status:'starting' as const},{status:'error' as const},{status:'running' as const,connected:false}]) {
    const graph = buildNeuralGraph(data, [{sessionId:'s',running:true}], engine)
    assert.equal(neuralAppearance(graph.nodes[0], false).glowing, false)
    assert.ok(graph.nodes.every(node => !neuralAppearance(node, false).glowing))
  }
})

test('只有实际关联的执行场景点亮，选中/失败/待办/完成都不自动增加光晕', () => {
  const data = initialData(TEST_PATHS.root)
  data.tasks = [{id:'t',title:'运行任务',detail:'',sceneId:'learning',status:'doing',createdAt:'',updatedAt:''}]
  const graph = buildNeuralGraph(data, [], {status:'running',connected:true})
  assert.equal(graph.nodes.find(node=>node.id==='scene:learning')?.activity, 'working')
  assert.equal(graph.nodes.find(node=>node.id==='scene:daily')?.activity, 'idle')
  for(const activity of ['idle','failed','waiting','done'] as const) {
    const result=neuralAppearance({kind:'task',activity,color:'#ff0000'})
    assert.deepEqual([result.glowing,result.halo,result.pulse],[false,false,false])
    assert.notEqual(result.color,'#ff0000')
  }
  assert.equal(neuralAppearance(graph.nodes[0],false).glowing,true)
  assert.equal(neuralAppearance(graph.nodes.find(node=>node.id==='task:t')!,false).glowing,false)
})

test('场景在真实三维坐标中不共面，中枢位于原点，布局不改变关系或因轮询跳动', () => {
  const data=initialData(TEST_PATHS.root), graph=buildNeuralGraph(data,[])
  const before=JSON.stringify(graph), positions=spatialLayout(graph.nodes,graph.edges)
  assert.deepEqual(positions['workspace:root'],{x:0,y:0,z:0})
  const p=graph.nodes.filter(node=>node.kind==='scene').map(node=>positions[node.id])
  const a={x:p[1].x-p[0].x,y:p[1].y-p[0].y,z:p[1].z-p[0].z}, b={x:p[2].x-p[0].x,y:p[2].y-p[0].y,z:p[2].z-p[0].z}, c={x:p[3].x-p[0].x,y:p[3].y-p[0].y,z:p[3].z-p[0].z}
  const volume=(a.y*b.z-a.z*b.y)*c.x+(a.z*b.x-a.x*b.z)*c.y+(a.x*b.y-a.y*b.x)*c.z
  assert.ok(Math.abs(volume)>1000)
  assert.deepEqual(spatialLayout([...graph.nodes].reverse().map(node=>({...node,title:'更新',activity:'working'})),[...graph.edges].reverse()),positions)
  assert.equal(JSON.stringify(graph),before)
})

test('160节点在深度方向展开，窄栏相机自动后移保证取景，不产生无效坐标', () => {
  const data=initialData(TEST_PATHS.root)
  data.tasks=Array.from({length:155},(_,i)=>({id:`t${i}`,title:'任务',detail:'',sceneId:data.scenes[i%4].id,status:'todo' as const,createdAt:'',updatedAt:''}))
  const graph=buildNeuralGraph(data,[]), positions=spatialLayout(graph.nodes,graph.edges)
  assert.equal(Object.keys(positions).length,160)
  assert.ok(new Set(Object.values(positions).map(p=>Math.round(p.z))).size>30)
  assert.ok(Object.values(positions).every(p=>[p.x,p.y,p.z].every(Number.isFinite)&&Math.hypot(p.x,p.y,p.z)<500))
  assert.ok(spatialCameraDistance(positions,.5)>spatialCameraDistance(positions,1.5))
})
