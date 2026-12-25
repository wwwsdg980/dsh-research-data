import assert from 'node:assert/strict'
import {mkdir, mkdtemp, realpath, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import {registerTools, resolveRoot, toolInject} from '../host-tools.mjs'

const project = await realpath(fileURLToPath(new URL('..', import.meta.url)))
const demo = path.join(project, 'demo-data')
const stats = {
  total:9, shown:9, pass:3, miss:3, review:3, files:23, hasManifest:true,
  hasRequirements:true, unclassified:0, images:16, masks:7, maskCases:7,
  usableMaskCases:3, labelCases:0, tableLabels:null, modalityCounts:{T1:7, T2:9}
}

function setup(cwd = project, turn) {
  const defs = new Map(), scans = [], filters = [], descriptions = [], approvals = []
  const session = {id:'session-a', header:{cwd}}
  const signal = new AbortController().signal
  const exec = {agent:{session}, signal, name:'inspect_imaging_data', callId:'call-1'}
  const approval = {async request(req) { approvals.push(req); return 'rejected' }}
  const ctx = {
    tools:{register(def) { defs.set(def.name, def) }},
    workingDirectory:{get: s => s.header.cwd},
    workspaceRegistry:{list: () => []},
    get(name) { return name === 'approval' ? approval : undefined }
  }
  const manager = {
    async scan(options) { scans.push(options); return stats },
    async describe(options) { descriptions.push(options); return stats },
    async filter(options) { filters.push(options); return stats }
  }
  registerTools(ctx, manager, turn && {definitions:new Map(),current:()=>turn})
  const inspect = (args, invocation = exec) => defs.get(exec.name).execute(args, invocation)
  const describe = (args = {}, invocation = exec) =>
    defs.get('describe_imaging_data').execute(args, {...invocation, name:'describe_imaging_data'})
  const filter = args => defs.get('filter_imaging_data').execute(args, {...exec, name:'filter_imaging_data'})
  const simulate = args => defs.get('simulate_imaging_data').execute(args, {...exec, name:'simulate_imaging_data'})
  return {ctx, defs, scans, filters, descriptions, approvals, approval, manager, exec, inspect, describe, filter, simulate}
}

test('native tool definitions, local session identity and example defaults', async () => {
  const {defs, scans, ctx, exec, inspect} = setup(path.join(demo, 'P001'))
  assert.deepEqual([...defs.keys()], ['inspect_imaging_data', 'describe_imaging_data', 'filter_imaging_data',
    'simulate_imaging_data','probe_imaging_layout','organize_imaging_data'])
  assert.ok(toolInject.every(name => ctx[name]))
  const def = defs.get(exec.name)
  assert.deepEqual(def.parameters.required, ['path'])
  assert.equal(def.parameters.additionalProperties, false)
  const reply = await inspect({path:'demo'})
  assert.deepEqual(reply, stats)
  assert.deepEqual(JSON.parse(def.output.render({}, reply)[0].text), stats)
  assert.deepEqual(scans[0], {
    sessionId:'session-a', signal:exec.signal, root:demo, required:['T1','T2'],
    maskFor:'T2', manifest:'expected.csv', labelColumn:''
  })
  assert.equal(await resolveRoot(ctx, exec.agent, demo, exec.signal), demo)
})

test('conversation tools can combine a case label and a paired series without returning paths or class names', async () => {
  const {manager,filter,describe,filters} = setup()
  await filter({directoryLabel:'HGG',paired:['T2F']})
  assert.deepEqual(filters.at(-1).filter,{directoryLabel:'HGG',paired:['T2F']})
  for (const name of ['',' ', '/etc','HGG/P001','LGG\\P002','bad\nlabel',4]) {
    await assert.rejects(filter({directoryLabel:name}))
  }
  manager.describe=async()=>({...stats,hasDirectoryLabels:true,directoryLabels:8,directoryClasses:2,
    directoryOptions:[{value:'private-class',count:3}],directoryLabel:'private-class',byCase:{P001:'private-class'}})
  assert.deepEqual(await describe(),{...stats,hasDirectoryLabels:true,directoryLabels:8,directoryClasses:2})
})

test('a directory alone inventories files without inventing a roster or requirements', async () => {
  const {scans, inspect, exec} = setup()
  await inspect({path:'demo-data'})
  assert.deepEqual(scans[0], {
    sessionId:'session-a', signal:exec.signal, root:demo, required:[], maskFor:'', manifest:'', labelColumn:''
  })
  await inspect({path:demo, required:['T1','T2'], maskFor:'T1', manifest:'课题名单.xlsx', labelColumn:'分组'})
  assert.equal(scans[1].labelColumn, '分组')
  assert.equal(scans[1].manifest, '课题名单.xlsx')
  assert.equal(scans[1].maskFor, 'T1')
  await inspect({path:'demo', required:[]})
  assert.equal(scans[2].manifest, '')
})

test('describing a batch binds only the live session and never scans or filters', async () => {
  const {exec, defs, describe, scans, filters, descriptions, approvals} = setup()
  const params=defs.get('describe_imaging_data').parameters
  assert.equal(params.type,'object')
  assert.equal(params.additionalProperties,false)
  assert.deepEqual(Object.keys(params.properties),['exportCurrent','roiCodes','includeSimulation'])
  assert.equal(params.properties.roiCodes.items.type,'string')
  assert.equal(params.properties.roiCodes.maxItems,24)
  // A model cannot probe words that are absent from the current user turn.
  await assert.rejects(describe({roiCodes:['H5']}),/本轮/)
  await assert.rejects(describe({roiCodes:['H5'],exportCurrent:true}),/分开操作/)
  assert.equal(params.properties.exportCurrent.type,'boolean')
  assert.deepEqual(await describe(), stats)
  await describe({}, {...exec, agent:{session:{id:'session-b', header:{}}}})
  assert.deepEqual(descriptions, ['session-a','session-b'].map(sessionId => ({sessionId, signal:exec.signal})))
  for (const args of [{sessionId:'session-b'}, {path:demo}, {query:'ABC'}, {refine:true}, null]) {
    await assert.rejects(describe(args))
  }
  await assert.rejects(describe({}, {...exec, agent:undefined}))
  await assert.rejects(describe({}, {...exec, host:{id:'remote'}}))
  await assert.rejects(describe({}, {...exec, signal:AbortSignal.abort()}), {name:'AbortError'})
  assert.equal(descriptions.length, 2)
  assert.deepEqual([scans, filters, approvals], [[], [], []])
})

test('simulation is a separate aggregate-only tool and applying is a single explicit write',async()=>{
  const {defs,manager,simulate,filter,filters,describe,exec}=setup()
  const calls=[]
  const result={...stats,shown:4,pass:3,miss:1,review:0,currentShown:3,simulation:true,
    steps:[{label:'T2 配对',before:9,remaining:4,excluded:5,reasons:[{reason:'未检出对应标注',count:5}]}]}
  const raw={...result,rows:[{id:'private'}],revision:'private',steps:[{...result.steps[0],
    removed:[{id:'private'}],filter:{query:'private'}}]}
  manager.simulate=params=>{calls.push(params);return raw}
  assert.deepEqual(await simulate({action:'remove',images:['T1']}),result)
  assert.deepEqual(calls,[{action:'remove',filter:{images:['T1']},sessionId:'session-a',signal:exec.signal}])
  assert.deepEqual(filters,[])
  const def=defs.get('simulate_imaging_data')
  assert.equal(def.parameters.properties.applySimulation,undefined)
  assert.ok(def.output.schema.required.includes('currentShown'))
  manager.describe=params=>({...stats,pendingSimulation:params.includeSimulation?raw:undefined})
  assert.deepEqual(await describe(),stats)
  assert.deepEqual(await describe({includeSimulation:true}),{...stats,pendingSimulation:{shown:4,steps:result.steps}})
  manager.describe=()=>({...stats,pendingSimulation:null})
  assert.deepEqual((await describe({includeSimulation:true})).pendingSimulation,null)
  await assert.rejects(describe({includeSimulation:true,exportCurrent:true}),/不能直接导出/)
  for(const args of [{applySimulation:true},{exportCurrent:true},{path:'demo'},{sessionId:'other'},
    {action:'remove',index:24},{action:'clear',fields:['group']},{}]) await assert.rejects(simulate(args))
  assert.equal(calls.length,1)
  for(const corrupt of [{currentShown:'private'},{currentShown:10},{simulation:false},{steps:undefined},
    {steps:[{...raw.steps[0],label:'private'}]},{exportRequested:true}]) {
    manager.simulate=()=>({...raw,...corrupt})
    await assert.rejects(simulate({action:'clear'}),e=>/统计不可用/.test(e.message)&&!/private/.test(e.message))
  }
  manager.describe=()=>({...stats,pendingSimulation:{...raw,shown:5}})
  await assert.rejects(describe({includeSimulation:true}),e=>/统计不可用/.test(e.message)&&!/private/.test(e.message))
  for(const args of [{action:'clear'},{images:['T1']},{applySimulation:'yes'},{applySimulation:false}])
    await assert.rejects(filter({applySimulation:true,...args}))
  await filter({applySimulation:true})
  assert.deepEqual(filters,[{sessionId:'session-a',signal:exec.signal,applySimulation:true}])
})

test('simulation turns reject writes and export even after fallback discovery or a failed attempt',async()=>{
  for (const turn of [{kind:'current',readOnly:true,simulation:true},{kind:'fallback'},{kind:'current'}]) {
    const {manager,describe,simulate,filter,inspect,filters,scans}=setup(project,turn)
    manager.simulate=()=>({...stats,steps:[],simulation:true,currentShown:9})
    await assert.rejects(simulate({action:'remove'}))
    await assert.rejects(filter({action:'clear'}),/只读试算/)
    assert.equal((await simulate({action:'clear'})).shown,9)
    assert.deepEqual(await describe(),stats)
    await assert.rejects(filter({applySimulation:true}),/只读试算/)
    await assert.rejects(describe({exportCurrent:true}),/只读试算/)
    await assert.rejects(inspect({path:'demo'}),/只读试算/)
    assert.deepEqual([filters,scans],[[],[]])
  }
  const query=setup(project,{kind:'current',readOnly:true})
  await assert.rejects(query.simulate({action:'clear'}),/仅查询/)
})

test('only numeric counts and allowed folder and sequence names reach the model', async () => {
  const {describe, manager, defs} = setup()
  const aggregate = {
    ...stats, inventoryGroups:8, imageErrors:0, maskErrors:0, emptyMasks:1, gridMismatch:1,
    unmatchedMask:0, unknownSeries:0, completeObserved:6, folderCounts:{HGG:3, LGG:5},
    sequenceByFolder:{HGG:{T1:2, T1C:3, T2:3, T2F:2}, LGG:{T1:5, T1C:5, T2:5, T2F:5}}
  }
  manager.describe = async () => ({
    ...aggregate, root:demo, id:'private-id', rows:[{id:'private-id'}],
    folderCounts:{...aggregate.folderCounts, 'private-id':1},
    sequenceByFolder:{
      ...aggregate.sequenceByFolder, HGG:{...aggregate.sequenceByFolder.HGG, [demo]:1},
      'private-id':{T1:1}, secret:'private-id'
    }
  })
  const result = await describe()
  assert.deepEqual(result, aggregate)
  const rendered = defs.get('describe_imaging_data').output.render({}, result)
  assert.deepEqual(JSON.parse(rendered[0].text), aggregate)
  for (const bad of [{imageErrors:'private-id'}, {folderCounts:{HGG:-1}}, {sequenceByFolder:{LGG:{T1:demo}}}]) {
    manager.describe = async () => ({...stats,...bad})
    await assert.rejects(describe(), /统计不可用/)
  }
  manager.describe = async () => { throw Error('private-id ' + demo) }
  await assert.rejects(describe(), err => err.message.includes('当前会话') &&
    !err.message.includes('private-id') && !err.message.includes(demo))
})

test('DICOM summaries expose only typed counts and allowlisted modality codes, including after a filter',async()=>{
  const {manager,defs,describe,filter,filters}=setup()
  const counts={...stats,dicomSeries:5,dicomFiles:58,dicomCases:3,dicomModalities:{MR:2,CT:1,SEG:1},
    emptyDicom:4,emptyNifti:2,zeroByteCases:1,invalidDicom:2,invalidDicomCases:1}
  const raw={...counts,seriesDescription:'private description',seriesNumber:987654,
    dicomTypes:['secret'],dicomModalities:{...counts.dicomModalities,secret:1,T1:2},
    cases:[{id:'private',images:[{seriesNumber:123,seriesDescription:'secret'}]}]}
  manager.describe=async()=>raw
  manager.filter=async opts=>{filters.push(opts);return raw}
  const tool=defs.get('filter_imaging_data')
  assert.ok(tool.parameters.properties.issue.enum.includes('zero_byte'))
  assert.equal(tool.output.schema.properties.dicomModalities.additionalProperties,false)
  assert.deepEqual(await describe(),counts)
  for (const issue of ['zero_byte','invalid_dicom','dicom_inventory']) {
    const result=await filter({issue})
    assert.deepEqual(filters.at(-1).filter,{issue})
    assert.deepEqual(result,counts)
    assert.deepEqual(JSON.parse(tool.output.render({},result)[0].text),counts)
  }
  for (const bad of [{dicomFiles:-1},{dicomCases:1.5},{emptyDicom:'private'},
    {invalidDicomCases:null},{dicomModalities:{MR:'secret'}},{dicomModalities:[]}]) {
    manager.describe=async()=>({...raw,...bad})
    await assert.rejects(describe(),err=>/统计不可用/.test(err.message) && !/private|secret/.test(err.message))
  }
})

test('filters use only the current session and distinguish replacement from refinement', async () => {
  const {exec, filters, filter} = setup()
  await assert.rejects(filter({}), /请指定筛选条件/)
  await filter({status:'all'})
  assert.deepEqual(filters[0], {sessionId:'session-a', signal:exec.signal, filter:{}, action:'clear'})
  await filter({status:'miss', modality:'T2', refine:true})
  assert.deepEqual(filters[1].filter, {status:'miss', issue:'missing_modality', modality:'T2'})
  assert.equal(filters[1].refine, true)
  await filter({folderGroup:'HGG', status:'review', issue:'missing_observed'})
  assert.deepEqual(filters.at(-1).filter, {folderGroup:'HGG', status:'review', issue:'missing_observed'})
  await filter({folderGroup:'LGG', modality:'T1C', refine:true})
  assert.deepEqual(filters.at(-1).filter, {folderGroup:'LGG', modality:'T1C', issue:'missing_modality'})
  assert.equal(filters.at(-1).refine, true)
  for (const issue of ['no_mask', 'has_mask', 'missing_label', 'has_label', 'grid_mismatch']) {
    await filter({issue, query:' P001 '})
    assert.deepEqual(filters.at(-1).filter, {issue, query:'P001'})
  }
})

test('study criteria add by default and explicit actions or old refine flags bind to this session',async()=>{
  const {filter,filters,exec}=setup()
  const criteria={images:['T1','T2'],annotated:['T2'],nonempty:['T2'],aligned:['T2'],
    paired:['T2'],fields:['outcome','分组']}
  await filter(criteria)
  assert.deepEqual(filters.at(-1),{sessionId:'session-a',signal:exec.signal,filter:criteria,action:'add'})
  for (const [args,action] of [
    [{refine:false},'replace'],[{refine:true},'add'],[{action:'replace'},'replace'],[{action:'remove'},'remove']
  ]) {
    await filter({...args,images:['T1']})
    assert.equal(filters.at(-1).action,action)
    assert.deepEqual(filters.at(-1).filter,{images:['T1']})
  }
  await filter({action:'remove',index:0})
  assert.deepEqual(filters.at(-1),{sessionId:'session-a',signal:exec.signal,filter:{},index:0,action:'remove'})
  await filter({action:'clear'})
  assert.equal(filters.at(-1).action,'clear')
  const before=filters.length
  for (const invalid of [
    {},{action:'remove'},{action:'add'},{action:'replace'},{action:'clear',query:'secret'},
    {action:'add',refine:false,query:'secret'},{action:'remove',index:1,paired:['T2']},
    {index:1,status:'miss'},{action:'remove',index:24},{action:'remove',index:0.5},
    {action:'delete',status:'review'},{action:'read'},{images:[]},{paired:[]},
    {fields:[]},{fields:['outcome','Outcome']},{fields:[3]},{fields:['test\nfield']},
    {fields:[' '.repeat(2)]},{fields:['a'.repeat(129)]},{fields:{outcome:true}},
    {images:['T2','T9']},{annotated:'T2'},{nonempty:[null]},{aligned:['T1','T1']}
  ]) await assert.rejects(filter(invalid))
  assert.equal(filters.length,before)
})

test('a model export requests a local download only, with no paths, fields, removed rows or raw messages',async()=>{
  const {manager,describe,exec,descriptions,scans,filters,defs}=setup()
  const reason={reason:'未检出对应标注',count:5}
  const step={label:'T2 配对',before:9,remaining:4,excluded:5,reasons:[reason]}
  const aggregate={...stats,shown:4,pass:3,miss:1,review:0,steps:[step],manualCount:1,reviewReset:true}
  const requests=[]
  manager.requestExport=options=>{
    requests.push(options)
    return {...aggregate,steps:[{...step,removed:[{id:'secret'}],filter:{query:'secret'},
      reasons:[{...reason,cases:['secret']}]}],exportRequested:true,exportRequest:'secret-id',
      csv:'secret',path:'secret-path',fields:['secret'],rows:[{id:'secret'}]}
  }
  const result=await describe({exportCurrent:true})
  assert.deepEqual(result,{...aggregate,exportRequested:true})
  assert.deepEqual(requests,[{sessionId:'session-a',signal:exec.signal}])
  assert.deepEqual([descriptions,scans,filters],[[],[],[]])
  const tool=defs.get('describe_imaging_data')
  assert.doesNotMatch(tool.output.render({},result)[0].text,/secret/)
  assert.equal(tool.output.schema.properties.steps.items.additionalProperties,false)
  assert.equal(tool.output.schema.properties.steps.items.properties.reasons.items.additionalProperties,false)
  await describe({exportCurrent:false})
  assert.equal(descriptions.length,1)
  for(const args of [{exportCurrent:'true'},{exportCurrent:true,path:'secret'},{exportCurrent:true,index:0}])
    await assert.rejects(describe(args))
  assert.equal(requests.length,1)
  manager.requestExport=()=>{throw Error('secret-file')}
  await assert.rejects(describe({exportCurrent:true}),err=>/导出/.test(err.message)&&!/secret/.test(err.message))
  for(const bad of [
    {...step,label:'secret'}, {...step,reasons:[{...reason,reason:'secret'}]},
    {...step,before:10},{...step,remaining:3},{...step,reasons:[{...reason,count:2}]}
  ]) {
    manager.describe=()=>({...aggregate,steps:[bad]})
    await assert.rejects(describe(),err=>/统计不可用/.test(err.message)&&!/secret/.test(err.message))
  }
})

test('whole batch counts stay separate from the current selection and expose only checked aggregates',async()=>{
  const {manager,describe}=setup()
  const batch={pass:4,miss:3,review:2,pairedCounts:{T2:5}}
  manager.describe=()=>({...stats,shown:5,pass:4,miss:1,review:0,batch:{
    ...batch,rows:['secret'],pairedCounts:{T2:5,secret:1}}})
  const current=await describe({})
  assert.deepEqual(current.batch,batch)
  assert.equal(current.review,0)
  manager.describe=()=>({...stats,batch:{...batch,review:7}})
  await assert.rejects(describe({}),/统计不可用/)
})

test('organizing a layout omits unspecified requirements and only clears them by explicit request',async()=>{
  const {manager,exec,defs}=setup()
  const name='organize_imaging_data', calls=[]
  manager.organize=params=>{calls.push(params);return stats}
  const plan={layoutId:'test-layout',caseLevel:1,labelLevel:0}
  const run=extra=>defs.get(name).execute({...plan,...extra},{...exec,name})
  await run({})
  await run({required:[],maskFor:'',manifest:'',labelColumn:''})
  for (const options of calls) {
    for(const key of ['required','maskFor','manifest','labelColumn','clearRequirements'])
      assert.equal(Object.hasOwn(options,key),false)
  }
  await run({maskFor:'T2',labelColumn:'outcome'})
  assert.equal(calls.at(-1).maskFor,'T2')
  assert.equal(calls.at(-1).labelColumn,'outcome')
  await run({clearRequirements:true})
  assert.equal(calls.at(-1).clearRequirements,true)
  for (const args of [{clearRequirements:'true'},{clearRequirements:true,required:['T2']},
    {required:['T2'],maskFor:'T1'}, {manifest:'../private.csv'}, {labelColumn:'bad\nlabel'}])
    await assert.rejects(run(args))
  assert.equal(calls.length,4)
})

test('invalid arguments are rejected before authorization or scanning', async () => {
  const {inspect, filter, scans, filters, approvals} = setup()
  const badScan = [
    undefined, null, [], {}, {path:null}, {path:''}, {path:' '}, {path:'demo', sessionId:'fake'},
    {path:'demo', required:['T2','T2']}, {path:'demo', required:['T2',{}]}, {path:'demo', required:'T2'},
    {path:'demo', maskFor:'T1'}, {path:'demo', manifest:'../id.csv'}, {path:'demo', manifest:'ids.json'},
    {path:'demo', labelColumn:'结局'}, {path:'demo', manifest:'a.csv', labelColumn:'a\nb'},
    {path:'demo', required:['bad']}, {path:'demo', choices:{}}, {path:'demo\n原始资料'},
    {path:'../demo'}, {path:'x\\..\\demo'}, {path:'x/../demo'}, {path:'\\\\host\\folder'},
    {path:'\\\\?\\C:\\file'}, {path:'C:private'}, {path:'data:ads'}, {path:path.parse(project).root}
  ]
  for (const invalid of badScan) await assert.rejects(inspect(invalid))
  for (const invalid of [
    null, {status:'missing'}, {issue:'bad'}, {issue:'missing_mask', modality:'T1'}, {query:0}, {query:'  '},
    {modality:'unrecognized'}, {query:'P' + '\r'}, {sessionId:'other'}, {refine:'true'}, {path:demo},
    {folderGroup:'not-a-group'}, {folderGroup:['HGG','LGG']}
  ]) await assert.rejects(filter(invalid))
  assert.deepEqual([scans, filters, approvals], [[], [], []])
})

test('a layout probe cannot escape its workspace via a slash command or a different tool grant', async () => {
  const {defs,manager,approval,approvals,exec,ctx}=setup(path.join(demo,'P001'))
  const outside=path.join(demo,'P002')
  const name='probe_imaging_layout'
  let visits=0
  manager.probe=async ({root})=>{
    assert.equal(root,outside)
    visits++
    return {layoutId:'da10c430-ed6d-4c86-be86-fd3ec19d75cb',files:1,nifti:1,dicom:0,
      blocked:0,levels:[],patterns:[],tokens:[]}
  }
  const invoke=()=>defs.get(name).execute({path:outside},{...exec,name})
  await assert.rejects(invoke(),/授权/)
  assert.equal(approvals[0].toolName,name)
  assert.match(approvals[0].reason,/一次同目录整理/)
  assert.equal(visits,0)
  approval.request=async()=> 'allowed-once'
  await assert.rejects(resolveRoot(ctx,exec.agent,outside,exec.signal),/授权/)
  await assert.rejects(resolveRoot(ctx,exec.agent,outside,exec.signal,{...exec,name:'organize_imaging_data'}),/授权/)
  assert.equal((await invoke()).files,1)
  assert.equal(visits,1)
})

test('workspace membership and single-use approval have distinct boundaries', async () => {
  const p1 = path.join(demo,'P001'), p2 = path.join(demo,'P002')
  const {ctx, approval, approvals, scans, inspect, exec} = setup(p1)
  ctx.workspaceRegistry.list = () => [{path:p2, sessionIds:['session-b']}]
  await assert.rejects(resolveRoot(ctx, exec.agent, p2, exec.signal), /授权/)
  assert.equal(approvals.length, 0)
  await assert.rejects(inspect({path:p2}), /授权/)
  assert.equal(approvals[0].agent, exec.agent)
  assert.equal(approvals[0].callId, exec.callId)
  assert.equal(approvals[0].signal, exec.signal)
  assert.ok(approvals[0].reason.includes(p2))
  for (const answer of ['cancelled', 'unavailable', true, 'allowed', undefined]) {
    approval.request = async () => answer
    await assert.rejects(inspect({path:p2}), /授权/)
  }
  approval.request = async () => { throw Error('hidden failure') }
  await assert.rejects(inspect({path:p2}), /授权/)
  assert.equal(scans.length, 0)
  approval.request = async () => 'allowed-once'
  await inspect({path:p2})
  assert.equal(scans[0].root, p2)
  ctx.get = () => undefined
  await assert.rejects(inspect({path:p2}), /授权/)
  ctx.workspaceRegistry.list = () => [{path:p2, sessionIds:['session-a']}]
  assert.equal(await resolveRoot(ctx, exec.agent, p2, exec.signal), p2)
})

test('only the active local full-access preset authorizes external reads without a prompt',async()=>{
  const {ctx,exec,inspect,approval,approvals,scans}=setup(path.join(demo,'P001'))
  const outside=path.join(demo,'P002')
  const full='danger-full-access'
  let profile=full, mode=full, policy='never'
  const services={
    permissionPresets:{
      current:s=>s===exec.agent.session?profile:undefined,
      resolve:name=>({sandbox:name,approval:'never'})
    },
    sandboxPolicy:{resolve:({session})=>({mode:session===exec.agent.session?mode:'read-only'})},
    approval
  }
  approval.effectivePolicy=s=>s===exec.agent.session?policy:'ask'
  ctx.get=key=>services[key]
  await inspect({path:outside})
  assert.equal(scans[0].root,outside)
  assert.equal(await resolveRoot(ctx,exec.agent,outside,exec.signal),outside)
  assert.equal(approvals.length,0)
  for(const args of [{path:path.parse(outside).root},{path:'../P002'},{path:outside,full:true}])
    await assert.rejects(inspect(args))
  for(const preset of ['workspace-write','read-only','auto','custom',undefined]){
    profile=preset
    await assert.rejects(inspect({path:outside}),/授权/)
    await assert.rejects(resolveRoot(ctx,exec.agent,outside,exec.signal),/授权/)
  }
  profile=full
  mode='workspace-write'
  await assert.rejects(inspect({path:outside}),/授权/)
  mode=full
  policy='ask'
  await assert.rejects(inspect({path:outside}),/授权/)
  assert.equal(approvals.length,7)
  assert.equal(scans.length,1)
})

test('rejects ancestor symlinks, sibling path prefixes, missing folders and ordinary files', async t => {
  const tmp = await mkdtemp(path.join(await realpath(tmpdir()), 'research-data-test-'))
  t.after(() => rm(tmp, {recursive:true, force:true}))
  const cwd = path.join(tmp,'data')
  const outside = path.join(tmp,'data-other')
  await mkdir(cwd)
  await mkdir(path.join(outside, 'sub'), {recursive:true})
  await symlink(outside, path.join(cwd,'link'), process.platform === 'win32' ? 'junction' : 'dir')
  const {inspect, scans} = setup(cwd)
  await assert.rejects(inspect({path:outside}), /授权/)
  await assert.rejects(inspect({path:'link'}), /链接/)
  await assert.rejects(inspect({path:'link/sub'}), /链接/)
  await assert.rejects(inspect({path:'missing'}), /无法访问/)
  await assert.rejects(setup().inspect({path:'demo-data/expected.csv'}), /目录/)
  assert.equal(scans.length, 0)
})

test('missing, remote, child and cancelled sessions never trigger local reads', async () => {
  const {ctx, exec, inspect, scans, filter} = setup()
  await assert.rejects(inspect({path:'demo'}, {...exec, agent:undefined}))
  await assert.rejects(inspect({path:'demo'}, {...exec, host:{id:'remote'}}))
  await assert.rejects(inspect({path:'demo'}, {...exec, signal:AbortSignal.abort()}), {name:'AbortError'})
  exec.agent.session.header.origin = 'subagent'
  await assert.rejects(inspect({path:'demo'}), /主会话/)
  delete exec.agent.session.header.origin
  ctx.workingDirectory.host = () => ({id:'remote'})
  await assert.rejects(filter({}), /本机/)
  assert.equal(scans.length, 0)
})

test('canonical output and errors never include case IDs, paths or arbitrary keys', async () => {
  const {inspect, manager} = setup()
  manager.scan = async () => ({
    ...stats, tableLabels:3, cases:[{id:'private-id'}], path:demo,
    modalityCounts:{...stats.modalityCounts, 'private-id':3}
  })
  assert.deepEqual(await inspect({path:'demo'}), {...stats, tableLabels:3})
  manager.scan = async () => ({...stats, total:'private-id'})
  await assert.rejects(inspect({path:'demo'}), /统计不可用/)
  manager.scan = async () => { throw Error('private-id ' + demo) }
  await assert.rejects(inspect({path:'demo'}), err => !err.message.includes('private-id') && !err.message.includes(demo))
})

test('only fixed labels and internally consistent coverage can be returned',async()=>{
  const {describe,manager}=setup()
  manager.describe=()=>({...stats,fieldCoverage:{'private-value':7,结局:5},
    maskCheckCounts:{'private-type':0,空标注:7}})
  const data=await describe()
  assert.deepEqual(data.fieldCoverage,{结局:5})
  assert.deepEqual(data.maskCheckCounts,{空标注:7})
  manager.describe=()=>({...stats,fieldCoverage:{结局:10}})
  await assert.rejects(describe(),/统计不可用/)
  manager.describe=()=>({...stats,maskCheckCounts:{空标注:6,配对待定:2}})
  await assert.rejects(describe(),/统计不可用/)
})
