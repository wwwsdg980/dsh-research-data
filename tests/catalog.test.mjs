import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {readdir, readFile, realpath, stat} from 'node:fs/promises'
import path from 'node:path'
import {Readable} from 'node:stream'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {createCatalog} from '../catalog.mjs'
import {apply, createService} from '../index.mjs'

const root = await realpath(fileURLToPath(new URL('../demo-data', import.meta.url)))
const rules = {root, required:['T1','T2'], maskFor:'T2', manifest:'expected.csv'}
const ids = report => report.cases.map(c => c.id)

async function fingerprint() {
  const entries = await readdir(root, {recursive:true})
  return Promise.all(entries.sort().map(async name => {
    const file = path.join(root, name)
    const info = await stat(file)
    const hash = info.isFile() ? createHash('sha256').update(await readFile(file)).digest('hex') : null
    return [name, info.mtimeMs, hash]
  }))
}

test('the catalog is read-only, session-scoped and bound to the selected rows', async t => {
  const service = createService({})
  t.after(() => service.close())
  const before = await fingerprint()
  const sessionId = 'first'
  const rpc = (method, args={}) => service.call(method, {sessionId, ...args})
  const report = () => rpc('sessionReport')
  const filter = (filter, refine=false) => service.catalog.filter({sessionId, filter, refine})
  assert.equal(await rpc('sessionStatus'), null)
  await assert.rejects(rpc('sessionReport'), /会话/)
  await assert.rejects(rpc('sessionStatus', {sessionId:''}), /会话/)

  const summary = await service.catalog.scan({sessionId, ...rules})
  assert.deepEqual([summary.total, summary.shown, summary.pass, summary.miss, summary.review], [9,9,3,3,3])
  assert.deepEqual([summary.files, summary.images, summary.masks, summary.tableLabels], [23,16,7,8])
  assert.deepEqual(summary.modalityCounts, {T1:7, T2:8})
  assert.doesNotMatch(JSON.stringify(summary), /P00\d|expected\.csv|nii\.gz|token|demo-data/)
  const first = await report()
  assert.deepEqual(await rpc('sessionStatus'), {revision:first.revision, shown:9, total:9})
  assert.deepEqual(first.labelFields, ['group','outcome'])
  assert.deepEqual(first.coverage, [9,8])
  assert.deepEqual(first.maskValues, [1])
  assert.equal(first.emptyMasks, 1)
  assert.equal(first.missingLabels, 1)
  assert.equal(first.received, 8)
  assert.equal(first.expectedCount, 9)
  assert.equal(first.config.source, 'demo')
  assert.deepEqual(first.cases.find(c => c.id==='P002').tableLabels, [true,true])
  assert.deepEqual(first.cases.find(c => c.id==='P007').tableLabels, [true,false])

  await t.test('preview requires an active token, a listed image and a verified overlay', async () => {
    const p = {token:first.token, image:'P001/T2.nii.gz', mask:'P001/T2_mask.nii.gz'}
    const show = (args={}) => rpc('sessionPreview', {...p,...args})
    const view = await show()
    assert.equal(view.depth, 25)
    for (const field of ['png','overlay']) {
      assert.equal(Buffer.from(view[field], 'base64').subarray(0,8).toString('hex'), '89504e470d0a1a0a')
    }
    const plain = await show({index:0, mask:''})
    assert.equal(plain.index, 0)
    assert.equal(plain.overlay, '')
    for (const args of [
      {token:'unknown'}, {image:'../P001/T2.nii.gz'}, {image:'P001/T1.nii.gz'},
      {mask:'P002/T2_mask.nii.gz'}, {image:'P004/T2.nii.gz', mask:'P004/T2_mask.nii.gz'}
    ]) await assert.rejects(show(args), /清单|配对/)
    for (const index of [-1, 1.25, '1', 25]) await assert.rejects(show({index}), /切片/)
    filter({status:'miss'})
    await assert.rejects(show(), /清单/)
  })

  await t.test('filters replace or refine the view, preserving whole-batch coverage', async () => {
    assert.deepEqual(ids(await report()), ['P003','P007','P009'])
    assert.equal(filter({issue:'missing_label'}, true).shown, 1)
    const subset = await report()
    assert.deepEqual(ids(subset), ['P007'])
    assert.deepEqual(subset.coverage, first.coverage)
    assert.deepEqual(subset.totals, first.totals)
    assert.equal(subset.token, first.token)
    assert.notEqual(subset.revision, first.revision)
    assert.equal(subset.filters.length, 2)
    assert.equal(filter({issue:'has_label'}).shown, 8)
    assert.equal(filter({issue:'no_mask'}).shown, 1)
    assert.deepEqual(ids(await report()), ['P007'])
    filter({issue:'missing_modality', modality:'T1'})
    assert.deepEqual(ids(await report()), ['P003'])
    filter({query:'p004'}, true)
    assert.equal((await rpc('sessionStatus')).shown, 0)
    filter({query:'p004'})
    assert.deepEqual(ids(await report()), ['P004'])
    const current = await rpc('sessionStatus')
    await assert.rejects(rpc('sessionFilter', {revision:first.revision, status:'all'}), /更新/)
    assert.deepEqual(await rpc('sessionStatus'), current)
    const reset = await rpc('sessionFilter', {revision:current.revision, status:'all'})
    assert.equal(reset.shown, 9)
    assert.deepEqual((await report()).filters, [])
  })

  await t.test('a second session does not inherit a roster, token or filter', async () => {
    const second = {sessionId:'second'}
    assert.equal(await rpc('sessionStatus', second), null)
    const discovered = await service.catalog.scan({...second, root})
    assert.deepEqual([discovered.total, discovered.received, discovered.hasManifest, discovered.tableLabels], [9,8,true,8])
    assert.equal((await rpc('sessionReport',second)).config.manifest,'expected.csv')
    const inventory = await service.catalog.scan({...second, root:path.join(root,'P001')})
    assert.equal(inventory.total, 1)
    assert.equal(inventory.tableLabels, null)
    assert.equal(inventory.hasRequirements, false)
    assert.equal(inventory.hasManifest, false)
    await assert.rejects(rpc('sessionPreview', {...second, token:first.token, image:'P001/T2.nii.gz'}), /清单/)
    for (const issue of ['absent_case','missing_label','has_label']) {
      assert.throws(() => service.catalog.filter({...second, filter:{issue}}), /名单|标签/)
    }
    filter({issue:'absent_case'})
    assert.deepEqual(ids(await report()), ['P009'])
    assert.equal((await rpc('sessionStatus', second)).shown, 1)
    assert.equal(filter({issue:'complete_modalities'}).shown,7)
    assert.equal(filter({issue:'usable_mask'}).shown,4)
    assert.equal(filter({issue:'mask_foreground'}).shown,6)
    await service.catalog.scan({sessionId, ...rules, labelColumn:'group'})
    assert.deepEqual((await report()).coverage, [9])
    await assert.rejects(rpc('sessionPreview', {token:first.token, image:'P001/T2.nii.gz'}), /清单/)
    assert.notEqual((await report()).token, first.token)
  })
  assert.deepEqual(await fingerprint(), before)
})

