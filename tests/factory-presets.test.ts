import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { initialData, hydrate } from '../src/model/index.ts'
import { bundleName, hasRegisteredReports, installFactoryPresets as installPresets, emptyFactoryLedger, reportFactFiles, schedulePreset, serializeFactoryRegistration, validateFactoryLedger, type FactoryContext, type FactoryLedger, type ScheduleEntry, type PresetDriver } from '../src/features/engine-presets/factory-presets.ts'
import { emptyWorkReports } from '../src/features/reports/work-reports.ts'
import type { AppData } from '../src/model/index.ts'
// @ts-expect-error Installation carrier is a standalone Node module.
import { launcherOptions } from '../integrations/engine-launcher.mjs'
// @ts-expect-error Shared logical path contract.
import { contract } from '../integrations/portable-layout.mjs'
import { TEST_PATHS, windowsPath } from './fixtures/paths.ts'

function harness() {
  const data=initialData(TEST_PATHS.root), calls:{method:string;args:Record<string,unknown>}[]=[], tasks:ScheduleEntry[]=[], bundles:{name:string;installed:boolean;enabled:boolean}[]=[]
  data.workReports = emptyWorkReports()
  for (const kind of ['daily','weekly','monthly'] as const) data.workReports.schedules[kind].enabled = true
  const servers:Record<string,unknown>={}, context:FactoryContext={bundle:windowsPath(TEST_PATHS.root,'bundle'),mcp:{'forge-desktop':{command:windowsPath(TEST_PATHS.root,'node.exe'),args:['server.mjs'],cwd:windowsPath(TEST_PATHS.root,'工作区'),transport:'stdio'}},unavailable:[]}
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

// Existing installation regressions now exercise an explicitly selected settings action.
function installFactoryPresets(data: AppData, context: FactoryContext, driver: PresetDriver) {
  return installPresets(data, context, driver, { reports: ['daily','weekly','monthly'] })
}

test('首次连接与重复连接即使保存了勾选配置也不自动创建报告或安装报告插件',async()=>{
  const h=harness()
  await installPresets(h.data,h.context,h.driver)
  await installPresets(h.data,h.context,h.driver)
  assert.equal(h.tasks.length,0);assert.equal(h.bundles.length,0)
  assert.ok(!h.calls.some(call=>call.method.startsWith('schedule/')||call.method.startsWith('pluginManager/')))
  assert.equal(hasRegisteredReports(h.data),false)
  assert.equal((h.servers['forge-desktop'] as {enabled:boolean}).enabled,true)
  h.context.unavailable=['出厂报告插件包','报告插件包管理器 pnpm']
  assert.deepEqual((await installPresets(h.data,h.context,h.driver)).issues,[])
})

test('设置明确选择后通过正式RPC登记报告任务、技能插件和MCP',async()=>{
  const h=harness(), result=await installFactoryPresets(h.data,h.context,h.driver)
  assert.deepEqual(result.issues,[]); assert.equal(h.tasks.length,3);assert.ok(h.tasks.every(t=>t.status==='active'))
  assert.equal(h.bundles[0].enabled,true);assert.equal((h.servers['forge-desktop'] as {enabled:boolean}).enabled,true)
  assert.equal((h.calls.find(c=>c.method==='pluginManager/installBundle')!.args.options as {enabled:boolean}).enabled,true)
  assert.equal(Object.values(result.ledger.entries).filter(e=>e.state==='installed').length,5)
  assert.match(h.tasks[0].prompt,/未上报对话/)
})

test('设置仅登记所选报告并使用自定义时间，不注册其他MCP或未选周期',async()=>{
  const h=harness()
  h.data.workReports!.schedules.weekly = {enabled:true,time:'09:35',weekday:5,day:1}
  const result=await installPresets(h.data,h.context,h.driver,{reports:['weekly'],includeMcp:false})
  assert.deepEqual(result.issues,[]);assert.equal(h.tasks.length,1);assert.equal(h.bundles.length,1)
  assert.deepEqual((h.calls.find(c=>c.method==='schedule/create')!.args.request as ReturnType<typeof schedulePreset>).timing,{kind:'weekly',weekly:{time:'09:35:00',time_zone:'Asia/Shanghai',weekdays:[5]}})
  assert.ok(!h.calls.some(call=>call.method.startsWith('settings/')))
  h.data.workReports!.schedules.weekly.weekday=7
  assert.deepEqual(schedulePreset('weekly',h.data).timing.weekly?.weekdays,[7])
  assert.equal(hasRegisteredReports(h.data),true)
  const disabled=harness(); disabled.data.workReports=emptyWorkReports()
  await installPresets(disabled.data,disabled.context,disabled.driver,{reports:['daily','monthly'],includeMcp:false})
  assert.deepEqual(disabled.calls,[]);assert.equal(disabled.tasks.length,0)
})

test('月报日期时间读取已保存设置，非法配置在任何引擎写入前拒绝',async()=>{
  const h=harness();h.data.workReports!.schedules.monthly={enabled:true,time:'08:07',day:12,weekday:1}
  assert.equal(schedulePreset('monthly',h.data).timing.cron?.expression,'7 8 12 * *')
  h.data.workReports!.schedules.monthly.time='not-a-time'
  await assert.rejects(installPresets(h.data,h.context,h.driver,{reports:['monthly']}),/时间配置损坏/)
  assert.deepEqual(h.calls,[])
})

test('后台扩展与手动报告登记串行执行，失败不阻塞后续登记',async()=>{
  const events:string[]=[];let release!:()=>void
  const barrier=new Promise<void>(resolve=>{release=resolve})
  const first=serializeFactoryRegistration(async()=>{events.push('mcp-start');await barrier;events.push('mcp-end')})
  const second=serializeFactoryRegistration(async()=>{events.push('report-start');throw new Error('synthetic')})
  const caught=assert.rejects(second,/synthetic/)
  const third=serializeFactoryRegistration(async()=>{events.push('next')})
  await Promise.resolve();assert.deepEqual(events,['mcp-start']);release()
  await Promise.all([first,caught,third]);assert.deepEqual(events,['mcp-start','mcp-end','report-start','next'])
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
  const data=initialData(TEST_PATHS.root);data.programWorkspace={directory:TEST_PATHS.projectRoot}
  assert.deepEqual(schedulePreset('daily',data).timing,{kind:'daily',daily:{time:'18:00:00',time_zone:'Asia/Shanghai'}})
  assert.equal(schedulePreset('weekly',data).timing.weekly?.weekdays[0],1)
  assert.equal(schedulePreset('monthly',data).timing.cron?.expression,'0 18 1 * *')
  assert.equal(schedulePreset('daily',data).target.create.cwd,TEST_PATHS.projectRoot)
})
test('报告资料包含前一期和当前期，文件版本不覆盖，排除原始聊天、消息和文档正文',()=>{
  const data=initialData(TEST_PATHS.root);data.documents.push({id:'private',title:'公开元数据',body:'SYNTHETIC_SECRET_BODY',sceneId:data.sceneId,updatedAt:'2026-12-04T09:00:00Z'})
  const files=reportFactFiles(data,'2026-12-04T10:00:00Z')
  assert.equal(files.length,6);assert.equal(new Set(files.map(f=>f.path)).size,6)
  assert.ok(files.some(f=>f.path.includes('daily-2026-12-03')));assert.ok(files.every(f=>f.path.includes('工作报告/事实资料/')))
  assert.ok(!JSON.stringify(files).includes('SYNTHETIC_SECRET_BODY'))
  assert.notEqual(files[0].path,reportFactFiles(data,'2026-12-04T10:05:00Z')[0].path)
})
test('登记状态严格校验，持久化与重定位保留引擎ID',()=>{
  assert.throws(()=>validateFactoryLedger({schemaVersion:2,entries:{}}));assert.throws(()=>validateFactoryLedger({schemaVersion:1,entries:{'../bad':{state:'installed'}}}))
  const data=initialData(TEST_PATHS.root);data.factoryPresets=emptyFactoryLedger();data.factoryPresets.entries['schedule:report-daily:v1']={state:'installed',engineId:'schedule-42'}
  const loaded=hydrate(JSON.parse(JSON.stringify(data)),TEST_PATHS.movedRoot)
  assert.equal(loaded.factoryPresets?.entries['schedule:report-daily:v1'].engineId,'schedule-42')
})
test('包管理器启动参数固定到随包Node与pnpm；旧实例缺包保留兼容启动，新布局拒绝缺包',async()=>{
  const root=await mkdtemp(join(tmpdir(),'forge-carrier-'))
  assert.deepEqual(await launcherOptions(root),{})
  await writeFile(join(root,'layout.json'),JSON.stringify({layoutVersion:2,roots:contract.roots}))
  await assert.rejects(launcherOptions(root),/BUNDLED_PNPM_MISSING/)
  const dir=join(root,'app/platform/pnpm');await mkdir(dir,{recursive:true})
  await writeFile(join(dir,'package.json'),JSON.stringify({name:'pnpm',version:'11.25.0',bin:{pnpm:'bin/pnpm.mjs'}}))
  const options=await launcherOptions(root)
  assert.equal(options.packageManager.command,join(root,'app/platform/node/node.exe'))
  assert.equal(options.packageManager.args[0],join(dir,'bin/pnpm.mjs'))
})
test('应用侧不再轮询触发报告，正式任务方法与受信IPC显式开放',async()=>{
  const old=await readFile(resolve('src/features/reports/useWorkReports.ts'),'utf8')
  assert.ok(!old.includes('setInterval'));assert.ok(!old.includes('dueReport('))
  const native=await readFile(resolve('src-tauri/src/engine.rs'),'utf8');assert.match(native,/"schedule\/catalog"/);assert.match(native,/"schedule\/create"/)
  const acl=JSON.parse(await readFile(resolve('src-tauri/capabilities/main.json'),'utf8'));assert.ok(acl.permissions.includes('factory-presets'));assert.deepEqual(acl.webviews,['main'])
})
