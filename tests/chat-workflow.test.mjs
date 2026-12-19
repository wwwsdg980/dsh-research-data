import assert from 'node:assert/strict'
import test from 'node:test'
import {createService} from '../index.mjs'
import {registerTools} from '../host-tools.mjs'
import {registerCommands} from '../commands.mjs'

// The built-in data go through the real Python worker. The mock only replaces
// DSH's registration surface, so every interface uses the same live catalog.
function fixture(t) {
  const service=createService({})
  t.after(()=>service.close())
  const tools=new Map(), sessionId='synthetic-session'
  let command
  const ctx={commands:{register:c=>{command=c}}, tools:{register:d=>tools.set(d.name,d)},
    workingDirectory:{get:()=>undefined},workspaceRegistry:{list:()=>[]}}
  registerTools(ctx,service.catalog)
  registerCommands(ctx,service.catalog)
  const exec={agent:{session:{id:sessionId}},signal:new AbortController().signal}
  async function call(name,args={}) {
    const result=await tools.get(name).execute(args,{...exec,name})
    assert.doesNotMatch(JSON.stringify(result),/P00\d|expected\.csv|\.nii\.gz|demo-data|exportRequest"|removed|revision|synthetic-session/i)
    return result
  }
  async function slash(rawInput,kind='success') {
    const r=await command.handler({...exec,rawInput})
    assert.equal(r.kind,kind,r.text)
    assert.doesNotMatch(r.text,/P00\d|\.nii|demo-data|secret/i)
    return r.text
  }
  const report=()=>service.call('sessionReport',{sessionId})
  return {call,slash,report,catalog:service.catalog,
    filter:args=>call('filter_imaging_data',args),describe:(args={})=>call('describe_imaging_data',args)}
}

test('chat and slash commands share additive conditions, step counts, removal and local export',async t=>{
  const {slash,report,filter,describe,catalog}=fixture(t)
  await slash('示例')
  const batch=await report()
  assert.deepEqual([batch.total,batch.received],[9,8])
  assert.deepEqual([batch.totals.pass,batch.totals.miss,batch.totals.review],[3,3,3])
  catalog.scan=()=>assert.fail('An existing list must not be rescanned')
  assert.equal((await filter({status:'miss'})).shown,3)
  await slash('配对 T2')
  assert.deepEqual((await report()).cases.map(c=>c.id),['P003'])
  assert.deepEqual((await describe()).steps.map(s=>s.remaining),[3,1])
  assert.equal((await filter({action:'remove',paired:['T2']})).shown,3)
  await slash('替换 配对 T2')
  assert.equal((await describe()).shown,4)
  await slash('有缺项')
  assert.deepEqual((await report()).cases.map(c=>c.id),['P003'])
  assert.match(await slash('移除 2'),/4 \/ 9/)
  assert.equal((await filter({action:'remove',index:0})).shown,9)
  await slash('影像 T1+T2')
  assert.equal((await describe()).shown,7)
  assert.equal((await filter({fields:['outcome']})).shown,6)
  await slash('追加 配对 T2')
  const selected=await describe()
  assert.deepEqual(selected.steps.map(s=>s.remaining),[7,7,6,3])
  assert.equal(selected.steps.reduce((n,s)=>n+s.excluded,0),6)
  assert.deepEqual((await report()).cases.map(c=>c.id),['P001','P002','P008'])
  const before=await report()
  const conditions=await slash('条件')
  assert.match(conditions,/结局已填写/)
  assert.match(conditions,/4\. T2 配对/)
  assert.equal((await report()).revision,before.revision)
  assert.deepEqual(await describe({exportCurrent:true}),{...selected,exportRequested:true})
  const requested=await report()
  assert.ok(requested.exportRequest)
  assert.deepEqual(requested.filters,before.filters)
  assert.equal(requested.token,batch.token)
  await slash('去掉 影像 T1')
  assert.equal((await report()).exportRequest,undefined)
  assert.equal((await describe()).shown,4)
  await slash('移除 字段 结局')
  assert.deepEqual((await describe()).steps.map(s=>s.label),['有 T2 影像','T2 配对'])
  assert.match(await slash('导出'),/右栏.*下载 CSV/)
  assert.ok((await report()).exportRequest)
  await slash('全部')
  assert.deepEqual((await describe()).steps,[])
  for(const input of ['标注 T2','非空 T2','空间一致 T2']) await slash(input)
  assert.deepEqual((await describe()).steps.map(s=>s.label),['T2 有标注','T2 标注非空','T2 空间一致'])
  const prior=(await report()).revision
  for(const bad of ['移除 0','移除 24','移除 未知','配对 UNKNOWN','字段 secret','替换 全部']) await slash(bad,'error')
  assert.equal((await report()).revision,prior)
  assert.equal((await filter({action:'clear'})).shown,9)
})

test('same-directory reorganization preserves requirements and roster unless explicitly cleared',async t=>{
  const {call,report}=fixture(t)
  await call('inspect_imaging_data',{path:'demo',required:['T1','T2'],maskFor:'T2',
    manifest:'expected.csv',labelColumn:'outcome'})
  const organize=async extra=>{
    const {layoutId}=await call('probe_imaging_layout')
    return call('organize_imaging_data',{layoutId,caseLevel:1,labelLevel:0,...extra})
  }
  const refreshed=await organize({})
  assert.deepEqual([refreshed.pass,refreshed.miss,refreshed.review],[3,3,3])
  assert.equal(refreshed.hasRequirements,true)
  const previous=(await report()).config
  assert.deepEqual(previous.required,['T1','T2'])
  assert.equal(previous.maskFor,'T2')
  assert.equal(previous.manifest,'expected.csv')
  assert.equal(previous.labelColumn,'outcome')
  const cleared=await organize({clearRequirements:true})
  assert.equal(cleared.hasRequirements,false)
  const after=await report()
  assert.deepEqual(after.config.required,[])
  assert.equal(after.config.maskFor,'')
  assert.equal(after.config.manifest,previous.manifest)
  assert.deepEqual(after.labelFields,['outcome'])
})

test('P007 and P003 issue filters expire individually, with explicit guidance even through chat',async t=>{
  const {call,report,filter,slash,describe}=fixture(t)
  const reset=async options=>{
    const {layoutId}=await call('probe_imaging_layout')
    return call('organize_imaging_data',{layoutId,caseLevel:1,labelLevel:0,...options})
  }
  for(const [label,issue,id,key] of [['缺指定标注','missing_mask','P007','maskFor'],
    ['缺必需序列','missing_modality','P003','required']]){
    await slash('示例')
    assert.deepEqual((await describe()).requirementChecks[key],{state:'missing',missing:1})
    await slash(label)
    assert.deepEqual((await report()).cases.map(r=>r.id),[id])
    const cleared=await reset({clearRequirements:true})
    assert.equal(cleared.shown,9)
    assert.deepEqual(cleared.requirementChecks[key],{state:'unset',missing:null})
    assert.deepEqual(cleared.steps,[])
    const local=await report()
    assert.deepEqual(cleared.invalidatedFilters,[{label,reason:local.invalidatedFilters[0].reason}])
    assert.match(cleared.invalidatedFilters[0].reason,/尚未设置.*无法判断/)
    assert.match(await slash(label,'error'),/无法判断/)
    await assert.rejects(filter({issue}),/无法判断/)
    assert.equal((await report()).revision,local.revision)
  }
  await slash('示例')
  await slash('缺指定标注')
  const noMask=await reset({clearMaskFor:true})
  assert.equal(noMask.requirementChecks.required.state,'missing')
  assert.equal(noMask.requirementChecks.maskFor.state,'unset')
  assert.deepEqual(noMask.invalidatedFilters.map(f=>f.label),['缺指定标注'])
  const complete=await reset({required:['T2']})
  assert.deepEqual(complete.requirementChecks.required,{state:'complete',missing:0})
  assert.equal((await filter({issue:'missing_modality'})).shown,0)
  assert.deepEqual((await report()).filters,[{issue:'missing_modality'}])
})

test('reorganizing preserves the order of remaining study filters and the current manual decision',async t=>{
  const {call,report,catalog,slash,describe}=fixture(t)
  await slash('示例')
  const {revision,token}=await report()
  await catalog.rpc('sessionReview',{sessionId:'synthetic-session',revision,token,
    mask:'P006/T2_mask.nii.gz',image:'P006/T2_b.nii.gz'})
  for(const s of ['影像 T1','必需序列齐全','字段 结局','配对 T2'])await slash(s)
  const {layoutId}=await call('probe_imaging_layout')
  const result=await call('organize_imaging_data',{layoutId,caseLevel:1,labelLevel:0,clearRequirements:true})
  assert.deepEqual(result.steps.map(s=>s.label),['有 T1 影像','结局已填写','T2 配对'])
  assert.deepEqual(result.steps.map(s=>s.remaining),[7,6,4])
  assert.deepEqual(result.invalidatedFilters.map(f=>f.label),['必需序列齐全'])
  assert.deepEqual(result.lastReview,{action:'confirm',included:true})
  assert.equal(result.manualCount,1)
  assert.deepEqual(result,await describe())
  await slash('全部')
  assert.equal((await describe()).manualCount,1)
})

test('overview separates table-field coverage and mutually exclusive Mask checks from group counts',async t=>{
  const {call,filter,report}=fixture(t)
  const overview=await call('inspect_imaging_data',{path:'demo'})
  assert.deepEqual(overview.fieldCoverage,{分组:9,结局:8})
  assert.deepEqual(overview.maskCheckCounts,{NIfTI可叠加:4,空标注:1,同尺寸空间不一致:1,配对待定:1})
  assert.deepEqual([overview.gridMismatch,overview.gridFailures,overview.shapeFailures,overview.coordinateFailures],[1,1,0,1])
  const trial=await call('simulate_imaging_data',{paired:['T2']})
  assert.deepEqual(trial.fieldCoverage,{分组:4,结局:4})
  assert.deepEqual(trial.maskCheckCounts,{NIfTI可叠加:4})
  assert.equal((await report()).cases.length,9)
  const actual=await filter({paired:['T2']})
  assert.deepEqual(actual.maskCheckCounts,trial.maskCheckCounts)
})