test('DICOM headers, zero-byte files and empty foregrounds are separate and follow the current view', async t=>{
  const sessionId='mixed'
  const dicom=(modality,fileCount)=>({format:'DICOM', modality, fileCount, path:'private/instance.dcm',
    seriesDescription:'private description', seriesNumber:987654})
  const nifti={format:'NIfTI',modality:'T2',shape:[2,2,2],path:'private/T2.nii'}
  const issues=(...codes)=>codes.map(code=>({code,message:'private detail'}))
  const cases=[
    {id:'privateA',images:[dicom('MR',10),dicom('MR',4),nifti],masks:[],
      issues:issues('dicom_inventory','zero_byte','invalid_dicom'),
      fileProblems:{emptyDicom:2,emptyNifti:1,invalidDicom:3}},
    {id:'privateB',images:[dicom('CT',4),dicom('private-modality',1)],masks:[],
      issues:issues('dicom_inventory')},
    {id:'privateC',images:[],masks:[],issues:issues('zero_byte','zero_byte','invalid_dicom'),
      fileProblems:{emptyNifti:2,invalidDicom:1}},
    {id:'privateD',images:[nifti],masks:[{path:'private/roi.nii',labels:[],state:'empty'}],
      issues:issues('empty_mask')}
  ]
  let calls=0
  const catalog=createCatalog({async run(){calls++;return {cases,fileCount:31,labelFields:[]}}},async x=>x,root)
  t.after(()=>catalog.close())
  const report=()=>catalog.rpc('sessionReport',{sessionId})
  const select=async status=>catalog.rpc('sessionFilter',{sessionId,status,revision:(await report()).revision})
  const counts=r=>[r.dicomCases,r.dicomSeries,r.dicomFiles,r.dicomModalities,
    r.zeroByteCases,r.emptyDicom,r.emptyNifti,r.invalidDicomCases,r.invalidDicom]
  const initial=await catalog.scan({sessionId,root})
  assert.deepEqual(counts(initial),[2,4,19,{MR:2,CT:1},2,2,3,2,4])
  assert.deepEqual([initial.images,initial.masks,initial.emptyMasks,initial.modalityCounts],[2,1,1,{T2:2}])
  assert.doesNotMatch(JSON.stringify(initial),/private|seriesDescription|seriesNumber|987654/)
  assert.deepEqual((await report()).dicomTypes,['MR','CT'])
  const zero=await select('zero_byte')
  assert.deepEqual(ids(await report()),['privateA','privateC'])
  assert.deepEqual(counts(zero),[1,2,14,{MR:2},2,2,3,2,4])
  assert.deepEqual(catalog.describe({sessionId}),zero)
  assert.deepEqual(counts((await report()).totals),counts(initial))
  const narrowed=catalog.filter({sessionId,filter:{issue:'dicom_inventory'},refine:true})
  assert.deepEqual(counts(narrowed),[1,2,14,{MR:2},1,2,1,1,3])
  assert.equal((await select('invalid_dicom')).shown,2)
  assert.deepEqual(counts(await select('dicom_inventory')),[2,4,19,{MR:2,CT:1},1,2,1,1,3])
  const empty=catalog.filter({sessionId,filter:{issue:'empty_mask'}})
  assert.deepEqual(counts(empty),[0,0,0,{},0,0,0,0,0])
  assert.equal(empty.emptyMasks,1)
  assert.equal(calls,1)
})

