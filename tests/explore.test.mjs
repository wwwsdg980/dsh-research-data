// Exercise all three consumers of one in-memory catalog without reading a directory.
import assert from 'node:assert/strict'
import test from 'node:test'
import {createCatalog} from '../catalog.mjs'
import {registerCommands} from '../commands.mjs'
import {registerTools} from '../host-tools.mjs'

const trio = ['T1C','T2','T2F']
const id = name => 'synthetic-only-' + name
const rowIds = report => report.cases.map(c => c.id)
const issue = code => ({code, message:'synthetic-only-detail'})
const image = (key, modality) => ({format:'NIfTI', modality, shape:[3,3,3], path:key+'/'+modality+'.nii.gz'})
function sample(name, folderGroup, mods=trio) {
  const key = id(name)
  const images = mods.map(m => image(key, m))
  const masks = images.map(i => ({modality:i.modality, image:i.path, path:i.path+'.mask.nii.gz',
    state:'ok', nonzero:2, labels:[1]}))
  return {id:key, folderGroup, images, masks, issues:[], absent:false}
}
function example() {
  const good = sample('full','HGG')
  good.images.push(image(good.id,'T1'))
  const empty = sample('empty','HGG')
  Object.assign(empty.masks[0], {state:'empty', nonzero:0, labels:[]})
  empty.issues = [issue('empty_mask')]
  const short = sample('short','HGG',['T1C','T2'])
  short.issues = [issue('missing_modality')]
  const review = sample('review','LGG')
  review.issues = [issue('duplicate_source_id')]
  const grid = sample('grid','LGG')
  Object.assign(grid.masks[1], {state:'grid', gridReason:'shape'})
  Object.assign(grid.masks[2], {state:'grid', gridReason:'coordinates'})
  grid.issues = [issue('grid_mismatch'),issue('grid_mismatch')]

  // These three stay in the report but must not dilute the observed sequence denominator.
  const absent = {...sample('absent',null,[]), absent:true, issues:[issue('absent_case')]}
  const dicom = sample('dicom',null,[])
  dicom.images.push({format:'DICOM', modality:'MR', path:'synthetic-only.dcm'})
  dicom.issues = [issue('dicom_inventory')]
  const unknown = sample('unknown',null,['T1'])
  Object.assign(unknown.masks[0], {state:'unmatched', image:''})
  unknown.issues = [issue('unclassified'),issue('unmatched_mask')]
  return [good,empty,short,review,grid,absent,dicom,unknown]
}
function batch(cases=example()) {
  return {cases, fileCount:cases.reduce((n,c) => n+c.images.length+c.masks.length,0),
    labelFields:[], labelCount:0, isRoster:true, expectedCount:cases.length,
    warnings:['synthetic-only-warning'], manifestName:'synthetic-only-roster.csv'}
}
function fixture(t, run=async () => batch()) {
  const calls = []
  const service = createCatalog({run(req, signal) {
    calls.push(req.op)
    return run(req,signal)
  }}, async root => root, '/synthetic-only-demo')
  t.after(() => service.close())
  function bind(sessionId) {
    const rpc = (method, args={}) => service.rpc(method, {sessionId,...args})
    const report = () => rpc('sessionReport')
    const status = () => rpc('sessionStatus')
    return {
      rpc, report, status, sessionId,
      scan: (options={}) => service.scan({sessionId,root:'/synthetic-only-inventory',...options}),
      describe: () => service.describe({sessionId}),
      filter: (filter,refine=false) => service.filter({sessionId,filter,refine}),
      select: async args => rpc('sessionFilter', {revision:(await status()).revision,...args})
    }
  }
  return {service,calls,a:bind('session-A'),b:bind('session-B')}
}

