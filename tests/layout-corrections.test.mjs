import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {copyFile,mkdir,mkdtemp,realpath,rm} from 'node:fs/promises'
import {createService} from '../index.mjs'
import {compileLayout,createDraft,publicCorrections,publicProfile} from '../layout-plan.mjs'

const phaseRules=['Q','J','X'].map((folder,i)=>({level:2,folder,phase:['venous','arterial','plain'][i]}))
const mark={concept:'TUMOR',role:'mask',phase:'arterial'}
const paths=['PT-001','PT-002'].flatMap(id=>phaseRules.flatMap(({folder})=>
  ['CT','瘤体'].map(stem=>[id,folder,stem+'.nii.gz'])))
const snapshot={layoutHash:'a'.repeat(64),files:paths.map(parts=>({path:parts.join('/'),format:'NIfTI'}))}
const draft=createDraft('private',snapshot)
const args={layoutId:draft.data.layoutId,caseLevel:1,labelLevel:0}
const apply=(edits,previous)=>compileLayout(draft,{...args,...edits},previous,draft.hash)

test('scope edits bind to this probe and undo only the original word, phase and folder intersection',()=>{
  const exact={...mark,level:1,folder:'PT-001'}
  const prior=apply({phaseRules,roleRules:[exact,{...mark,phase:'venous'}]})
  assert.deepEqual(prior.roleRules,[
    {word:'瘤体',role:'mask',phase:'arterial',level:1,folder:'PT-001'},
    {word:'瘤体',role:'mask',phase:'venous'}
  ])
  assert.deepEqual(apply({},prior),prior)
  const change=apply({roleRules:[{word:'瘤体',phase:'venous',role:'image'}]},prior)
  assert.equal(change.roleRules[1].role,'image')
  const code=draft.data.tokens.find(t=>t.concept==='TUMOR').code
  const undone=apply({roleRules:[{code,phase:'arterial',role:'auto',level:1,folder:'PT-001'}]},change)
  assert.deepEqual(undone.roleRules,[change.roleRules[1]])
  assert.deepEqual(apply({roleRules:[]},undone),apply({phaseRules}))
  assert.deepEqual(apply({phaseRules:[],roleRules:[]},prior),apply({}))
  assert.throws(()=>apply({roleRules:[{...mark,role:'auto'}]},prior),/范围/)
  assert.throws(()=>apply({phaseRules:[{...phaseRules[1],phase:'auto'}]},prior),/用途范围/)
  assert.deepEqual(apply({phaseRules:[{...phaseRules[2],phase:'auto'}]},prior).phaseRules,phaseRules.slice(0,2))
  assert.throws(()=>apply({maskCodes:[code]},prior),/整批标注/)
  assert.throws(()=>apply({roleRules:[mark]},apply({maskCodes:[code]})),/整批标注/)
  assert.throws(()=>apply({roleRules:[{word:'瘤体',role:'mask'}]},prior),/整批和局部/)
  assert.throws(()=>apply({roleRules:[mark]},apply({roleRules:[{word:'瘤体',role:'mask'}]})),/整批和局部/)
})

test('invalid or ambiguous scopes fail closed without revealing any private names',()=>{
  const ambiguous=createDraft('private',{...snapshot,files:[...snapshot.files,{path:'PT-001/J/肿瘤.nii',format:'NIfTI'}]})
  assert.throws(()=>compileLayout(ambiguous,{...args,layoutId:ambiguous.data.layoutId,roleRules:[mark]}),/唯一/)
  const directoryOnly=draft.data.tokens.find(t=>!t.nameFiles).code
  for(const rule of [{...mark,folder:'PT-001'},{...mark,level:1},{...mark,level:1,folder:'../PT-001'},
    {...mark,level:1,folder:'pt-001'},{...mark,phase:''},{...mark,phase:null},{...mark,word:'瘤体'},
    {...mark,anything:true},{...mark,role:'unknown'},{role:'mask',code:directoryOnly},
    {role:'mask',word:'瘤体.nii'},{role:'mask',word:''},{role:'mask',code:'K999'}]) {
    assert.throws(()=>apply({roleRules:[rule]}),e=>!/PT-001|瘤体/.test(e.message))
  }
  assert.throws(()=>apply({phaseRules:[phaseRules[0],phaseRules[0]]}),/重复/)
  assert.throws(()=>apply({phaseRules,caseLevel:2}),/期相目录/)
  const code=[...draft.dictionary].find(([,word])=>word==='j')[0]
  assert.throws(()=>apply({phaseRules,aliases:[{code,modality:'CT'}]}),/含义冲突/)
  const known=createDraft('private',{...snapshot,files:[{path:'P003/术前/CT.nii',format:'NIfTI'}]})
  assert.throws(()=>compileLayout(known,{...args,layoutId:known.data.layoutId,
    phaseRules:[{level:2,folder:'术前',phase:'plain'}]}),/含义冲突/)
  assert.throws(()=>apply({roleRules:[mark,mark]}),/重复/)
  assert.throws(()=>apply({roleRules:null}),/列表/)
})

