import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,copyFileSync,mkdirSync,writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import review from './fixtures/review.cjs'
import {createService} from '../index.mjs'
import {registerTools} from '../host-tools.mjs'
import {imagingIntent} from '../imaging-turns.mjs'

const sandbox=mkdtempSync(path.join(os.tmpdir(),'dsh-064-'))
test.after(()=>rmSync(sandbox,{recursive:true,force:true}))
const sample=review(sandbox)
const service=createService({})
test.after(()=>service.close())
const {catalog}=service
const ids=report=>report.cases.map(c=>c.id).sort()
const defs=new Map()
let turn
registerTools({tools:{register:d=>defs.set(d.name,d)},workingDirectory:{get:()=>sandbox}},catalog,
  {definitions:defs,current:()=>turn})

function scope(n,root=sample(n)) {
  const sessionId='fixture-'+n
  const rpc=(method,args={})=>service.call('session'+method,{sessionId,...args})
  const report=()=>rpc('Report')
  const probe=()=>catalog.probe({sessionId,root})
  const organize=async(plan={},profile)=>catalog.organize({sessionId,
    plan:{layoutId:(profile||await probe()).layoutId,caseLevel:1,labelLevel:0,...plan}})
  const filter=async filter=>{
    catalog.filter({sessionId,action:'replace',filter})
    return ids(await report())
  }
  const call=async (name,args={},text='')=>{
    turn={kind:'current',text}
    return defs.get(name).execute(args,{agent:{session:{id:sessionId}},signal:new AbortController().signal})
  }
  const edit=async(p,plan,text)=>call('organize_imaging_data',
    {layoutId:p.layoutId,caseLevel:1,labelLevel:0,...plan},text)
  return {rpc,probe,organize,report,filter,edit,call,sessionId}
}

for(const n of [1,2,3,14])test('review '+n+' · protect full IDs, visits and dates through preview and export',async()=>{
  const a=scope(n)
  for(const caseLevel of [n===1?-1:1,0]){
    const s=await a.organize({caseLevel})
    const r=await a.report()
    if(n===1)assert.deepEqual(ids(r),['PT-001','PT-002'])
    if(n===3)assert.equal(s.total,2)
    assert.equal(s.confirmedPairGroups,0)
    assert.ok(r.cases.flatMap(c=>c.masks).every(m=>m.state!=='ok'&&!m.eligible?.length))
    assert.equal((await a.call('simulate_imaging_data',{paired:['T2']})).shown,0)
    assert.equal((await a.report()).revision,r.revision)
    const {path:image}=r.cases.flatMap(c=>c.images)[0]
    const {path:mask}=r.cases.flatMap(c=>c.masks)[0]
    await assert.rejects(a.rpc('Preview',{token:r.token,image,mask}),/配对/)
    assert.deepEqual(await a.filter({paired:['T2']}),[])
    assert.deepEqual(ids(await a.rpc('ExportSnapshot',{revision:r.revision,token:r.token})),[])
    await a.call('filter_imaging_data',{action:'clear'})
  }
})

test('review 04 · unrelated DICOM cannot lend its study to NIfTI, even after filtering',async()=>{
  const a=scope(4)
  const s=await a.organize()
  assert.deepEqual([s.pendingStudyGroups,s.dualPhaseGroups,s.pairedPhaseGroups],[3,0,0])
  const r=await a.report()
  assert.ok(r.cases.flatMap(c=>c.images).filter(i=>i.format==='NIfTI').every(i=>!i.studyKey))
  for(const phase of ['arterial_paired','venous_paired']) assert.equal((await a.filter({phase})).length,3)
  for(const phase of ['dual','dual_paired'])assert.deepEqual(await a.filter({phase}),[])
})

test('review 05 · auxiliary and zero volumes, Chinese visits, positive control after confirmation',async()=>{
  const a=scope(5)
  await a.organize()
  assert.deepEqual(await a.filter({phase:'venous_paired'}),[])
  assert.deepEqual(await a.filter({paired:['T2']}),[])
  const rows=await a.filter({issue:'usable_image'})
  assert.ok(!rows.some(id=>/^P00[2-5]/.test(id)))
  await a.organize({roleRules:[{word:'辅助甲',role:'image',phase:'venous'}]})
  assert.deepEqual(await a.filter({phase:'venous_paired'}),['P002'])
})

for(const n of [6,7,11,12])test('review '+n+' · split overlap by subject, study or series, never visit name alone',async()=>{
  const a=scope(n)
  for(const caseLevel of n>=11?[0,2]:[2]) {
    const s=await a.organize({caseLevel,splitLevel:1})
    const expected=n===12?0:2
    assert.equal(s.splitOverlapGroups,expected)
    if(n<=7)assert.deepEqual([s.overlapStudyGroups,s.overlapSeriesGroups,s.overlapPatientGroups],[2,2,n===7?2:0])
    assert.equal((await a.filter({issue:'split_overlap'})).length,expected)
    assert.ok((await a.report()).cases.every(c=>c.overlapReasons?.length))
    assert.doesNotMatch(JSON.stringify(await a.call('describe_imaging_data')),/patientKey|studyUidKey|1\.2\.34|a01|A10/)
  }
})

