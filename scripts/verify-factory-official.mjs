// Public package API verification only: never boots a Host or opens a user profile.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { join, resolve, dirname } from 'node:path'
import {mkdtemp,mkdir,writeFile,cp,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
const engine=resolve(process.env.FORGE_PUBLIC_ENGINE || '../dsh-forge-workbench-build/release/bundled-runtime/engine')
const req=createRequire(join(engine,'package.json'))
const load=async name=>import(pathToFileURL(req.resolve(name)).href)
const {loadOverlayPatches,composeEntries}=await load('@deepseek-ai/dsh-app-boot')
const patch=resolve('integrations/factory/reporting/cordis.patch.yml')
const entries=composeEntries([loadOverlayPatches('forge',patch)])
assert.equal(entries.length,1)
assert.equal(fileURLToPath(entries[0].name),join(dirname(patch),'index.mjs'))
process.env.DSH_FORGE_SKILL_PROVIDER=req.resolve('@deepseek-ai/dsh-skill-filesystem')
const adapter=await import(pathToFileURL(join(dirname(patch),'index.mjs')).href)
const {Context}=await load('@deepseek-ai/cordis')
const ctx=new Context()
let provider
ctx.skills={registerProvider: factory=>{provider=factory({invalidate:()=>{},signal:new AbortController().signal})}}
adapter.apply(ctx,{providerName:'forge-work-report-presets',includeDefaultRoots:false,bundledSkillDir:resolve('integrations/factory/reporting/skills'),watch:false})
const catalog=await provider.list({cwd:resolve('.')})
const rows=Array.isArray(catalog)?catalog:catalog.candidates
assert.equal(rows.length,1);assert.equal(rows[0].name,'forge-work-reports')
const skill=await provider.get(rows[0],{})
assert.match(skill.content,/不得覆盖或删除/)
await provider.dispose()
if (process.env.FORGE_TEST_PNPM_ENTRY) {
  const {runProfilePnpm}=await load('@deepseek-ai/dsh-plugin-manager/operations')
  const root=await mkdtemp(join(tmpdir(),'forge-factory-public-')),dir=join(root,'profile'),bundle=join(root,'bundle')
  await mkdir(dir);await cp(dirname(patch),bundle,{recursive:true})
  await writeFile(join(dir,'package.json'),JSON.stringify({name:'synthetic-forge-profile',private:true,dependencies:{},dsh:{profile:{bundles:[]}}}))
  await writeFile(join(dir,'cordis.patch.yml'),'[]\n')
  await writeFile(join(dir,'pnpm-workspace.yaml'),'packages: []\n')
  const result=await runProfilePnpm({profile:'forge-test',dir,installAnchor:req.resolve('@deepseek-ai/dsh/package.json'),cwd:root,home:join(root,'home')},['add',`link:${bundle}`,'--save-exact','--offline'],{command:process.execPath,args:[resolve(process.env.FORGE_TEST_PNPM_ENTRY)],execution:'service',outputBytes:32768,idleTimeoutMs:30000,activateNewBundles:true,expected:{name:'@dsh-forge/work-report-presets',version:'1.0.0'},env:{TEMP:root,TMP:root,HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,SystemRoot:process.env.SystemRoot || '',PATH:dirname(process.execPath),pnpm_config_pm_on_fail:'ignore',pnpm_config_store_dir:join(root,'store')}})
  assert.equal(result.exitCode,0,JSON.stringify({kind:result.kind,unmet:result.unmet,output:result.output}))
  const installed=JSON.parse(await readFile(join(dir,'package.json'),'utf8'))
  assert.ok(installed.dsh.profile.bundles.includes('@dsh-forge/work-report-presets'))
  console.log(JSON.stringify({officialLocalBundleInstall:true,offline:true,syntheticProfileOnly:true,hostStarted:false}))
}
console.log(JSON.stringify({officialVersion:'0.2.3-alpha.3',patchComposition:true,adapterImport:true,skillDiscovered:true,skillLoaded:true,hostStarted:false,userProfileRead:false}))
