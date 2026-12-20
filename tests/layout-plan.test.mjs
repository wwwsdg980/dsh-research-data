import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {copyFile,cp,realpath,rm,mkdtemp,mkdir,utimes,stat} from 'node:fs/promises'
import {createService} from '../index.mjs'
import {registerCommands} from '../commands.mjs'
import {registerTools} from '../host-tools.mjs'
import {compileLayout,createDraft,publicProfile} from '../layout-plan.mjs'
import {registerImagingSkill} from '../imaging-skill.mjs'

async function fixture(t) {
  const workspace=await realpath(await mkdtemp(path.join(tmpdir(),'layout-plan-')))
  const data=path.join(workspace,'synthetic private directory')
  t.after(()=>rm(workspace,{force:true,recursive:true}))
  const service=createService({})
  t.after(()=>service.close())
  for(const [g,id] of [['HGG','P001'],['LGG','P002']]) {
    const dest=path.join(data,'centerA',g,id)
    await mkdir(dest,{recursive:true})
    await copyFile(new URL('../demo-data/P001/T2.nii.gz',import.meta.url),path.join(dest,'localword.nii.gz'))
    await copyFile(new URL('../demo-data/P001/T2_mask.nii.gz',import.meta.url),path.join(dest,'localword_outline.nii.gz'))
  }
  const tools=new Map()
  let cmd
  const ctx={commands:{register(c){cmd=c}},tools:{register(d){tools.set(d.name,d)}},
    workingDirectory:{get:()=>workspace},workspaceRegistry:{list:()=>[]}}
  registerTools(ctx,service.catalog)
  registerCommands(ctx,service.catalog)
  const signal=new AbortController().signal
  const exec=(name,id='A')=>({agent:{session:{id}},signal,name,callId:'test-call'})
  const invoke=(name,args={},id)=>tools.get(name).execute(args,exec(name,id))
  const local=rawInput=>cmd.handler({...exec('imaging'),rawInput})
  const report=()=>service.call('sessionReport',{sessionId:'A'})
  const probe=(args,id)=>invoke('probe_imaging_layout',args,id)
  const apply=(args,id)=>invoke('organize_imaging_data',args,id)
  return {invoke,probe,apply,data,local,report,service}
}

function plan(p) {
  return {layoutId:p.layoutId,caseLevel:3,labelLevel:2,sequenceLevel:0,
    aliases:[{code:p.tokens.find(t=>t.hint==='unknown').code,modality:'T2'}],
    maskCodes:[p.tokens.find(t=>t.hint==='mask').code]}
}

test('blank model paths only retrieve a pending structure in the same session, never the workspace or last batch', async t=>{
  const {invoke,probe,apply,data,local,report,service}=await fixture(t)
  const blank=['','  ','\t\n','\u3000']
  const missing=err=>/目录/.test(err.message) && /停止/.test(err.message) && /禁止调用终端、电脑操作/.test(err.message)
  for(const path of blank)await assert.rejects(probe({path}),missing)
  assert.equal(await service.call('sessionStatus',{sessionId:'A'}),null)
  assert.equal((await local('结构 "'+data+'"')).kind,'success')
  const p=await probe({})
  for(const path of blank)assert.deepEqual(await probe({path}),p)
  await assert.rejects(probe({path:''},'B'),missing)
  for(const path of [null,' '+data,data+' ',' '.repeat(4097),'../other']) {
    await assert.rejects(probe({path}),err=>!err.message.includes(data) && /仅使用影像插件工具/.test(err.message))
  }
  await assert.rejects(probe({path:'',sessionId:'B'}),/不支持的参数/)
  await assert.rejects(invoke('inspect_imaging_data',{path:''}),/明确的本机目录/)
  await assert.rejects(invoke('describe_imaging_data'),/probe_imaging_layout.*organize_imaging_data.*禁止调用终端/)
  assert.equal((await apply(plan(p))).total,2)
  const batch=await report()
  await assert.rejects(probe({path:''}),missing)
  assert.equal((await report()).revision,batch.revision)
})

test('denied probes stop and unexpected failures never expose source paths', async t=>{
  const {probe,data,service}=await fixture(t)
  await assert.rejects(probe({path:path.dirname(data)+'-outside'}),/未获.*授权.*停止.*禁止调用终端/)
  service.catalog.probe=async()=>{throw new Error('private-id '+data)}
  await assert.rejects(probe({path:data}),err=>/无法探查.*停止.*禁止调用终端/.test(err.message)
    && !err.message.includes('private-id') && !err.message.includes(data))
})