test('describe preserves the view and separates group, image, mask and pair counts', async t => {
  const {a,calls} = fixture(t)
  const initial = await a.scan({required:trio})
  const report = await a.report()
  assert.deepEqual(a.describe(), initial)
  assert.equal((await a.report()).revision, report.revision)
  assert.deepEqual([initial.total,initial.shown,initial.pass,initial.miss,initial.review], [8,8,2,2,4])
  assert.equal(report.cases.find(c=>c.images.some(i=>i.format==='DICOM')).status,'pass')
  assert.deepEqual([initial.files,initial.images,initial.masks,report.dicomSeries], [32,16,15,1])
  assert.deepEqual([initial.inventoryGroups,initial.received,initial.unclassified], [5,6,1])
  assert.deepEqual(initial.folderCounts, {HGG:3,LGG:2})
  assert.deepEqual(initial.sequenceByFolder, {
    HGG:{T1:1,T1C:3,T2:3,T2F:2}, LGG:{T1C:2,T2:2,T2F:2}
  })
  assert.deepEqual(initial.pairedCounts, {T1:0,T1C:4,T2:4,T2F:3})
  assert.deepEqual([initial.completeModalities,initial.completeObserved], [4,4])
  assert.deepEqual([initial.emptyMasks,initial.duplicateGroups,initial.unmatchedFiles], [1,1,1])
  assert.deepEqual([initial.gridMismatch,initial.gridFailures,initial.shapeFailures,initial.coordinateFailures],
    [1,2,1,1])
  assert.deepEqual([initial.usableMasks,initial.usableMaskCases], [11,5])
  assert.equal(initial.hasRequirements, true)
  assert.equal(initial.hasManifest, true)
  assert.equal(initial.tableLabels, null)
  assert.equal(report.cases[0].sequences.T1.readable, true)
  assert.equal(report.cases[0].sequences.T1.paired, false)
  assert.deepEqual(calls, ['scan'])
})

test('observed sequences use five eligible groups and include exactly 80 percent coverage', async t => {
  const {a,b} = fixture(t, async ({root}) => batch(root==='small' ? example().slice(0,4) : example()))
  const initial = await a.scan()
  const report = await a.report()
  assert.deepEqual(report.observed, trio)
  assert.equal(report.missingObserved, 1)
  assert.equal(initial.hasRequirements, false)
  assert.equal(initial.completeModalities, undefined)
  assert.throws(() => a.filter({issue:'complete_modalities'}), /必需序列/)
  await a.select({status:'missing_observed'})
  assert.deepEqual(rowIds(await a.report()), [id('short')])
  assert.equal(a.filter({folderGroup:'LGG'},true).shown, 0)
  const small = await b.scan({root:'small'})
  assert.deepEqual((await b.report()).observed, [])
  assert.equal(small.completeObserved, undefined)
  await assert.rejects(b.select({status:'missing_observed'}), /常见序列/)
  assert.equal(b.describe().shown, 4)
})

test('sessionFilter guards stale revisions and combines per-sequence pairing with folder and review filters', async t => {
  const {a,calls} = fixture(t)
  await a.scan()
  const initial = await a.report()
  const byFolder = await a.select({status:'HGG'})
  assert.equal(byFolder.shown, 3)
  assert.deepEqual(byFolder.folderCounts, {HGG:3})
  await assert.rejects(a.rpc('sessionFilter',{revision:initial.revision, paired:trio}), /更新/)
  assert.equal(a.describe().shown, 3)
  assert.equal(a.filter({paired:['T2F']},true).shown, 2)
  assert.deepEqual(rowIds(await a.report()), [id('full'),id('empty')])
  assert.equal(a.filter({paired:trio, folderGroup:'LGG', status:'review'}).shown, 1)
  assert.deepEqual(rowIds(await a.report()), [id('review')])
  const allPaired = await a.select({paired:trio})
  assert.equal(allPaired.shown, 2)
  assert.equal(allPaired.review, 1, 'unique pairs do not clear a duplicate source ID')
  assert.deepEqual(rowIds(await a.report()), [id('full'),id('review')])
  assert.deepEqual((await a.report()).totals, initial.totals)
  for (const [status, name] of [['duplicate_source_id','review'],['grid_mismatch','grid'],['unmatched_mask','unknown']]) {
    await a.select({status})
    assert.deepEqual(rowIds(await a.report()), [id(name)])
  }
  await assert.rejects(a.select({paired:[]}), /序列/)
  await assert.rejects(a.select({paired:['unknown']}), /序列/)
  assert.equal((await a.select({status:'all'})).shown, 8)
  assert.deepEqual((await a.report()).filters, [])
  assert.deepEqual(calls, ['scan'])
})

