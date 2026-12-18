import assert from 'node:assert/strict'
import {realpath} from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {createService, safeRoot} from '../index.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const demo = path.join(project, 'demo-data')
const request = {
  source: 'test-workspace', sub: 'demo-data',
  required: ['T1', 'T2'], maskFor: 'T2', manifest: 'expected.csv'
}
const normal = data => data.cases.filter(c => !c.absent && !c.issues.length).map(c => c.id).sort()
const row = (data, id) => data.cases.find(c => c.id === id)
const issueCodes = (data, id) => row(data, id).issues.map(issue => issue.code)

function checkPng(encoded, colorType) {
  const bytes = Buffer.from(encoded, 'base64')
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR')
  assert.equal(bytes.readUInt32BE(16), 176)
  assert.equal(bytes.readUInt32BE(20), 176)
  assert.equal(bytes[25], colorType) // 0 = grayscale image, 6 = RGBA overlay
  assert.equal(bytes.subarray(-8, -4).toString('ascii'), 'IEND')
}

test('safeRoot resolves only real directories inside the workspace', async () => {
  assert.equal(await safeRoot(project, './demo-data/P001'), await realpath(path.join(demo, 'P001')))
  assert.equal(await safeRoot(project, 'demo-data\\P002'), await realpath(path.join(demo, 'P002')))
  for (const sub of ['..', 'demo-data/../engine', 'demo-data\\..\\engine', '/engine',
    'C:\\data', '\\\\server\\share', 'demo-data\0', 'demo-data/expected.csv']) {
    await assert.rejects(safeRoot(project, sub), {name: 'Error'}, JSON.stringify(sub))
  }
  await assert.rejects(safeRoot('relative'))
  await assert.rejects(safeRoot(path.parse(project).root))
})

test('both preview APIs authorize DICOM only from the scan and ignore client-supplied digests',async t=>{
  const root=await realpath(demo), sessionId='synthetic', layout={caseLevel:1,labelLevel:0}
  const image='caseA/series/001.dcm', mask='caseA/roi.nii.gz', other='caseA/other.dcm'
  const stackKey='a'.repeat(64),dicomKey='b'.repeat(64),forged='e'.repeat(64)
  const series=(path,key=stackKey,previewable=true)=>({path,format:'DICOM',fileCount:4,
    modality:'MR',previewable,stackKey:key,seriesDescription:'private',seriesNumber:12345})
  const cases=[
    {id:'caseA',images:[series(image),series(other,'d'.repeat(64)),
      series('off.dcm',stackKey,false),series('missing.dcm',''),series('upper.dcm','B'.repeat(64)),
      series('short.dcm','c'.repeat(63)),series('array.dcm',[stackKey]),
      {format:'NIfTI',path:'caseA/T2.nii',modality:'T2',shape:[2,2,2],stackKey}],
      masks:[
        {path:mask,state:'limit',dicomImage:image,dicomKey},
        {path:'hint.nii',dicomFolderHint:image,dicomKey},
        {path:'bad.nii',dicomImage:image,dicomKey:dicomKey+'0'},
        {path:'no-key.nii',dicomImage:image},
        {path:'legacy.nii',image,state:'ok'},
        {path:'caseA/T2_mask.nii',image:'caseA/T2.nii',state:'ok'}
      ],issues:[{code:'dicom_inventory'}]},
    {id:'caseB',images:[series('caseB/001.dcm')],masks:[{path:'caseB/roi.nii',dicomImage:image,dicomKey}],
      issues:[{code:'dicom_inventory'}]}
  ]
  const previews=[]
  const service=createService({}, {close(){},async run(req){
    if (req.op==='scan') return {cases,fileCount:40,labelFields:[],warnings:[]}
    previews.push(req)
    return {index:req.index}
  }})
  t.after(()=>service.close())
  const summary=await service.catalog.scan({sessionId,root},{layout})
  assert.doesNotMatch(JSON.stringify(summary),/private|caseA|12345|\.dcm|stackKey|dicomKey|[ab]{64}/)
  const report=await service.call('sessionReport',{sessionId})
  assert.deepEqual([report.totals.dicomPreviewableSeries,report.totals.dicomOverlayMasks],[3,1])
  const withOverlay=await service.call('sessionFilter',{sessionId,revision:report.revision,status:'dicom_overlay'})
  assert.deepEqual([withOverlay.shown,withOverlay.dicomOverlayCases,withOverlay.dicomOverlayMasks],[1,1,1])
  service.catalog.filter({sessionId,filter:{status:'all'}})
  const legacy=await service.call('scan',{source:'demo'})
  for (const [method,data] of [['sessionPreview',report],['preview',legacy]]) {
    assert.doesNotMatch(JSON.stringify(data),/stackKey|dicomKey|[ab]{64}/)
    assert.equal(data.cases[0].masks[0].dicomImage,image)
    assert.equal(data.cases[0].masks[1].dicomFolderHint,image)
    assert.equal(data.cases[0].masks[2].dicomImage,undefined)
    // Mutating the UI result cannot promote the directory hint into a grant.
    Object.assign(data.cases[0].masks[1],{dicomImage:image,dicomKey:forged})
    const request={sessionId,token:data.token,image,mask,index:2,root:'fake',stackKey:forged,
      dicomKey:forged,reviewOffset:[9,9,9],layout:{caseLevel:8}}
    const show=overrides=>service.call(method,{...request,...overrides})
    const base={op:'preview',root,index:2,...(method==='sessionPreview'?{layout}:{})}
    await show()
    assert.deepEqual(previews.at(-1),{...base,image,mask,stackKey,dicomKey})
    await show({mask:'',index:null})
    assert.deepEqual(previews.at(-1),{...base,image,mask:'',index:null,stackKey,dicomKey:''})
    await show({image:'caseA/T2.nii',mask:'caseA/T2_mask.nii'})
    assert.deepEqual(previews.at(-1),{...base,image:'caseA/T2.nii',mask:'caseA/T2_mask.nii'})
    const before=previews.length
    for (const bad of [
      {token:method==='preview'?report.token:legacy.token},{image:other},{image:'../outside.dcm'},
      {image:'caseA/series/002.dcm',mask:''},{image:'caseB/001.dcm'},{reviewCrop:true},
      {mask:'hint.nii'},{mask:'bad.nii'},{mask:'no-key.nii'},{mask:'caseB/roi.nii'},
      {mask:'legacy.nii'},{mask:'caseA/T2_mask.nii'},{image:'caseA/T2.nii'},{mask:null},
      ...['off.dcm','missing.dcm','upper.dcm','short.dcm','array.dcm'].map(image=>({image,mask:''}))
    ]) await assert.rejects(show(bad),/清单/)
    await assert.rejects(show({index:100000}),/切片/)
    assert.equal(previews.length,before)
  }
  service.catalog.filter({sessionId,filter:{query:'caseB'}})
  await assert.rejects(service.call('sessionPreview',{sessionId,token:report.token,image,mask}),/清单/)
})

