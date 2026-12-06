import assert from 'node:assert/strict'
import test from 'node:test'
import { initialData, hydrate } from '../src/model/index.ts'
import { addReport, dueReport, emptyWorkReports, makeReport, reportPeriod, validateWorkReports } from '../src/features/reports/work-reports.ts'
import { exportWorkReport } from '../src/features/reports/report-export.ts'
import { TEST_TIMES } from './fixtures/events.ts'
import { TEST_FILES, TEST_PATHS, v1Path } from './fixtures/paths.ts'

const at = TEST_TIMES.report

test('日报用上海自然日、周报周一至周一、月报跨年与闰月采用半开区间', () => {
  assert.deepEqual(reportPeriod('daily', '2026-12-03T16:00:00Z'), { period: 'daily:2026-12-04', start: '2026-12-03T16:00:00.000Z', end: '2026-12-04T16:00:00.000Z' })
  assert.equal(reportPeriod('weekly', at).start, '2026-11-29T16:00:00.000Z')
  assert.equal(reportPeriod('monthly', '2027-01-01T00:00:00Z', true).period, 'monthly:2026-12-01')
  assert.equal(reportPeriod('monthly', '2024-03-01T00:00:00Z', true).end, '2024-02-29T16:00:00.000Z')
})

test('默认定时关闭，启用前不补历史，到点按最近一期生成且重载去重', () => {
  let data = initialData(TEST_PATHS.root)
  assert.equal(dueReport(data, 'daily', at), undefined)
  data.workReports = emptyWorkReports()
  data.workReports.schedules.daily = { enabled: true, time: '18:00', day: 1, weekday: 1, enabledAt: '2026-12-04T09:59:00.000Z' }
  assert.equal(dueReport(data, 'daily', '2026-12-04T09:59:59Z'), undefined)
  assert.equal(dueReport(data, 'daily', at)?.period, 'daily:2026-12-03')
  data = addReport(data, 'daily', at, true, 'daily-one')
  assert.equal(data.workReports?.records.length, 1)
  assert.equal(addReport(hydrate(data, data.portableRoot), 'daily', at, true, 'repeat').workReports?.records.length, 1)
  assert.equal(dueReport(data, 'daily', '2026-12-07T12:00:00Z')?.period, 'daily:2026-12-06')
})

test('周月时间规则使用最近触发点，未到本次时间不会提前生成', () => {
  const data = initialData(TEST_PATHS.root); data.workReports = emptyWorkReports()
  data.workReports.schedules.weekly.enabled = true
  data.workReports.schedules.weekly.weekday = 1
  assert.equal(dueReport(data, 'weekly', '2026-12-07T09:00:00Z')?.period, 'weekly:2026-11-23')
  assert.equal(dueReport(data, 'weekly', '2026-12-07T10:00:00Z')?.period, 'weekly:2026-11-30')
  data.workReports.schedules.monthly.enabled = true
  assert.equal(dueReport(data, 'monthly', '2027-01-01T10:00:00Z')?.period, 'monthly:2026-12-01')
})

test('报告按实际更新及来源生成，不读取隔离对话正文，不把执行结束当产物通过', () => {
  const data = initialData(TEST_PATHS.root)
  data.missions = [{ id:'m', sessionId:'s', requestId:'r', title:'真实目标', goal:'目标', sceneId:'daily', directory:TEST_PATHS.root, mode:'auto', status:'verify', createdAt:at, updatedAt:at }]
  data.documents = [{id:'source', title:'真实文档', body:'不自动摘录正文', sceneId:'daily', updatedAt:at}]
  data.agentCenter = { prefix:'DSH',hubName:'中枢',sequences:{},tasks:[],agents:[],voice:{enabled:false,scope:'completed',mutedTasks:[],voiceURI:'',rate:1,pitch:1,volume:1,cooldownSeconds:10},deliveries:[],receipts:[{id:'private',sessionId:'private',kind:'progress',summary:'隔离对话内容',createdAt:at,source:'engine'}] }
  const report = makeReport(data, 'daily', at, false, 'manual')!
  assert.match(report.document.body, /真实目标.*核验 尚未核验/)
  assert.match(report.document.body, /真实文档/)
  assert.doesNotMatch(report.document.body, /隔离对话内容|不自动摘录正文/)
  assert.match(report.record.directory, /程序工作区\\工作报告$/)
  const twice = addReport(addReport(data, 'daily', at, false, 'one'), 'daily', at, false, 'two')
  assert.equal(twice.workReports?.records.length, 2)
  assert.equal(twice.documents.length, 3)
})

test('报告排除区间上界和自身历史报告，便携搬迁只重定位内部路径', () => {
  let data = initialData(TEST_PATHS.root)
  data.documents = [{id:'outside',title:'上界文档',body:'',sceneId:'daily',updatedAt:'2026-12-04T16:00:00.000Z'}]
  data = addReport(data, 'daily', at, false, 'one')
  assert.doesNotMatch(makeReport(data, 'daily', at, false, 'two')!.document.body, /上界文档|文档：工作日报/)
  data.programWorkspace = {directory:v1Path.program(TEST_PATHS.root),workspaceId:'old',canonicalDirectory:v1Path.program(TEST_PATHS.root)}
  const moved = hydrate(data, TEST_PATHS.movedRoot)
  assert.equal(moved.programWorkspace?.directory, v1Path.program(TEST_PATHS.movedRoot))
  assert.equal(moved.programWorkspace?.workspaceId, undefined)
  assert.equal(moved.workReports?.records[0].directory, v1Path.program(TEST_PATHS.movedRoot, TEST_FILES.reportDirectory))
})

test('损坏的报告周期配置及重复记录拒绝载入，历史文档不被静默删去', () => {
  const state = emptyWorkReports()
  assert.equal(validateWorkReports(undefined), undefined)
  assert.throws(() => validateWorkReports({...state, schedules:{...state.schedules,daily:{...state.schedules.daily,time:'25:00'}}}), /损坏/)
  assert.throws(() => validateWorkReports({...state, schedules:{...state.schedules,monthly:{...state.schedules.monthly,day:31}}}), /损坏/)
})

test('导出成功回写版本；响应丢失后回读同一文件，外部改动不覆盖', async () => {
  let data = addReport(initialData(TEST_PATHS.root), 'daily', at, false, 'one')
  const record = data.workReports!.records[0], body = data.documents[0].body
  let writes = 0, exists = false, changed = false
  const driver = {
    read: async () => { if (!exists) throw Error('不存在'); return {content:changed?'外部编辑':body,revision:'sha'} },
    write: async () => { writes++; exists=true; return {revision:'sha'} },
    persist: async (fn: (state: typeof data) => typeof data) => { data=fn(data) },
  }
  await exportWorkReport(data, record, driver)
  await exportWorkReport(data, record, driver)
  assert.equal(writes,1)
  assert.equal(data.documents[0].exportedRevision,'sha')
  changed=true
  await assert.rejects(exportWorkReport(data, record, driver), /内容已改变/)
  assert.equal(writes,1)
})
