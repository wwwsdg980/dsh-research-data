import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {createService} from '../index.mjs'
import {createDraft} from '../layout-plan.mjs'
import {registerTools} from '../host-tools.mjs'
import {preparePreviews,previewRequest} from '../catalog.mjs'
import {validPair} from '../research-checks.mjs'

const sessionId='local'
const digest='f'.repeat(64)
const privateNames=/NeverSend|PrivateFilename|SYNTHETIC-|H5_split|\.nii|1\.2\.840\.100|\.dcm(?=\s|$)/
test('weighted private discovery preserves directory totals, zero groups and anonymous hints',()=>{
  const files=[
    {path:'ABC789/1.2.840.345.6/PrivateFilename.dcm',format:'DICOM',instances:61522},
    {path:'ABC789/1.2.840.345.6/Other.dcm',format:'DICOM',instances:4210,zeroByte:true},
    {path:'ABC789/1.2.840.345.6/H5_split_1_1_mask.nii.gz',format:'NIfTI'},
    {path:'XYZ600/1.2.840.334.9/NeverSend.dcm',format:'DICOM',instances:125010,zeroByte:true},
    {path:'XYZ600/1.2.840.334.9/H5_split_1_1_mask.nii.gz',format:'NIfTI',zeroByte:true}]
  const {data}=createDraft('private-root',{files,layoutHash:digest})
  assert.deepEqual([data.files,data.dicom,data.nifti,data.emptyDicom,data.emptyNifti],[190744,190742,2,129220,1])
  assert.equal(data.levels[1].uidHints,190744)
  for(const l of data.levels)assert.deepEqual([l.groups,l.files,l.zeroOnlyGroups,l.partialZeroGroups],[2,190744,1,1])
  assert.doesNotMatch(JSON.stringify(data),/ABC789|XYZ600|PrivateFilename|NeverSend|H5_split|1\.2\.840|private-root/)
})

function fixture(t,engine,turn) {
  const tmp=fs.mkdtempSync(path.join(tmpdir(),'dsh-inventory-'))
  const root=path.join(tmp,'delivery')
  fs.mkdirSync(root)
  const service=createService({},engine,{libraryRoot:path.join(tmp,'library')})
  const c=service.catalog
  const rpc=(method,p={})=>service.call('session'+method,{sessionId,...p})
  const defs=new Map()
  registerTools({tools:{register:d=>defs.set(d.name,d)},workingDirectory:{get:()=>root}},c,
    turn?{definitions:defs,current:()=>turn}:undefined)
  const tool=(name,args={})=>defs.get(name+'_imaging_data').execute(args,
    {agent:{session:{id:sessionId}},signal:new AbortController().signal})
  t.after(()=>{service.close();fs.rmSync(tmp,{recursive:true,force:true})})
  return {root,c,rpc,defs,tool}
}

test('busy progress publishes counts only and is scoped to one session',async t=>{
  let release
  const pending=new Promise(resolve=>{release=resolve})
  const engine={run:async(arg,_signal,notify)=>{
    assert.equal(arg.compactDicom,true)
    notify({phase:'inventory',done:0,total:0,files:27372,emptyFiles:19570,path:'PrivateFilename'})
    notify({phase:'inventory',done:0,total:0,files:15,emptyFiles:900})
    await pending
    return {layoutHash:digest,files:[{path:'ABC789/A.dcm',format:'DICOM',instances:27372}]}
  },close(){}}
  const {root,c,rpc}=fixture(t,engine)
  const running=c.probe({sessionId,root})
  try{
    let status
    for(let n=0;n<100&&!status?.progress;n++) {
      await new Promise(resolve=>setTimeout(resolve,5))
      status=await rpc('Status')
    }
    assert.equal(status.probing,true)
    assert.deepEqual(status.progress,{phase:'inventory',done:0,total:0,files:27372,emptyFiles:19570})
    assert.ok(!(await rpc('Status',{sessionId:'unrelated'}))?.progress)
  }finally{release();await running}
  assert.ok(!(await rpc('Status'))?.progress)
})

