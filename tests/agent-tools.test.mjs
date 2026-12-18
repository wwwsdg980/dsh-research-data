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

function setup(cwd = project) {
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
  registerTools(ctx, manager)
  const inspect = (args, invocation = exec) => defs.get(exec.name).execute(args, invocation)
  const describe = (args = {}, invocation = exec) =>
    defs.get('describe_imaging_data').execute(args, {...invocation, name:'describe_imaging_data'})
  const filter = args => defs.get('filter_imaging_data').execute(args, {...exec, name:'filter_imaging_data'})
  return {ctx, defs, scans, filters, descriptions, approvals, approval, manager, exec, inspect, describe, filter}
}

test('native tool definitions, local session identity and example defaults', async () => {
  const {defs, scans, ctx, exec, inspect} = setup(path.join(demo, 'P001'))
  assert.deepEqual([...defs.keys()], ['inspect_imaging_data', 'describe_imaging_data', 'filter_imaging_data','probe_imaging_layout','organize_imaging_data'])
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
  assert.deepEqual(defs.get('describe_imaging_data').parameters, {
    type:'object', properties:{}, additionalProperties:false
  })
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
  await filter({})
  assert.deepEqual(filters[0], {sessionId:'session-a', signal:exec.signal, filter:{}, refine:false})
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