test('corrections are safely rebound by word and never silently inherited after a dataset change',()=>{
  const layout=apply({phaseRules,roleRules:[mark]})
  const projected=publicCorrections(draft,layout)
  const summary=publicCorrections(undefined,projected)
  assert.equal(summary.roleRules[0].concept,'TUMOR')
  assert.deepEqual(summary,publicCorrections(undefined,layout))
  assert.deepEqual(projected.phaseRules.map(r=>draft.dictionary.get(r.code)),['q','j','x'])
  assert.doesNotMatch(JSON.stringify(projected),/PT-001|瘤体|"[QJX]"/)
  assert.deepEqual(createDraft('private',snapshot,layout,draft.hash).data.corrections,projected)
  const next=createDraft('private',{...snapshot,layoutHash:'b'.repeat(64)},layout,draft.hash)
  assert.equal(next.data.correctionsChanged,true)
  assert.ok(next.data.corrections.phaseRules.every(r=>!r.code))
  const renew=changes=>compileLayout(next,{...args,layoutId:next.data.layoutId,...changes},layout,draft.hash)
  assert.throws(()=>renew({}),/数据有变动/)
  assert.throws(()=>renew({phaseRules}),/数据有变动/)
  assert.deepEqual(renew({phaseRules,roleRules:[mark]}),layout)
  assert.deepEqual(renew({phaseRules:[],roleRules:[]}),apply({}))
  assert.throws(()=>publicProfile({...draft.data,corrections:{roleRules:[{...projected.roleRules[0],code:'raw'}]}}))
  const token=draft.data.tokens[0]
  for(const phaseFiles of [[{phase:'raw',count:1}],[{phase:'arterial',count:100}]])
    assert.throws(()=>publicProfile({...draft.data,tokens:[{...token,phaseFiles}]}))
})

test('local engine resolves unfamiliar phase names and a single scoped NIfTI without creating a study link',async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'imaging-phases-')))
  t.after(()=>rm(root,{recursive:true,force:true}))
  for(const [id,folder,file] of paths){
    const dir=path.join(root,id,folder)
    await mkdir(dir,{recursive:true})
    const source=file.startsWith('CT')?'T2.nii.gz':'T2_mask.nii.gz'
    await copyFile(new URL('../demo-data/P001/'+source,import.meta.url),path.join(dir,file))
  }
  const service=createService({})
  t.after(()=>service.close())
  const run=async(edits,sessionId='A')=>{
    const p=await service.catalog.probe({sessionId,root})
    assert.doesNotMatch(JSON.stringify(p),/PT-00|瘤体|"[QJX]"/)
    const plan={caseLevel:1,labelLevel:0,layoutId:p.layoutId,...edits}
    return service.catalog.organize({sessionId,plan})
  }
  const summary=s=>[s.total,s.arterialGroups,s.venousGroups,s.maskCandidates,s.masks,s.dualPhaseStudies]
  assert.deepEqual(summary(await run({phaseRules})),[2,2,2,6,0,0])
  const one=await run({roleRules:[{...mark,level:1,folder:'PT-002'}]})
  assert.deepEqual(summary(one),[2,2,2,5,1,0])
  const local=await service.call('sessionReport',{sessionId:'A'})
  assert.deepEqual(local.cases.flatMap(c=>c.masks.map(m=>m.path)),['PT-002/J/瘤体.nii.gz'])
  assert.deepEqual(summary(await run({phaseRules},'B')),[2,2,2,6,0,0])
  assert.deepEqual(summary(await run({undoCorrection:true})),[2,2,2,6,0,0])
  assert.deepEqual(summary(await run({roleRules:[mark]})),[2,2,2,4,2,0])
  assert.deepEqual(summary(await run({roleRules:[{...mark,role:'auto'}]})),[2,2,2,6,0,0])
  await assert.rejects(run({roleRules:[{...mark,level:2,folder:'Q'}]}),/范围|匹配/)
  assert.deepEqual(summary(await run({})),[2,2,2,6,0,0])
})