test('a locally staged path and aliases stay local through model-assisted organization and preview',async t=>{
  const {invoke,probe,apply,data,local,report,service}=await fixture(t)
  const command=await local('结构 "'+data+'"')
  assert.equal(command.kind,'success')
  const stage=await report()
  assert.equal(stage.planning,true)
  assert.deepEqual(stage.words.map(w=>w.value).sort(),['localword','outline'])
  const p=await probe({})
  assert.deepEqual(p.levels.map(l=>l.groups),[1,2,2])
  assert.equal(p.files,4)
  const rules=plan(p)
  const privateData=/centerA|P00[12]|private directory|localword|outline|\.nii\.gz|dictionary|layoutHash/i
  assert.doesNotMatch(JSON.stringify([command,p,rules]),privateData)
  await assert.rejects(apply(rules,'B'),/过期|会话/)
  await assert.rejects(apply({...rules,labelLevel:3}),/标签层/)
  await assert.rejects(apply({...rules,maskCodes:['K999']}),/词码/)
  await assert.rejects(apply({...rules,path:data}),/参数/)
  await assert.rejects(apply({...rules,aliases:[{...rules.aliases[0],run:'forbidden'}]}),/映射/)
  await assert.rejects(apply({...rules,maskCodes:[rules.aliases[0].code]}),/词码/)
  const result=await apply(rules)
  assert.deepEqual([result.total,result.directoryClasses,result.directoryLabels,result.pairedCounts.T2],[2,2,2,2])
  assert.doesNotMatch(JSON.stringify(result),privateData)
  const r=await report()
  assert.deepEqual(r.cases.map(c=>c.directoryLabel),['HGG','LGG'])
  const m=r.cases[0].masks[0]
  const view=await service.call('sessionPreview',{sessionId:'A',token:r.token,image:m.image,mask:m.path})
  assert.ok(view.png&&view.overlay)
  await assert.rejects(apply(rules),/过期|会话/)
  const subset=await invoke('filter_imaging_data',{directoryLabel:'LGG',paired:['T2']})
  assert.equal(subset.shown,1)
  assert.equal((await report()).cases[0].directoryLabel,'LGG')
  const next=await probe({})
  assert.notEqual(next.layoutId,p.layoutId)
  await service.call('sessionCancelLayout',{sessionId:'A',revision:next.layoutId})
  assert.equal((await report()).cases.length,1)
  await assert.rejects(apply(plan(next)),/过期|会话/)
})

test('changed files invalidate a plan and a different session cannot inherit a path',async t=>{
  const {probe,apply,data}=await fixture(t)
  const p=await probe({path:data})
  await assert.rejects(probe({},'other'),/目录/)
  const file=path.join(data,'centerA','HGG','P001','localword.nii.gz')
  const old=await stat(file)
  await utimes(file,old.atime,new Date(old.mtimeMs+60000))
  await assert.rejects(apply(plan(p)),/重新探查/)
  await assert.rejects(apply(plan(p)),/过期/)
})

test('correcting the label layer keeps confirmed mappings only for the same session and root',async t=>{
  const {probe,apply,data,report}=await fixture(t)
  await apply(plan(await probe({path:data})))
  const first=await report()
  const correct=async (path,session)=>{
    const {layoutId}=await probe(path?{path}:{},session)
    return apply({layoutId,caseLevel:3,labelLevel:0},session)
  }
  const corrected=await correct()
  assert.equal(corrected.hasDirectoryLabels,false)
  assert.equal(corrected.pairedCounts.T2,2)
  assert.deepEqual((await report()).config.layout,{...first.config.layout,labelLevel:0})
  assert.doesNotMatch(JSON.stringify(corrected),/localword|outline/i)
  assert.equal((await correct(data,'B')).masks,0)
  const different=path.join(path.dirname(data),'other')
  await cp(data,different,{recursive:true})
  assert.equal((await correct(different)).masks,0)
})

function phaseDraft({extra=false,alias='dark',mark='drawn'}={}) {
  const files=['P001','P002'].flatMap(id=>['image','image_'+mark].map(stem=>
    ({path:'HGG/'+id+'/'+alias+'/'+stem+'.nii',format:'NIfTI'})))
  if(extra) for(const id of ['P001','P002','P003'])
    files.push({path:'HGG/'+id+'/bright/image.nii',format:'NIfTI'})
  const draft=createDraft('private',{files,layoutHash:'a'.repeat(64)})
  const code=term=>[...draft.dictionary].find(([,word])=>word===term)[0]
  const args={layoutId:draft.data.layoutId,caseLevel:2,labelLevel:0}
  return {draft,code,args}
}

