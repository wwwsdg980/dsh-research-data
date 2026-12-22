import assert from 'node:assert/strict'
import test from 'node:test'
import {createCatalog} from '../catalog.mjs'
import {registerTools} from '../host-tools.mjs'
import {imagingIntent} from '../imaging-turns.mjs'

const vol=(path,extra={})=>({path,format:'NIfTI',modality:'T2',shape:[20,10,4],spacing:[1,1,2],...extra})
const ct=(phase,studyKey,extra={})=>vol(studyKey+'/'+phase+'.dcm',
  {phase,studyKey,format:'DICOM',modality:'CT',stackKey:'a'.repeat(64),previewable:true,fileCount:6,...extra})
const row=(id,images,extra={})=>({id,images,issues:[],masks:[],...extra})

function fixture(t,cases,extra={}) {
  const calls=[]
  const engine={run:async p=>{
    calls.push(p)
    if(p.op==='layout') return {layoutHash:'c'.repeat(64),files:cases.flatMap(c=>c.images)}
    return {cases:structuredClone(cases),fileCount:cases.length,labelFields:[],warnings:[],...extra}
  }}
  const catalog=createCatalog(engine,async x=>x,'demo')
  t.after(()=>catalog.close())
  const sessionId='A', base={sessionId,root:'private'}
  const tools=new Map()
  registerTools({tools:{register:d=>tools.set(d.name,d)},workingDirectory:{}},catalog)
  const call=(name,args={})=>tools.get(name+'_imaging_data').execute(args,{
    agent:{session:{id:sessionId}},signal:new AbortController().signal})
  async function organize(plan) {
    const {layoutId}=await catalog.probe(base)
    return call('organize',{layoutId,caseLevel:1,labelLevel:0,...plan})
  }
  return {catalog,call,calls,organize,scan:()=>catalog.scan(base),report:()=>catalog.rpc('sessionReport',{sessionId})}
}

test('same-exam intersection is by study, never by patient or a pair of folders',async t=>{
  const a=fixture(t,[
    row('A',[ct('arterial','privateExam1'),ct('venous','privateExam2')],{patientId:'privateID',patientKey:'secret-one'}),
    row('B',[ct('arterial','privateExam3'),ct('venous','privateExam3')],{patientKey:'secret-two'})
  ])
  await a.scan()
  const result=await a.call('filter',{phase:'dual'})
  assert.deepEqual([result.shown,result.dicomPatients,result.dicomStudies,result.dualPhaseStudies],[1,1,1,1])
  assert.equal(result.steps[0].reasons[0].reason,'动静脉期分别来自不同检查')
  assert.deepEqual((await a.report()).cases.map(c=>c.id),['B'])
  const all=await a.call('filter',{action:'clear'})
  assert.deepEqual([all.dicomPatients,all.dicomStudies,all.dualPhaseStudies,all.separateStudyGroups],[2,3,1,1])
  assert.doesNotMatch(JSON.stringify(all),/private|secret|\.dcm/)
  assert.equal((await a.call('filter',{query:'privateID'})).shown,1)
  assert.equal(a.calls[0].localIdentity,true)
})

test('unclear study attribution, conflicts and partial stacks cannot enter same-study dual phase',async t=>{
  const a=fixture(t,[
    row('A',[vol('a',{phase:'arterial'}),vol('b',{phase:'venous'})]),
    row('B',[ct('arterial','B'),ct('venous','B')],{identityConflict:true}),
    row('C',[ct('arterial','C'),ct('venous','C',{unavailableCount:1})]),
    row('D',[ct('arterial','D'),ct('venous','D',{phaseConflict:true})])
  ])
  const s=await a.scan()
  assert.deepEqual([s.pendingStudyGroups,s.identityConflicts,s.phaseConflicts,s.dualPhaseGroups],[1,1,1,0])
  assert.equal((await a.call('simulate',{phase:'dual'})).shown,0)
  assert.equal((await a.call('filter',{issue:'pending_study'})).shown,1)
  assert.deepEqual((await a.report()).cases.map(c=>c.id),['A'])
})

test('only matched, checked masks count. Relaxing phase preserves fields and the original export until applied',async t=>{
  const make=(key,phases,field=true)=>{
    const images=phases.map(phase=>ct(phase,key))
    return row(key,images,{tableLabels:[field],masks:images.map(i=>({path:i.path+'.nii',state:'dicom',nonzero:10,
      dicomImage:i.path,dicomKey:'a'.repeat(64),phase:i.phase,labels:[1]}))})
  }
  const both=['arterial','venous']
  const grid=make('grid',both)
  grid.masks[0].state='grid'
  grid.masks[0].dicomImage=''
  const a=fixture(t,[make('A',both),make('B',both,false),make('C',['venous']),make('D',['arterial']),grid],{labelFields:['结局']})
  const s=await a.scan()
  assert.equal(s.pairedPhaseGroups,2)
  const now=await a.call('filter',{phase:'dual_paired',fields:['结局']})
  assert.equal(now.shown,1)
  const preview=await a.call('simulate',{phase:'venous_paired'})
  assert.deepEqual([preview.currentShown,preview.shown],[1,3])
  assert.deepEqual((await a.report()).cases.map(c=>c.id),['A'])
  assert.equal((await a.call('describe')).shown,1)
  const next=await a.call('filter',{applySimulation:true})
  assert.equal(next.shown,3)
  assert.deepEqual((await a.report()).cases.map(c=>c.id),['A','C','grid'])
  assert.equal((await a.call('describe',{exportCurrent:true})).shown,3)
})

