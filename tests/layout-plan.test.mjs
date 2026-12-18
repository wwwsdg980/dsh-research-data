import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {copyFile,realpath,rm,mkdtemp,mkdir,utimes,stat} from 'node:fs/promises'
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