test('pair candidates require a unique image, one verified mask, exact ownership and a classified group', async t => {
  const records = ['good','versions','multiple','wrong','unclassified','unreadable','empty'].map(k => sample(k,'HGG',['T2F']))
  const [,versions,multiple,wrong,unclassified,unreadable,empty] = records
  versions.images.push(image(id('alternate'),'T2F'))
  versions.issues.push(issue('multiple_images'))
  multiple.masks.push({...multiple.masks[0], path:'another.nii.gz'})
  multiple.issues.push(issue('multiple_masks'))
  wrong.masks[0].image = 'other.nii.gz'
  unclassified.issues.push(issue('unclassified'))
  unreadable.images[0].shape = []
  unreadable.issues.push(issue('invalid_image'))
  empty.masks[0].nonzero = 0
  empty.masks[0].labels = []
  empty.issues.push(issue('empty_mask'))
  const {a} = fixture(t, async () => batch(records))
  await a.scan()
  const report = await a.report()
  assert.equal(report.cases[5].sequences.T2F.readable, false)
  assert.equal(a.describe().imageErrors, 1)
  await a.select({paired:['T2F']})
  assert.deepEqual(rowIds(await a.report()), [id('good')])
})

test('loading state hides stale results, blocks concurrent writes and releases on cancellation', async t => {
  let wait
  const {a,b} = fixture(t, async () => wait ? await wait : batch())
  await a.scan()
  const old = await a.status()
  let finish
  wait = new Promise(resolve => {finish=resolve})
  const controller = new AbortController()
  const pending = a.scan({signal:controller.signal})
  const loading = await a.status()
  assert.equal(loading.loading, true)
  assert.notEqual(loading.revision, old.revision)
  assert.deepEqual(await a.report(), loading)
  assert.throws(a.describe, /正在更新/)
  await assert.rejects(a.scan(), /进行/)
  await assert.rejects(a.select({status:'review'}), /正在更新|更新/)
  assert.equal(await b.status(), null)
  controller.abort()
  finish(batch())
  await assert.rejects(pending, {name:'AbortError'})
  assert.deepEqual(await a.status(), old)
  await a.scan()
  assert.notEqual((await a.status()).revision, old.revision)
})

test('two sessions cannot share selected rows, tokens, or revision authority', async t => {
  const {a,b} = fixture(t)
  await a.scan()
  const first = await a.report()
  assert.throws(b.describe, /会话/)
  await b.scan()
  const second = await b.report()
  assert.notEqual(second.token, first.token)
  await assert.rejects(b.rpc('sessionFilter', {status:'all',revision:first.revision}), /更新/)
  await assert.rejects(b.rpc('sessionPreview', {token:first.token,image:first.cases[0].images[0].path}), /清单/)
  a.filter({folderGroup:'HGG'})
  b.filter({folderGroup:'LGG'})
  assert.deepEqual(a.describe().folderCounts,{HGG:3})
  assert.deepEqual(b.describe().folderCounts,{LGG:2})
})

