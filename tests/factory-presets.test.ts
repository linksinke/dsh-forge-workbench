import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { initialData, hydrate } from '../src/model/index.ts'
import { bundleName, installFactoryPresets, emptyFactoryLedger, reportFactFiles, schedulePreset, validateFactoryLedger, type FactoryContext, type FactoryLedger, type ScheduleEntry } from '../src/features/engine-presets/factory-presets.ts'
// @ts-expect-error Installation carrier is a standalone Node module.
import { launcherOptions } from '../integrations/engine-launcher.mjs'
// @ts-expect-error Shared logical path contract.
import { contract } from '../integrations/portable-layout.mjs'

function harness() {
  const data=initialData('D:\\synthetic'), calls:{method:string;args:Record<string,unknown>}[]=[], tasks:ScheduleEntry[]=[], bundles:{name:string;installed:boolean;enabled:boolean}[]=[]
  const servers:Record<string,unknown>={}, context:FactoryContext={bundle:'D:\\synthetic\\bundle',mcp:{'forge-desktop':{command:'D:\\synthetic\\node.exe',args:['server.mjs'],cwd:'D:\\synthetic\\工作区',transport:'stdio'}},unavailable:[]}
  let revision=0
  const driver={ save:async(ledger:FactoryLedger)=>{data.factoryPresets=structuredClone(ledger)},rpc:async<T>(method:string,args:Record<string,unknown>={})=>{
    calls.push({method,args})
    let result:unknown
    if(method==='pluginManager/listBundles')result=structuredClone(bundles)
    else if(method==='pluginManager/installBundle'){bundles.push({name:bundleName,installed:true,enabled:true});result={application:'applied',bundle:bundleName}}
    else if(method==='settings/describe')result={writable:true,namespaces:[{ns:'mcp-manager',revision,value:{servers:structuredClone(servers)}}]}
    else if(method==='settings/mutate') {assert.equal(args.expectedRevision,revision);const op=(args.ops as {path:string[];value:unknown}[])[0];assert.deepEqual(op.path.slice(0,1),['servers']);servers[op.path[1]]=op.value;revision++;result={}}
    else if(method==='schedule/catalog')result=structuredClone(tasks)
    else if(method==='schedule/create'){const request=args.request as ScheduleEntry;result={...request,id:`schedule-${tasks.length}`,status:'active'};tasks.push(result as ScheduleEntry)}
    else throw Error(`Unexpected RPC ${method}`)
    return result as T
  }}
  return {data,calls,tasks,bundles,servers,context,driver}
}