test('only a local same-folder stack digest authorizes an uncertain overlay',()=>{
  const image={path:'a/series/a.dcm',format:'DICOM',usable:true,previewable:true,stackKey:digest}
  const mask={path:'a/series/ordinal.nii.gz',state:'unmatched',dicomTrial:image.path,dicomFolderHint:image.path,
    dicomKey:digest,labels:[1],nonzero:1}
  const grant=(overrides={},extra={})=>preparePreviews({cases:[{id:'a',images:[image],masks:[{...mask,...overrides}],issues:[],...extra}]})
  const request={image:image.path,mask:mask.path}
  assert.equal(previewRequest(grant(),request).dicomKey,digest)
  for(const [m,row] of [[{dicomKey:'missing'}],[{path:'a/other/ordinal.nii.gz'}],[{dicomFolderHint:null}],
    [{state:'empty'}],[{}, {sourceConflict:true}],[{}, {identityConflict:true}],[{}, {images:[{...image,usable:false}]}]]){
    const b=grant(m,row)
    assert.ok(!b.data.cases[0].masks[0].dicomTrial)
    assert.throws(()=>previewRequest(b,{...request,mask:m.path||mask.path}))
  }
  assert.ok(!validPair({issues:[]},image,{...mask,state:'dicom',dicomImage:image.path}))
})

test('real scanner, Agent summaries, filters and isolated trial previews agree on incomplete deliveries',async t=>{
  const {root,c,rpc,tool,defs}=fixture(t)
  execFileSync(process.env.DSH_RESEARCH_PYTHON||'python',['-B',fileURLToPath(new URL('./dsh_large_fixture.py',import.meta.url)),root,'37'])
  const p=await c.probe({sessionId,root})
  const result=await tool('organize',{layoutId:p.layoutId,caseLevel:1,labelLevel:0,sequenceLevel:0})
  assert.deepEqual([result.total,result.zeroByteCases,result.zeroOnlyCases,result.usableImageGroups],[4,2,1,2])
  assert.deepEqual([result.dicomReviewGroups,result.dicomReviewMasks,result.dicomOverlayCases,result.confirmedPairGroups],[2,2,0,0])
  assert.doesNotMatch(JSON.stringify(result),privateNames)
  assert.doesNotMatch(defs.get('describe_imaging_data').output.render({},result)[0].text,privateNames)
  const initial=await rpc('Report')
  const [first,second]=initial.cases
  const layer=first.masks[0]
  assert.ok(layer.dicomTrial&&!layer.dicomImage&&!layer.dicomKey&&!first.images[0].stackKey)
  const preview={token:initial.token,mask:layer.path,image:layer.dicomTrial}
  const frame=await rpc('Preview',preview)
  assert.ok(frame.overlay&&frame.png)
  await assert.rejects(rpc('Preview',{...preview,sessionId:'foreign'}))
  await assert.rejects(rpc('Preview',{...preview,image:second.images[0].path}))
  for(const [issue,n] of [['zero_only',1],['partial_zero',1],['zero_byte',2],['dicom_review',2],
    ['usable_image',2],['verified_pair',0],['dicom_overlay',0]]){
    const summary=await tool('filter',{issue,action:'replace'})
    const report=await rpc('Report')
    assert.equal(summary.shown,n,issue)
    assert.equal(report.cases.length,n)
    assert.equal((await tool('describe')).shown,n)
    if(issue==='zero_only')await assert.rejects(rpc('Preview',preview))
    if(issue==='partial_zero')assert.equal(report.cases[0].images[0].unreadableMembers,1)
    if(issue==='dicom_review')assert.equal(summary.dicomReviewMasks,2)
  }
  await c.filter({sessionId,action:'replace',filter:{issue:'partial_zero'}})
  await c.filter({sessionId,action:'add',filter:{issue:'zero_only'}})
  const filtered=await rpc('Report')
  assert.equal(filtered.filters.length,1)
  assert.equal(filtered.cases[0].fileProblems.emptyDicom,37)
})