test('partial corrections rebind by local word after token reranking and permit independent explicit clears',()=>{
  const first=phaseDraft()
  const previous=compileLayout(first.draft,{...first.args,labelLevel:1,sequenceLevel:3,
    aliases:[{code:first.code('dark'),modality:'T2'}],maskCodes:[first.code('drawn')]})
  const {draft,code,args}=phaseDraft({extra:true})
  assert.notEqual(code('dark'),first.code('dark'))
  assert.notEqual(code('drawn'),first.code('drawn'))
  const expected={caseLevel:2,labelLevel:0,sequenceLevel:3,aliases:{dark:'T2'},maskTokens:['drawn']}
  assert.deepEqual(compileLayout(draft,args,previous),expected)
  assert.deepEqual(compileLayout(draft,{...args,aliases:[]},previous),{...expected,aliases:{}})
  assert.deepEqual(compileLayout(draft,{...args,maskCodes:[],sequenceLevel:0},previous),
    {...expected,maskTokens:[],sequenceLevel:0})
  assert.throws(()=>compileLayout(draft,{...args,caseLevel:3},previous),/序列目录/)
  assert.throws(()=>compileLayout(draft,{...args,maskCodes:[code('dark')]},previous),/词码/)
  const swap=[{code:code('drawn'),modality:'CT'}]
  assert.throws(()=>compileLayout(draft,{...args,aliases:swap},previous),/词码/)
  assert.deepEqual(compileLayout(draft,{...args,aliases:swap,maskCodes:[]},previous),
    {...expected,aliases:{drawn:'CT'},maskTokens:[]})
  assert.deepEqual(compileLayout(draft,args),{...expected,aliases:{},maskTokens:[],sequenceLevel:0})
})

test('missing or incompatible prior words require a fresh mapping without disclosing any raw names',()=>{
  const previous={sequenceLevel:3,aliases:{dark:'T2'},maskTokens:['drawn']}
  const safeError=e=>/无法沿用/.test(e.message)&&!/dark|drawn|light|outline|bright/.test(e.message)
  const {draft,code,args}=phaseDraft({alias:'light'})
  assert.throws(()=>compileLayout(draft,args,previous),safeError)
  const next=compileLayout(draft,{...args,aliases:[{code:code('light'),modality:'T1'}]},previous)
  assert.deepEqual(next.aliases,{light:'T1'})
  const missingMask=phaseDraft({mark:'outline'})
  assert.throws(()=>compileLayout(missingMask.draft,missingMask.args,previous),safeError)
  assert.deepEqual(compileLayout(missingMask.draft,{...missingMask.args,maskCodes:[]},previous).maskTokens,[])
  assert.throws(()=>compileLayout(missingMask.draft,missingMask.args,{aliases:{outline:'T2'}}),safeError)
})

test('profiles reject arbitrary text and stale handles before applying any rules',()=>{
  const d=createDraft('private',{files:[{path:'P001/T2.nii',format:'NIfTI'}],layoutHash:'a'.repeat(64)})
  const safe=publicProfile({...d.data,private:'private',rawPaths:['P001']})
  assert.doesNotMatch(JSON.stringify(safe),/private|P001/)
  for(const pattern of ['CASE/real_identifier.nii','OPEN/FILE.nii','T1/K24.nii','CASE/../T2.nii']) {
    assert.throws(()=>publicProfile({...d.data,patterns:[{pattern,count:1}]}))
  }
  d.expires=Date.now()-1
  assert.throws(()=>compileLayout(d,{layoutId:d.data.layoutId,caseLevel:1,labelLevel:0}),/过期/)
})

test('public semantic summary projects only bounded counts and fixed concepts, with confirmation separate from naming',()=>{
  const make=(path,sidecar=false)=>({path,sidecar,format:path.endsWith('.dcm')?'DICOM':'NIfTI'})
  const draft=createDraft('privateRoot',{layoutHash:'f'.repeat(64),files:[
    make('P01/动脉期/1.dcm'),make('P01/动脉期/动脉期_瘤体.nii'),
    make('P01/静脉期/2.dcm',true),make('P01/静脉期/静脉期_瘤体.nii',true)
  ],sidecars:{nifti:1,dicom:1,folders:1,other:6,raw:'secretField'}})
  const data=publicProfile({...draft.data,groups:draft.groups,dictionary:draft.dictionary})
  assert.deepEqual(data,draft.data)
  assert.deepEqual(data.sidecars,{nifti:1,dicom:1,folders:1,other:6})
  assert.deepEqual([data.nifti,data.dicom,data.candidateMasks,data.candidateMaskSidecars],[2,2,2,1])
  assert.deepEqual(data.tokens.map(t=>t.concept),['TUMOR'])
  assert.doesNotMatch(JSON.stringify(data),/privateRoot|secretField|P01|瘤体|动脉期|静脉期/)
  const args={layoutId:data.layoutId,caseLevel:1,labelLevel:0}
  assert.deepEqual(compileLayout(draft,args).maskTokens,[])
  const masks=compileLayout(draft,{...args,maskCodes:[data.tokens[0].code]}).maskTokens
  assert.deepEqual(masks,['瘤体'])
  assert.throws(()=>compileLayout(draft,{...args,caseLevel:2}),/采集期相/)
  for(const bad of [{concept:'secret'},{concept:'TUMOR',hint:'unknown'}]){
    assert.throws(()=>publicProfile({...data,tokens:[{...data.tokens[0],...bad}]}))
  }
  assert.throws(()=>publicProfile({...data,sidecars:{...data.sidecars,folders:'secret'}}))
})