test('filtering never calls the worker and a cancelled replacement preserves the previous scan', async () => {
  const sessionId = 'catalog'
  let calls = 0
  let resume
  const suspended = new Promise(resolve => {resume=resolve})
  const engine = {async run(request) {
    calls++
    assert.equal(request.op, 'scan')
    if (calls===2) await suspended
    return {cases:[{id:'sample', images:[], masks:[], issues:[]}], labelFields:[], fileCount:0}
  }}
  const catalog = createCatalog(engine, async dir => dir, root)
  await catalog.scan({sessionId, root})
  const filter = status => catalog.filter({sessionId, filter:{status}})
  for (const status of ['pass','miss','review','all']) filter(status)
  assert.equal(calls, 1)
  const previous = await catalog.rpc('sessionStatus', {sessionId})
  const controller = new AbortController()
  const replacement = catalog.scan({sessionId, root, signal:controller.signal})
  assert.throws(() => filter('miss'), /正在/)
  await assert.rejects(catalog.scan({sessionId, root}), /进行/)
  controller.abort()
  resume()
  await assert.rejects(replacement, {name:'AbortError'})
  assert.deepEqual(await catalog.rpc('sessionStatus', {sessionId}), previous)
  catalog.close()
  assert.equal(await catalog.rpc('sessionStatus', {sessionId}), null)
})

test('the local slash command publishes to the same owner-only RPC as the pane', async t => {
  let command, route
  const ctx = {
    effect(fn) { const dispose=fn(); if (typeof dispose==='function') t.after(dispose) },
    commands:{register:def => {command=def}},
    on(){},tools:{register(){},guard(){}},skills:{registerProvider:()=>{}},
    webServer:{register:r => {route=r}},
    connection:{admit:req => req.admission},
    workingDirectory:{get:() => path.dirname(root), host:session => session.remote},
    workspaceRegistry:{list:() => []}
  }
  apply(ctx)
  const agent = {session:{id:'local'}}
  const send = (rawInput, session=agent.session) => command.handler({agent:{session}, rawInput})
  async function query(kind, sessionId='local') {
    const body = {type:'client-request', rpcId:'r1', method:'sessionReport', payload:{sessionId}}
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      admission:{peer:{principal:{kind}}}, method:'POST',
      url:route.path+'/sessionReport', headers:{'content-type':'application/json'}
    })
    const res = new EventEmitter()
    res.writeHead = code => assert.equal(code, 200)
    res.end = text => {res.result=JSON.parse(text).result}
    await route.handler(req,res)
    return res.result
  }
  assert.equal(command.name, 'imaging')
  assert.equal(command.recordInput, false)
  for (const input of ['', '全部', '../demo-data', path.parse(root).root, path.resolve(root,'../../no-demo-access')]) {
    assert.equal((await send(input)).kind, 'error')
  }
  assert.equal((await send('示例', {id:'other',remote:true})).kind, 'error')
  const example = await send('示例')
  assert.equal(example.kind, 'success')
  assert.match(example.text, /9\s*\/\s*9/)
  assert.doesNotMatch(example.text, /P00\d|demo-data|expected\.csv/)
  const denied = await query('guest')
  assert.equal(denied.ok, false)
  assert.match(denied.error.message, /所有者/)
  assert.equal((await query('owner','other')).ok, false)
  assert.equal((await query('owner')).value.cases.length, 9)
  for (const [input,expected] of [['缺标签','P007'],['替换 空标注','P005'],['替换 整例未收','P009']]) {
    assert.equal((await send(input)).kind, 'success')
    assert.deepEqual(ids((await query('owner')).value), [expected])
  }
  assert.equal((await send('全部')).kind, 'success')
  assert.equal((await query('owner')).value.cases.length, 9)
  assert.equal((await send('"demo-data"')).kind, 'success')
  const inventory = (await query('owner')).value
  assert.equal(inventory.cases.length, 9)
  assert.deepEqual(inventory.config.required, [])
  assert.equal(inventory.expectedCount, 9)
})