test('reopening a dataset preserves verified names and isolates conflicting dates from experiment snapshots',async t=>{
  const {root,c,rpc}=fixture(t)
  execFileSync(process.env.DSH_RESEARCH_PYTHON||'python',['-B',fileURLToPath(new URL('./dsh_large_fixture.py',import.meta.url)),root,'named'])
  const {layoutId}=await c.probe({sessionId,root})
  const roleRules=['H5','Q7'].map(word=>({word,role:'roi_code'}))
  const summary=await c.organize({sessionId,plan:{layoutId,caseLevel:1,labelLevel:0,roleRules}})
  assert.deepEqual([summary.roiCodeMasks,summary.dicomReviewMasks,summary.dicomOverlayMasks],[9,7,3])
  const name='本地复查'
  await c.manage({action:'save',sessionId,name})
  const other='reopened'
  const manage=(action,p={})=>c.manage({sessionId:other,action,...p})
  await manage('open',{name})
  const reopened=await rpc('Report',{sessionId:other})
  const [conflict,stable,multi]=reopened.cases
  assert.equal(conflict.masks.filter(m=>m.dicomTrial).length,7)
  assert.ok(conflict.images.every(i=>!i.usable&&i.previewable))
  assert.equal(stable.masks[0].annotationName,'H5_9')
  assert.ok(multi.masks.some(m=>m.labelNames?.length===2))
  const shifted=conflict.masks.find(m=>m.annotationName==='Q7_10')
  assert.ok(shifted.dicomFolderHint&&!shifted.dicomImage&&!shifted.dicomTrial)
  await assert.rejects(rpc('Preview',{sessionId:other,token:reopened.token,mask:shifted.path,image:shifted.dicomFolderHint}))
  const trial=conflict.masks.find(m=>m.annotationName==='Q7_9')
  const params={token:reopened.token,mask:trial.path,image:trial.dicomTrial}
  await assert.rejects(rpc('Preview',params))
  const frame=await rpc('Preview',{...params,sessionId:other})
  assert.ok(frame.overlay)
  assert.equal(frame.index,2)
  await assert.rejects(manage('freeze',{name:'尚待复查'}))
  const plan=await manage('prepareSegmentation',{sequence:'CT'})
  assert.deepEqual([plan.segmentationReady,plan.segmentationSkipped,plan.segmentationUnavailable,
    plan.segmentationExisting],[0,3,1,2])
  const filter=issue=>c.filter({sessionId:other,action:'replace',filter:{issue}})
  assert.equal(filter('dicom_review').shown,1)
  // The multi-layer study has no primary ROI, so it must not count as one selected pair.
  assert.equal(filter('needs_primary').shown,1)
  assert.equal(filter('verified_pair').shown,1)
  assert.equal((await rpc('Report',{sessionId:other})).cases[0].id,stable.id)
  assert.equal(filter('usable_image').shown,2)
  await manage('freeze',{name:'可用影像'})
  const shot=await manage('snapshot',{name:'可用影像'})
  assert.equal(shot.cases.length,2)
  const masks=shot.cases.flatMap(row=>row.images.flatMap(i=>i.masks))
  assert.equal(masks.length,3)
  assert.ok(masks.some(m=>m.annotationName==='H5_9'&&m.nameSource==='roi_code'))
  assert.ok(masks.some(m=>m.labelSource==='nifti_header'&&m.labelNames.length===2))
  assert.doesNotMatch(JSON.stringify(shot.files),/H5_split|Q7_9/)
  assert.equal((await manage('verify',{name:'可用影像'})).unchanged,shot.files.length)
})

test('ROI prefixes require the user to identify that exact code, even when other codes are explained',async t=>{
  const turn={kind:'current',text:''}
  const {root,c,rpc,tool}=fixture(t,undefined,turn)
  execFileSync(process.env.DSH_RESEARCH_PYTHON||'python',['-B',fileURLToPath(new URL('./dsh_large_fixture.py',import.meta.url)),root,'named'])
  const {layoutId}=await c.probe({sessionId,root})
  const apply=(text,...codes)=>{
    turn.text=text
    return tool('organize',{layoutId,caseLevel:1,labelLevel:0,roleRules:codes.map(word=>({role:'roi_code',word}))})
  }
  for(const text of ['', '整理一下这批标注', 'H50 是标注编号', 'H5 是病灶编号吗？', 'H5 不是标注编号',
    'H5 是患者编号，Q7 是标注编号', 'H5 暂不确认。Q7 是病灶编号。']){
    await assert.rejects(apply(text,'H5'),/用户|标注编号/,text)
  }
  const answer=await apply('H5 和 Q7 是病灶编号，不是患者编号。多少套 CT 可以看？','H5','Q7')
  assert.deepEqual([answer.roiCodeMasks,answer.dicomDateReviewMasks],[9,7])
  const report=await rpc('Report')
  assert.equal(report.cases[0].masks.filter(m=>m.dicomTrial).length,7)
  assert.doesNotMatch(JSON.stringify(answer),privateNames)
})