test('an explicitly ordered partition can be corrected and cleared independently of a clinical label',()=>{
  const draft=createDraft('private',{layoutHash:'b'.repeat(64),files:[
    {path:'Zebra/良性/001/T2.nii',format:'NIfTI'},
    {path:'Apple/恶性/002/T2.nii',format:'NIfTI'}
  ]})
  assert.deepEqual(draft.groups[0].names,['Apple','Zebra'])
  assert.doesNotMatch(JSON.stringify(draft.data),/apple|zebra/i)
  const args={layoutId:draft.data.layoutId,caseLevel:3,labelLevel:2}
  const base=compileLayout(draft,args)
  assert.ok(!Object.hasOwn(base,'splitLevel'))
  const split=compileLayout(draft,{...args,splitLevel:1,splitOrder:['validation','train']},base)
  assert.deepEqual(split,{...base,splitLevel:1,splitOrder:['validation','train']})
  assert.deepEqual(compileLayout(draft,{...args,labelLevel:0},split),{...split,labelLevel:0})
  assert.deepEqual(compileLayout(draft,{...args,splitLevel:0},split),base)
  assert.deepEqual(compileLayout(draft,{...args,splitOrder:[]},split),{...base,splitLevel:1})
  for(const bad of [{splitLevel:2},{splitLevel:3},{splitLevel:4},{splitLevel:-1},
    {splitOrder:['train','test']},{splitLevel:1,splitOrder:['test']},
    {splitLevel:1,splitOrder:['train','train']},{splitLevel:1,splitOrder:['train','unknown']}]){
    assert.throws(()=>compileLayout(draft,{...args,...bad}),/划分/)
  }
})

test('DSH skill is model-invocable and loads from its bundled resource',async()=>{
  let provider
  registerImagingSkill({skills:{registerProvider(fn){provider=fn()}}})
  const [entry]=await provider.list()
  const definition=await provider.get(entry)
  assert.equal(entry.name,'imaging-curation')
  assert.equal(entry.invocation.modelInvocable,true)
  assert.equal(definition.name,entry.name)
  assert.equal(definition.content.startsWith('---'),false)
  assert.ok(definition.content.includes('organize_imaging_data'))
})

test('a mixed UID tree retains zero-byte counts, never names a UID as a case and accepts both sequence plans',()=>{
  const uid='1.2.840.113619.1.101'
  const d=createDraft('private',{layoutHash:'a'.repeat(64),files:[
    {path:'P001/'+uid+'/1.dcm',format:'DICOM'},
    {path:'P001/'+uid+'/2.dcm',format:'DICOM',zeroByte:true},
    {path:'P001/'+uid+'/roi.nii.gz',format:'NIfTI',zeroByte:true}
  ]})
  const p=d.data
  assert.equal(JSON.stringify(p).includes(uid),false)
  assert.deepEqual([p.emptyDicom,p.emptyNifti],[1,1])
  assert.deepEqual([p.levels[1].uidHints,p.levels[1].caseHints],[3,0])
  const plan={layoutId:p.layoutId,caseLevel:1,labelLevel:0}
  for(const sequenceLevel of [0,2])assert.equal(compileLayout(d,{...plan,sequenceLevel}).sequenceLevel,sequenceLevel)
  assert.throws(()=>compileLayout(d,{...plan,caseLevel:2}),/UID/)
})

test('a UID can be nested below confirmed visit and phase directories, not an arbitrary patient folder',()=>{
  const make=folder=>createDraft('private',{layoutHash:'a'.repeat(64),files:[
    {path:'P001/'+folder+'/动脉期/1.2.3.4.5/1.dcm',format:'DICOM'},
    {path:'P001/'+folder+'/静脉期/1.2.3.4.6/1.dcm',format:'DICOM'}
  ]})
  const d=make('术前')
  const plan={layoutId:d.data.layoutId,caseLevel:1,labelLevel:0,sequenceLevel:0}
  assert.equal(compileLayout(d,plan).caseLevel,1)
  assert.throws(()=>compileLayout(d,{...plan,caseLevel:2}),/时间点/)
  assert.throws(()=>compileLayout(d,{...plan,caseLevel:3}),/期相/)
  assert.throws(()=>compileLayout(d,{...plan,caseLevel:4}),/UID/)
  const unknown=make('opaque')
  assert.throws(()=>compileLayout(unknown,{...plan,layoutId:unknown.data.layoutId}),/UID/)
})