test('review 08 · decline an expanded scope, confirm arterial only, undo without losing the filter',async()=>{
  const a=scope(8)
  const first=await a.organize()
  assert.equal(first.maskCandidates,4)
  assert.deepEqual(await a.filter({phase:'arterial_paired'}),[])
  const initial=await a.report()
  const text='仅动脉期的瘤体是标注'
  const p=await a.probe()
  const tool=defs.get('probe_imaging_layout')
  assert.doesNotMatch(tool.output.render({},p)[0].text,/瘤体|P001|TUMOR/)
  const code=p.tokens.find(t=>t.concept==='TUMOR').code
  await assert.rejects(a.edit(p,{maskCodes:[code]},text),/范围/)
  await assert.rejects(a.edit(p,{roleRules:[{code,role:'mask'}]},'盘点一下这个目录'),/确认文件用途/)
  await assert.rejects(a.edit(p,{roleRules:[{code,phase:'arterial',role:'mask'}]},
    '只将 P001 动脉期的瘤体确认为标注，其余不动'),/病例范围/)
  await assert.rejects(a.edit(p,{roleRules:[{code,phase:'venous',role:'mask'}]},
    '仅动脉期的瘤体是标注，静脉期先不要确认'),/范围/)
  await assert.rejects(a.edit(p,{roleRules:[{code,phase:'venous',role:'mask'}]},text),/范围/)
  await assert.rejects(a.edit(p,{roleRules:[{word:'私有',phase:'arterial',role:'mask'}]},text),/用户/)
  const result=await a.edit(p,{roleRules:[{code,phase:'arterial',role:'mask'}]},text)
  assert.deepEqual([result.shown,result.masks,result.maskCandidates,result.venousPairGroups],[2,2,2,0])
  assert.equal(result.corrections.roleRules[0].phase,'arterial')
  assert.deepEqual(result.phaseFiles,{arterial:{images:2,candidates:0,masks:2},venous:{images:2,candidates:2,masks:0}})
  assert.doesNotMatch(JSON.stringify(result),/瘤体|P00\d/)
  const changed=await a.report()
  assert.deepEqual(changed.filters,initial.filters)
  assert.ok(changed.cases.every(c=>c.masks[0].phase==='arterial' && c.masks[0].roleConfirmed))
  const undo=await a.edit(await a.probe(),{undoCorrection:true},'撤销刚才的用途纠正')
  assert.equal(undo.shown,0)
  assert.deepEqual((await a.report()).filters,initial.filters)
  const all=await a.call('filter_imaging_data',{action:'clear'})
  assert.deepEqual([all.masks,all.maskCandidates],[0,4])
})

test('review 09 · distinguish repeated branches, bind user literals, keep same-study pending',async()=>{
  const a=scope(9)
  const p=await a.probe()
  assert.equal(new Set(p.patterns.map(x=>x.pattern)).size,3)
  for(const caseLevel of [0,1]){
    const s=await a.organize({caseLevel})
    assert.deepEqual([s.total,s.phaseGroups,s.pendingLevel,s.branchesPerCase,s.review],[2,0,2,3,2])
  }
  const phaseRules=['plain','arterial','venous'].map((phase,i)=>({phase,folder:'ABC'[i],level:2}))
  const before=await a.probe()
  await assert.rejects(a.edit(before,{phaseRules},'先看看数据'),/目录名/)
  const next=await a.edit(before,{phaseRules},'A 平扫，B 动脉，C 静脉')
  assert.deepEqual([next.arterialGroups,next.venousGroups,next.pendingStudyGroups,next.dualPhaseGroups],[2,2,2,0])
  assert.equal(next.pendingLevel,undefined)
  for(const c of (await a.report()).cases)for(const i of c.images)
    assert.equal(i.phase,phaseRules.find(r=>r.folder===i.path.split('/')[1]).phase)
})

test('review 10 · received, joined, unmatched and blank fields are distinct in tool and pane',async()=>{
  const a=scope(10)
  await a.organize()
  const s=await a.call('describe_imaging_data')
  assert.deepEqual([s.received,s.tableMatched,s.tableUnmatched,s.tableFilled,s.tableBlank,s.receivedFieldCoverage.结局],
    [3,2,1,2,0,2])
  assert.deepEqual((await a.report()).receivedCoverage,[2])
  assert.deepEqual(await a.filter({issue:'unmatched_table'}),['P003'])
  assert.deepEqual(await a.filter({issue:'missing_label'}),[])
  assert.deepEqual(await a.filter({fields:['结局']}),['P001','P002'])
  writeFileSync(path.join(sample(10),'labels.csv'),'case_id,outcome\nP001,1\nP002,\n')
  await a.organize()
  const r=await a.report()
  assert.deepEqual([r.totals.tableFilled,r.totals.tableBlank,r.totals.tableUnmatched],[1,1,1])
  assert.deepEqual(await a.filter({issue:'missing_label'}),['P002'])
  assert.deepEqual(await a.filter({issue:'unmatched_table'}),['P003'])
})