test('host service with the synthetic collection and a real Python worker', async t => {
  const workspace = {id: request.source, title: '研究工作区', path: project}
  const registry = {
    list: () => [workspace],
    get: id => id === workspace.id ? workspace : undefined
  }
  const service = createService({get: name => name === 'workspaceRegistry' ? registry : undefined})
  const scan = (opts = {}, signal) => service.call('scan', {...request, ...opts}, signal)
  const preview = opts => service.call('preview', opts)
  let first
  try {
    await t.test('only registered workspaces and valid relative inputs are admitted', async () => {
      const sources = await service.call('sources')
      assert.equal(sources.native, false)
      assert.deepEqual(sources.items, [workspace])
      await assert.rejects(service.call('pick'), /工作区/)
      await assert.rejects(scan({source: 'unknown'}), /工作区/)
      await assert.rejects(scan({sub: '../demo-data'}), /相对/)
      await assert.rejects(scan({manifest: '../expected.csv'}), /名单/)
      await assert.rejects(scan({required: ['T1', '../T2']}), /模态/)
      await assert.rejects(scan({choices: {'P006/T2_mask.nii.gz': '../other.nii.gz'}}), /配对/)
    })

    first = await scan()
    const p1 = {token: first.token, image: 'P001/T2.nii.gz', mask: 'P001/T2_mask.nii.gz'}
    await t.test('roster adds only the absent case and preserves image and outcome issues', async () => {
      assert.ok(first.token)
      assert.equal(first.expectedCount, 9)
      assert.equal(first.fileCount, 23)
      assert.equal(first.cases.length, 9)
      assert.deepEqual(normal(first), ['P001', 'P002', 'P008'])
      assert.deepEqual(first.cases.filter(c => c.absent).map(c => c.id), ['P009'])
      assert.equal(first.cases.some(c => c.outsideRoster), false)
      for (const [id, code] of Object.entries({
        P003: 'missing_modality', P004: 'grid_mismatch', P005: 'empty_mask',
      P006: 'ambiguous_mask', P009: 'absent_case'
    })) assert.deepEqual(issueCodes(first, id), [code], id)
    assert.deepEqual(issueCodes(first,'P007'),['missing_mask','missing_label'])
      assert.deepEqual(row(first, 'P001').masks[0].labels, [1])
      assert.equal(row(first, 'P001').masks[0].image, p1.image)
      const unlisted = await scan({source: 'demo', sub: '', manifest: ''})
      assert.equal(unlisted.expectedCount, null)
      assert.equal(unlisted.cases.length, 8)
      assert.equal(row(unlisted, 'P009'), undefined)
      await assert.rejects(scan({manifest: 'missing.csv'}), /名单/)
    })

    await t.test('preview returns grayscale and overlay PNGs with a valid native slice', async () => {
      const [paired, plain] = await Promise.all([
        preview(p1), preview({...p1, mask: '', index: 0})
      ])
      assert.equal(paired.depth, 25)
      assert.equal(paired.index, 12)
      checkPng(paired.png, 0)
      checkPng(paired.overlay, 6)
      assert.equal(plain.index, 0)
      assert.equal(plain.overlay, '')
      checkPng(plain.png, 0)
      assert.notEqual(plain.png, paired.png)
    })

    await t.test('preview rejects foreign paths, incorrect pairs, invalid slices and changed roots', async () => {
      for (const override of [
        {token: 'unknown'}, {image: '../T2.nii.gz'}, {image: p1.mask},
        {mask: 'P002/T2_mask.nii.gz'}, {image: 'P007/T2.nii.gz'}
      ]) await assert.rejects(preview({...p1, ...override}), /清单|扫描/)
      for (const index of [-1, 1.5, '0', 25]) {
        await assert.rejects(preview({...p1, index}), /切片/)
      }
      await assert.rejects(preview({...p1, image: 'P001/T1.nii.gz'}), /模态|清单|配对/)
      // Both the host allowlist and the worker's grid check can reject an unsafe overlay.
      for (const [id, reason] of [['P004', /网格|清单|配对/], ['P005', /前景|清单|配对/]]) {
        await assert.rejects(preview({
          token: first.token, image: id + '/T2.nii.gz', mask: id + '/T2_mask.nii.gz'
        }), reason)
      }
      // A changed workspace with the same ID must not inherit the old token.
      let other
      try {
        workspace.path = demo
        other = await scan({sub: ''})
      } finally {
        workspace.path = project
      }
      await assert.rejects(preview({...p1, token: other.token}), /目录已改变/)
    })

    await t.test('bad selections do not resolve ambiguity or invalidate the previous review', async () => {
      const mask = 'P006/T2_mask.nii.gz'
      const candidates = row(first, 'P006')
      assert.equal(candidates.masks[0].state, 'ambiguous')
      assert.equal(candidates.masks[0].image, '')
      assert.deepEqual(candidates.images.filter(i => i.modality === 'T2').map(i => i.path).sort(),
        ['P006/T2_a.nii.gz', 'P006/T2_b.nii.gz'])
      for (const image of [p1.image, 'P006/T1.nii.gz', 'P006/T2_missing.nii.gz']) {
        await assert.rejects(scan({choices: {[mask]: image}}), /人工对应|配对/)
      }
      checkPng((await preview(p1)).overlay, 6)
      assert.deepEqual(issueCodes(await scan(), 'P006'), ['ambiguous_mask'])
      const image = 'P006/T2_b.nii.gz'
      await assert.rejects(preview({token: first.token, image, mask}), /清单|配对/)
      const resolved = await scan({choices: {[mask]: image}})
      await assert.rejects(preview({token: resolved.token, image: 'P006/T2_a.nii.gz', mask}), /清单|配对/)
      assert.notEqual(resolved.token, first.token)
      assert.deepEqual(normal(resolved), ['P001', 'P002', 'P006', 'P008'])
      const linked = row(resolved, 'P006').masks[0]
      assert.equal(linked.state, 'ok')
      assert.equal(linked.image, image)
      checkPng((await preview({token: resolved.token, image, mask})).overlay, 6)
      // Manual selection never overrides spatial QC.
      const mismatch = await scan({choices: {'P004/T2_mask.nii.gz': 'P004/T2.nii.gz'}})
      assert.deepEqual(issueCodes(mismatch, 'P004'), ['grid_mismatch'])
    })

    await t.test('a pre-cancelled task leaves the worker usable', async () => {
      await assert.rejects(scan({}, AbortSignal.abort()), /取消/)
      checkPng((await preview(p1)).png, 0)
    })
  } finally {
    service.close()
  }
  await assert.rejects(preview({token: first.token, image: 'P001/T2.nii.gz'}), /清单|扫描/)
  await assert.rejects(scan(), /取消/)
})