test('crop review uses only the recorded offset and never counts as a verified pair', async t => {
  const grid = sample('cropped','HGG',['T2F','T2'])
  grid.issues = [issue('grid_mismatch')]
  const [crop,other] = grid.masks
  Object.assign(crop, {state:'grid',gridReason:'shape',cropOffset:[2,3,1]})
  Object.assign(other, {state:'grid',gridReason:'coordinates'})
  const {a,calls} = fixture(t, async req => req.op==='scan' ? batch([grid]) : req)
  const first = await a.scan()
  assert.deepEqual([first.cropCandidates,first.cropGroups,first.pairedCounts.T2F], [1,1,0])
  assert.equal((await a.select({status:'crop_candidate'})).shown, 1)
  const {token} = await a.report()
  const request = {token,image:crop.image,mask:crop.path}
  await assert.rejects(a.rpc('sessionPreview', request), /清单/)
  await assert.rejects(a.rpc('sessionPreview', {...request,reviewCrop:true,image:other.image,
    mask:other.path,reviewOffset:[0,0,0]}), /清单/)
  const result = await a.rpc('sessionPreview', {...request,reviewCrop:true,reviewOffset:[99,99,99]})
  assert.deepEqual(result.reviewOffset, [2,3,1])
  assert.equal((await a.select({paired:['T2F']})).shown, 0)
  await assert.rejects(a.rpc('sessionPreview', {...request,reviewCrop:true}), /清单/)
  assert.deepEqual(calls,['scan','preview'])
})

test('model-facing summaries strip arbitrary keys and values, including pairedCounts and nested maps', async t => {
  const {service,a,calls} = fixture(t)
  await a.scan()
  const tools = new Map()
  const agent = {session:{id:a.sessionId}}
  const ctx = {tools:{register:def => tools.set(def.name,def)}, workingDirectory:{}}
  const manager = {...service, describe(options) {
    const summary = service.describe(options)
    return {...summary, id:id('hidden'),path:'/synthetic-only-private', revision:'synthetic-only-revision',
      pairedCounts:{...summary.pairedCounts, [id('hidden')]:7},
      folderCounts:{...summary.folderCounts, [id('hidden')]:1},
      sequenceByFolder:{...summary.sequenceByFolder, HGG:{...summary.sequenceByFolder.HGG, [id('hidden')]:1}}}
  }}
  registerTools(ctx, manager)
  const call = async (name, args) => {
    const tool = tools.get(name)
    const value = await tool.execute(args,{agent, signal:new AbortController().signal, name})
    const text = tool.output.render(args,value)[0].text
    assert.doesNotMatch(text,/synthetic-only|nii\.gz|session-A|revision|warning/)
    assert.deepEqual(JSON.parse(text), value)
    return value
  }
  const overview = await call('describe_imaging_data',{})
  assert.deepEqual(overview, a.describe())
  assert.deepEqual(overview.pairedCounts,{T1:0,T1C:4,T2:4,T2F:3})
  const paired = await call('filter_imaging_data',{paired:trio,folderGroup:'HGG'})
  assert.equal(paired.shown, 1)
  assert.deepEqual(paired.pairedCounts,{T1:0,T1C:1,T2:1,T2F:1})
  await assert.rejects(call('filter_imaging_data',{paired:['T2F','T2F']}))
  manager.describe = () => ({...overview, pairedCounts:{T2F:id('hidden')}})
  await assert.rejects(call('describe_imaging_data',{}), /统计不可用/)
  assert.deepEqual(calls, ['scan'])
})

test('slash commands apply single or joint pairs to the existing catalog without rescanning', async t => {
  const {a,service,calls} = fixture(t)
  await a.scan()
  let command
  registerCommands({commands:{register:def => {command=def}}, workingDirectory:{}}, service)
  const run = rawInput => command.handler({rawInput, agent:{session:{id:a.sessionId}}})
  for (const [input, expected] of [
    ['配对 T2F',['full','empty','review']],
    ['配对 T1C+T2+T2F',['full','review']],
    ['配对 t1c、t2，t2f',['full','review']],
    ['缺常见序列',[]],
    ['替换 缺常见序列',['short']]
  ]) {
    const response = await run(input)
    assert.equal(response.kind, 'success')
    assert.ok(response.text.includes(expected.length+' / 8'))
    assert.deepEqual(rowIds(await a.report()), expected.map(id))
  }
  assert.equal((await run('配对 UNKNOWN')).kind,'error')
  assert.equal((await run('全部')).kind,'success')
  assert.equal(a.describe().shown,8)
  assert.deepEqual(calls,['scan'])
})
