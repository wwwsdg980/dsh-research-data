import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {copyFile,mkdtemp,realpath,rename,rm,writeFile} from 'node:fs/promises'
import {createService} from '../index.mjs'
import {registerTools} from '../host-tools.mjs'
import {preparePreviews,previewRequest} from '../catalog.mjs'

test('only a nonempty candidate with a scan grant for this local series permits a trial',()=>{
  const image='private/ct.dcm', stackKey='a'.repeat(64), dicomKey='b'.repeat(64)
  const candidate=(path,extra)=>({format:'NIfTI',maskCandidate:true,candidateNonzero:6,
    path,dicomImage:image,dicomKey,...extra})
  const {data,previews}=preparePreviews({cases:[
    {id:'one',masks:[],images:[candidate('ok'),candidate('no-key',{dicomKey:''}),
      candidate('empty',{candidateNonzero:0}),candidate('ordinary',{maskCandidate:false}),
      {format:'DICOM',path:image,previewable:true,stackKey}]},
    {id:'two',masks:[],images:[candidate('cross-case')]}
  ]})
  assert.doesNotMatch(JSON.stringify(data),/dicomKey|stackKey|[ab]{64}/)
  assert.deepEqual(data.cases.flatMap(c=>c.images).filter(i=>i.dicomImage).map(i=>i.path),['ok'])
  const preview=mask=>previewRequest({root:'local',previews,config:{}},{image,mask})
  assert.equal(preview('ok').dicomKey,dicomKey)
  for(const bad of ['empty','ordinary','no-key','cross-case']) assert.throws(()=>preview(bad),/配对/)
})

test('mixed phase folders keep label zero and scoped DICOM previews through corrections and undo',async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'dsh-dicom-trial-')))
  const service=createService({})
  t.after(async()=>{service.close();await rm(root,{recursive:true,force:true})})
  const uid='1.2.3.4.5', id='Case001', folder=path.join(root,id,'动脉期')
  execFileSync(process.env.DSH_RESEARCH_PYTHON||'python',['-B',
    fileURLToPath(new URL('./dsh_dicom_fixture.py',import.meta.url)),folder,
    JSON.stringify([{uid,description:'CT',number:'1'}])])
  const file=name=>path.join(folder,uid,name+'.nii.gz')
  await rename(file('aligned_mask'),file('瘤周12mm'))
  await rename(file('sparse_mask'),file('瘤周8毫米'))
  await copyFile(file('瘤体'),file('瘤周5mm复核'))
  const companion=Buffer.alloc(38)
  companion.writeUInt32BE(0x00051607,0)
  companion.writeUInt32BE(131072,4)
  companion.writeUInt16BE(1,24)
  await writeFile(file('瘤周15mm'),companion)
  await writeFile(path.join(root,'clinical_index.csv'),'patient_id,label\nCase001,0\n')
  const defs=new Map(),sessionId='one'
  let text=''
  registerTools({tools:{register:d=>defs.set(d.name,d)},workingDirectory:{get:()=>root}},
    service.catalog,{definitions:defs,current:()=>({kind:'current',text})})
  const tool=(name,args={})=>defs.get(name).execute(args,
    {agent:{session:{id:sessionId}},signal:new AbortController().signal})
  const probe=()=>service.catalog.probe({root,sessionId})
  const edit=(p,changes={})=>tool('organize_imaging_data',{layoutId:p.layoutId,caseLevel:1,labelLevel:0,...changes})
  const rpc=(method,args={})=>service.call('session'+method,{sessionId,...args})
  const p=await probe()
  assert.equal(p.candidateMasks,5)
  assert.equal(p.candidateMaskSidecars,1)
  const peri=p.tokens.find(t=>t.concept==='PERITUMOR')
  assert.equal(peri.nameFiles,4)
  const initial=await edit(p)
  assert.deepEqual(initial.candidateKinds,{TUMOR:1,PERITUMOR:3,UNSPECIFIED:1})
  const rendered=JSON.parse(defs.get('organize_imaging_data').output.render({},initial)[0].text)
  assert.deepEqual(rendered.candidateKinds,{'肿瘤相关':1,'瘤周相关':3,'无明确命名线索':1})
  assert.deepEqual([initial.dicomCandidateOverlays,initial.dicomCandidateGroups,initial.dicomOverlayMasks,
    initial.confirmedPairGroups,initial.tableLabels,initial.tableMatched],[5,1,0,0,1,1])
  assert.doesNotMatch(JSON.stringify(initial),/Case001|tableValues|clinical_index|瘤周|\.dcm|\.nii|dicomKey/)
  const report=await rpc('Report'), row=report.cases[0]
  assert.deepEqual(row.tableValues,['0'])
  assert.deepEqual(report.binaryLabels,[[1,0]])
  const m=row.images.find(i=>i.dicomImage)
  const request={token:report.token,image:m.dicomImage,mask:m.path}
  assert.ok((await rpc('Preview',request)).overlay)
  assert.equal((await tool('simulate_imaging_data',{issue:'dicom_overlay'})).shown,0)
  const filtered=await tool('filter_imaging_data',{issue:'dicom_candidate'})
  assert.equal(filtered.shown,1)
  assert.notEqual((await rpc('Report')).revision,report.revision)
  const next=await probe()
  text='将瘤周5mm确认为标注'
  await assert.rejects(edit(next,{roleRules:[{concept:'PERITUMOR',role:'mask'}]}),/距离/)
  const exact=await edit(next,{roleRules:[{word:'瘤周5mm',role:'mask'}]})
  assert.deepEqual([exact.dicomOverlayMasks,exact.dicomCandidateOverlays],[1,4])
  assert.equal(exact.candidateKinds.PERITUMOR,2)
  await assert.rejects(rpc('Preview',request),/清单/)
  assert.deepEqual((await rpc('Report')).cases[0].tableValues,['0'])
  text='撤销刚才的指定'
  const undone=await edit(await probe(),{undoCorrection:true})
  assert.deepEqual([undone.dicomCandidateOverlays,undone.dicomOverlayMasks],[5,0])
  text='瘤周都是标注'
  const all=await edit(await probe(),{roleRules:[{concept:'PERITUMOR',role:'mask'}]})
  assert.deepEqual([all.dicomOverlayMasks,all.dicomCandidateOverlays],[3,2])
  assert.deepEqual(all.candidateKinds,{TUMOR:1,UNSPECIFIED:1})
  assert.deepEqual((await rpc('Report')).filters,[{issue:'dicom_candidate'}])
})