test('unconfirmed binary files never substitute for images, labels or confirmed pairs', async t=>{
  const a=fixture(t,[row('P1',[vol('P1/unknown.nii',{phase:'arterial',maskCandidate:true,candidateBasis:'both'}),
    vol('P1/second.nii',{maskCandidate:true,candidateBasis:'binary',overLimit:true,headerReadable:true,shape:[]})]),
    row('P2',[],{sidecarCount:2,sidecarNifti:2})],{sidecars:{folders:1,nifti:2,dicom:0}})
  await a.scan()
  const r=await a.call('describe')
  assert.deepEqual([r.images,r.masks,r.maskCandidates,r.candidateNamed,r.candidateBinary,r.niftiHeaders,r.readableNifti],[0,0,2,1,2,2,1])
  assert.deepEqual([r.sidecarFolders,r.sidecarNifti,r.sidecarOnlyGroups,r.niftiOnlyCandidateGroups,r.niftiOnlyGroups],[1,2,1,2,1])
  for(const filter of [{phase:'arterial'},{images:['T2']},{issue:'verified_pair'},{issue:'usable_image'},{issue:'no_mask'}])
    assert.equal((await a.call('simulate',filter)).shown,0)
  assert.equal((await a.call('filter',{issue:'mask_candidate'})).shown,1)
})

test('train and validation are separate from labels, corrections replay, same leaf IDs are highlighted',async t=>{
  const rows=['训练集','验证集'].flatMap(split=>['良性','恶性'].map((label,i)=>{
    const id=split+'/'+label+'/P0'+i
    return row(id,[vol(id+'/T2.nii')])
  }))
  const a=fixture(t,rows)
  const s=await a.organize({caseLevel:3,labelLevel:2,splitLevel:1})
  assert.deepEqual([s.shown,s.splitTrain,s.splitValidation,s.directoryClasses,s.splitOverlapGroups],[4,2,2,2,4])
  const x=await a.call('filter',{split:'validation',directoryLabel:'恶性'})
  assert.equal(x.shown,1)
  assert.equal((await a.report()).cases[0].id,'验证集/恶性/P01')
  assert.doesNotMatch(JSON.stringify(x),/恶性|P01/)
  const corrected=await a.organize({caseLevel:3,labelLevel:2,splitLevel:0})
  assert.equal(corrected.shown,2)
  assert.equal(corrected.invalidatedFilters[0].label,'验证集')
  assert.equal(corrected.steps[0].label,'指定目录标签')
})

test('unknown top-level folders take an explicit ordered split correction only within a draft',async t=>{
  const rows=['CenterB/P02','CenterA/P01'].map(id=>row(id,[vol(id+'/T2.nii')]))
  const a=fixture(t,rows)
  await a.organize({caseLevel:2})
  await assert.rejects(a.call('filter',{split:'train'}),/划分/)
  const s=await a.organize({caseLevel:2,splitLevel:1,splitOrder:['train','validation']})
  assert.deepEqual([s.splitTrain,s.splitValidation],[1,1])
  assert.equal(a.calls.at(-1).layout.splitOrder,undefined)
  assert.equal((await a.report()).cases.find(c=>c.id.startsWith('CenterB/')).split,'validation')
  assert.doesNotMatch(JSON.stringify(s),/CenterB|P02/)
})

test('experiment follow-ups reach the scoped tools without prescribing model decisions',()=>{
  for (const text of ['如果只做静脉期呢？','就用刚才那个条件','同次检查双期齐全的有多少？','用于深度学习合适吗','瘤体就是分割标注','训练集和验证集有重号吗？']) {
    const message={source:{kind:'user'},content:[{type:'text',text}]}
    const intent=imagingIntent(message,'report')
    assert.equal(intent?.kind,'current',text)
    if (text.startsWith('如果')) assert.equal(intent.simulation,true)
  }
})

test('mixed-format split evidence is independent of DICOM identity and never merges cases',async t=>{
  const a=fixture(t,[
    row('train/P12',[ct('arterial','exam12',{path:'train/P12/CT.dcm'})],
      {patientKey:'hash12',patientFolderKey:'other12',subjectKey:'folder12'}),
    row('val/P12',[vol('val/P12/T2.nii')],{subjectKey:'folder12'}),
    row('train/P22',[ct('venous','exam22',{path:'train/P22/CT.dcm'})],
      {patientKey:'hash22',patientFolderKey:'folder23',subjectKey:'folder22'}),
    row('val/P23',[vol('val/P23/T2.nii')],{subjectKey:'folder23'}),
    row('val/P24',[vol('val/P24/T2.nii')],{subjectKey:'folder24'})
  ])
  const summary=await a.organize({caseLevel:2,splitLevel:1})
  assert.deepEqual([summary.total,summary.splitOverlapGroups,summary.overlapFolderGroups],[5,4,2])
  assert.doesNotMatch(JSON.stringify(summary),/folder12|hash22|P23/)
  assert.equal((await a.call('filter',{issue:'split_overlap'})).shown,4)
})

test('a known failed DICOM series cannot qualify on preview permission alone',async t=>{
  const invalid=[{previewIssue:'missing slices'},{seriesConflict:true},{modality:'SEG'},{usable:false}]
  const a=fixture(t,[...invalid,{}].map((flags,i)=>row('S'+i,[ct('arterial','case'+i,flags)])))
  await a.scan()
  assert.equal((await a.call('simulate',{issue:'usable_image'})).shown,1)
  assert.equal((await a.call('filter',{phase:'arterial'})).shown,1)
  assert.equal((await a.report()).cases[0].id,'S4')
})