test('review 13 · non-first frame conflicts and gap stacks stay out, healthy dual series pass',async()=>{
  const a=scope(13)
  await a.organize()
  const r=await a.report()
  const gap=r.cases.find(c=>c.id==='gap')
  assert.ok(gap.images.some(i=>i.previewable&&!i.usable))
  assert.equal(r.cases.find(c=>c.id==='full').status,'pass')
  for(const phase of ['dual','dual_paired']) assert.deepEqual(await a.filter({phase}),['full'])
})

test('export resolves equal-length revisions, rejects cross-session, draft and outdated scan tokens',async()=>{
  const a=scope('one',sample(4)),b=scope('two',sample(4))
  await a.organize()
  await b.organize()
  await a.filter({query:'P001'})
  const {token,revision}=await a.report()
  await a.filter({query:'P003'})
  const exportNow=()=>a.rpc('ExportSnapshot',{token,revision})
  assert.deepEqual(ids(await exportNow()),['P003'])
  await assert.rejects(b.rpc('ExportSnapshot',{token,revision}),/更新|刷新/)
  const d=await a.probe()
  await assert.rejects(exportNow(),/结构/)
  await a.organize({},d)
  await assert.rejects(exportNow(),/更新|刷新/)
})

test('unknown repeated branches never authorize cross-folder pairing',async()=>{
  const dir=path.join(sandbox,'repeated')
  for(const c of ['P007','P105'])for(const f of ['outer','inner']) {
    const sub=path.join(dir,c,f)
    mkdirSync(sub,{recursive:true})
    const name=f==='outer'?'T2.nii.gz':'T2_mask.nii.gz'
    copyFileSync(new URL('../demo-data/P001/'+name,import.meta.url),path.join(sub,name))
  }
  const a=scope('nested',dir)
  assert.equal((await a.organize()).pendingLevel,2)
  assert.ok((await a.report()).cases.every(c=>!c.verifiedPair && !c.masks[0].eligible.length))
})

test('equivalent filter requests are actionable, open-ended questions are read-only',()=>{
  const intent=text=>imagingIntent({source:{kind:'user'},content:[{type:'text',text}]},'report')
  for(const verb of ['筛出','只保留','仅保留','只留','选出'])
    assert.deepEqual(intent(verb+'动脉期已配对的病例，还有多少组？'),{kind:'current'})
  for(const text of ['如果仅保留动脉期影像呢？','静脉期配对的有多少组？'])
    assert.deepEqual(intent(text),{kind:'current',readOnly:true,simulation:true})
  for(const text of ['A 平扫，B 动脉，C 静脉','撤销用途纠正','只把动脉期的疑似标注确认为 Mask，其余先不动。'])
    assert.deepEqual(intent(text),{kind:'current'})
  assert.equal(intent('先别动右侧清单，看看有结局的病例').readOnly,true)
})

test('named case scope is enforced for unlisted levels, mixed case and explicit exclusions', async()=>{
  const dir=path.join(sandbox,'scope-matrix')
  const names=['甲组病人','PT-094-A','PT-094-B',...Array.from({length:29},(_,i)=>'case-'+i)]
  for(const name of names){
    const folder=path.join(dir,name,'动脉期')
    mkdirSync(folder,{recursive:true})
    for(const f of ['CT.nii.gz','瘤体.nii.gz'])copyFileSync(path.join(sample(8),'P001','动脉期',f),path.join(folder,f))
  }
  const a=scope('named',dir)
  const p=await a.probe()
  const broad={word:'瘤体',role:'mask',phase:'arterial'}
  const only=folder=>({...broad,level:1,folder})
  for(const user of ['仅甲组病人动脉期的瘤体是标注','pt-094-a 动脉期的瘤体是标注','case-28 动脉期瘤体是标注']){
    await assert.rejects(a.edit(p,{roleRules:[broad]},user),/范围/)
  }
  const text='仅 PT-094-A 动脉期的瘤体是标注，PT-094-B 不改'
  await assert.rejects(a.edit(p,{roleRules:[only('PT-094-B')]},text),/范围/)
  const ok=await a.edit(p,{roleRules:[only('PT-094-A')]},text)
  assert.equal(ok.masks,1)
  assert.equal(ok.maskCandidates,names.length-1)
  assert.doesNotMatch(JSON.stringify(ok),/PT-094|甲组病人/)
})