test('首次启动通过正式RPC创建三个启用的报告任务、技能插件和MCP',async()=>{
  const h=harness(), result=await installFactoryPresets(h.data,h.context,h.driver)
  assert.deepEqual(result.issues,[]); assert.equal(h.tasks.length,3);assert.ok(h.tasks.every(t=>t.status==='active'))
  assert.equal(h.bundles[0].enabled,true);assert.equal((h.servers['forge-desktop'] as {enabled:boolean}).enabled,true)
  assert.equal((h.calls.find(c=>c.method==='pluginManager/installBundle')!.args.options as {enabled:boolean}).enabled,true)
  assert.equal(Object.values(result.ledger.entries).filter(e=>e.state==='installed').length,5)
  assert.match(h.tasks[0].prompt,/未上报对话/)
})
test('后续启动保留引擎的改名、暂停、插件停用和MCP修改，不写任何默认值',async()=>{
  const h=harness();await installFactoryPresets(h.data,h.context,h.driver)
  h.tasks[0].title='用户自定义';h.tasks[0].prompt='用户自己的报告';h.tasks[0].status='paused';h.bundles[0].enabled=false;h.servers['forge-desktop']={enabled:false,command:'custom'}
  h.calls.length=0;await installFactoryPresets(h.data,h.context,h.driver)
  assert.deepEqual(h.calls,[]);assert.equal(h.tasks[0].status,'paused');assert.equal(h.bundles[0].enabled,false);assert.equal((h.servers['forge-desktop'] as {command:string}).command,'custom')
})
test('已导入任务和扩展在Harness删除后不会复活，旧程序定时设置不决定引擎启停',async()=>{
  const h=harness();await installFactoryPresets(h.data,h.context,h.driver)
  h.tasks.length=0;h.bundles.length=0;delete h.servers['forge-desktop'];h.calls.length=0
  await installFactoryPresets(h.data,h.context,h.driver);assert.deepEqual(h.calls,[]);assert.equal(h.tasks.length,0)
})
test('接管同名已存在的插件、MCP和带稳定标记的任务时保留原有禁用配置',async()=>{
  const h=harness();h.bundles.push({name:bundleName,installed:true,enabled:false});h.servers['forge-desktop']={enabled:false,env:{TOKEN:'synthetic-placeholder'}}
  h.tasks.push({...schedulePreset('daily',h.data),id:'existing',status:'paused'})
  await installFactoryPresets(h.data,h.context,h.driver)
  assert.equal(h.tasks.length,3);assert.equal(h.tasks[0].status,'paused');assert.equal(h.calls.filter(c=>c.method==='settings/mutate').length,0);assert.equal(h.calls.filter(c=>c.method==='pluginManager/installBundle').length,0)
})
test('创建成功但回执写盘失败后通过稳定标记恢复，不创建重复任务',async()=>{
  const h=harness();let failed=false
  const save=h.driver.save
  h.driver.save=async ledger=>{if(!failed&&ledger.entries['schedule:report-daily:v1']?.state==='installed'){failed=true;throw Error('synthetic disk error')}await save(ledger)}
  await installFactoryPresets(h.data,h.context,h.driver)
  assert.equal(h.data.factoryPresets?.entries['schedule:report-daily:v1'].state,'pending')
  await installFactoryPresets(h.data,h.context,h.driver)
  assert.equal(h.tasks.length,3);assert.equal(h.data.factoryPresets?.entries['schedule:report-daily:v1'].state,'installed')
})
test('创建请求结果未知且对象被删除时停止重建，避免覆盖删除意图',async()=>{
  const h=harness();h.data.factoryPresets={schemaVersion:1,entries:{'plugin:work-report-presets:v1':{state:'installed'},'schedule:report-daily:v1':{state:'pending'},'mcp:forge-desktop:v1':{state:'pending'}}}
  const result=await installFactoryPresets(h.data,h.context,h.driver)
  assert.ok(result.issues.some(i=>i.includes('结果待核对')));assert.equal(h.tasks.length,2);assert.equal(h.calls.filter(c=>c.method==='settings/mutate').length,0)
})
test('预留未落盘时不调用任务创建，插件失败不假报成功或注册报告任务',async()=>{
  const h=harness();h.driver.save=async()=>{throw Error('synthetic disk full')}
  const result=await installFactoryPresets(h.data,h.context,h.driver)
  assert.equal(h.tasks.length,0);assert.equal(h.bundles.length,0);assert.ok(result.issues.length)
})
test('MCP配置仅写自身字段并带期望版本，不覆盖用户凭据或其他服务',async()=>{
  const h=harness();h.servers['private-service']={enabled:false,env:{TOKEN:'synthetic-placeholder'}}
  await installFactoryPresets(h.data,h.context,h.driver)
  const call=h.calls.find(c=>c.method==='settings/mutate')!
  assert.equal(call.args.expectedRevision,0);assert.deepEqual((call.args.ops as {path:string[]}[])[0].path,['servers','forge-desktop'])
  assert.ok(!JSON.stringify(call.args).includes('synthetic-placeholder'));assert.ok(h.servers['private-service'])
})
test('缺失随附组件只记录失败，不生成无效MCP或伪造初始化成功',async()=>{
  const h=harness();h.context={bundle:'',mcp:{},unavailable:['forge-qq']}
  const result=await installFactoryPresets(h.data,h.context,h.driver)
  assert.equal(h.tasks.length,0);assert.ok(result.issues.length>=2);assert.equal(result.ledger.entries['plugin:work-report-presets:v1'],undefined)
})
test('预设采用上海时间日报18点、周一18点、月初18点及程序工作区',()=>{
  const data=initialData('D:\\test');data.programWorkspace={directory:'E:\\我的工作区'}
  assert.deepEqual(schedulePreset('daily',data).timing,{kind:'daily',daily:{time:'18:00:00',time_zone:'Asia/Shanghai'}})
  assert.equal(schedulePreset('weekly',data).timing.weekly?.weekdays[0],1)
  assert.equal(schedulePreset('monthly',data).timing.cron?.expression,'0 18 1 * *')
  assert.equal(schedulePreset('daily',data).target.create.cwd,'E:\\我的工作区')
})
test('报告资料包含前一期和当前期，文件版本不覆盖，排除原始聊天、消息和文档正文',()=>{
  const data=initialData('D:\\test');data.documents.push({id:'private',title:'公开元数据',body:'SYNTHETIC_SECRET_BODY',sceneId:data.sceneId,updatedAt:'2026-12-04T09:00:00Z'})
  const files=reportFactFiles(data,'2026-12-04T10:00:00Z')
  assert.equal(files.length,6);assert.equal(new Set(files.map(f=>f.path)).size,6)
  assert.ok(files.some(f=>f.path.includes('daily-2026-12-03')));assert.ok(files.every(f=>f.path.includes('工作报告/事实资料/')))
  assert.ok(!JSON.stringify(files).includes('SYNTHETIC_SECRET_BODY'))
  assert.notEqual(files[0].path,reportFactFiles(data,'2026-12-04T10:05:00Z')[0].path)
})
test('登记状态严格校验，持久化与重定位保留引擎ID',()=>{
  assert.throws(()=>validateFactoryLedger({schemaVersion:2,entries:{}}));assert.throws(()=>validateFactoryLedger({schemaVersion:1,entries:{'../bad':{state:'installed'}}}))
  const data=initialData('D:\\original');data.factoryPresets=emptyFactoryLedger();data.factoryPresets.entries['schedule:report-daily:v1']={state:'installed',engineId:'schedule-42'}
  const loaded=hydrate(JSON.parse(JSON.stringify(data)),'E:\\moved')
  assert.equal(loaded.factoryPresets?.entries['schedule:report-daily:v1'].engineId,'schedule-42')
})
test('包管理器启动参数固定到随包Node与pnpm；旧实例缺包保留兼容启动，新布局拒绝缺包',async()=>{
  const root=await mkdtemp(join(tmpdir(),'forge-carrier-'))
  assert.deepEqual(await launcherOptions(root),{})
  await writeFile(join(root,'layout.json'),JSON.stringify({layoutVersion:2,roots:contract.roots}))
  await assert.rejects(launcherOptions(root),/BUNDLED_PNPM_MISSING/)
  const dir=join(root,'runtime/platform/pnpm');await mkdir(dir,{recursive:true})
  await writeFile(join(dir,'package.json'),JSON.stringify({name:'pnpm',version:'11.25.0',bin:{pnpm:'bin/pnpm.mjs'}}))
  const options=await launcherOptions(root)
  assert.equal(options.packageManager.command,join(root,'runtime/platform/node/node.exe'))
  assert.equal(options.packageManager.args[0],join(dir,'bin/pnpm.mjs'))
})
test('应用侧不再轮询触发报告，正式任务方法与受信IPC显式开放',async()=>{
  const old=await readFile(resolve('src/features/reports/useWorkReports.ts'),'utf8')
  assert.ok(!old.includes('setInterval'));assert.ok(!old.includes('dueReport('))
  const native=await readFile(resolve('src-tauri/src/engine.rs'),'utf8');assert.match(native,/"schedule\/catalog"/);assert.match(native,/"schedule\/create"/)
  const acl=JSON.parse(await readFile(resolve('src-tauri/capabilities/main.json'),'utf8'));assert.ok(acl.permissions.includes('factory-presets'));assert.deepEqual(acl.webviews,['main'])
})
