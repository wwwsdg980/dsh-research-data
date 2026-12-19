import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {cp, mkdtemp, rm, utimes, readFile, readdir, stat} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {createService,worker} from '../index.mjs'

const root=fileURLToPath(new URL('../demo-data',import.meta.url))
const rules={root,required:['T1','T2'],maskFor:'T2',manifest:'expected.csv'}
const mask='P006/T2_mask.nii.gz', image='P006/T2_b.nii.gz'
const ids=r=>r.cases.map(c=>c.id)
const totals=r=>[r.pass,r.miss,r.review,r.pairedCounts.T2]
async function hashes(){
  const entries=await readdir(root,{recursive:true})
  return Promise.all(entries.sort().map(async f=>{
    const path=join(root,f),s=await stat(path)
    return [f,s.mtimeMs,s.isFile()?createHash('sha256').update(await readFile(path)).digest('hex'):null]
  }))
}
function start(t){
  const engine=worker(), ops=[]
  const app=createService({},{close:()=>engine.close(),run(req,...args){
    ops.push(req.op)
    return engine.run(req,...args)
  }})
  t.after(()=>app.close())
  const cat=app.catalog
  return (sessionId)=>{
    const rpc=(method,args={})=>app.call(method,{sessionId,...args})
    const report=()=>rpc('sessionReport')
    return {ops,rpc,report,
      scan:(extra={})=>cat.scan({sessionId,...rules,...extra}),
      describe:()=>cat.describe({sessionId}),
      askExport:()=>cat.requestExport({sessionId}),
      edit:(filter,action='add')=>cat.filter({sessionId,action,filter}),
      click:async(filter,action='add')=>rpc('sessionFilter',{revision:(await report()).revision,filter,action}),
      review:async (overrides={})=>{
        const {token,revision}=await report()
        return rpc('sessionReview',{token,revision,mask,image,...overrides})
      },
      reinterpret:async (dir=root,params={},caseLevel=1)=>{
        const {layoutId}=await cat.probe({sessionId,root:dir})
        return cat.organize({sessionId,plan:{layoutId,caseLevel,labelLevel:0,sequenceLevel:0},...params})
      }}
  }
}

test('research conditions, individual removal and local/Agent steps agree in either order without scans',async t=>{
  const a=start(t)('A')
  const before=await hashes()
  const first=await a.scan()
  assert.deepEqual([first.total,first.received,...totals(first)],[9,8,3,3,3,4])
  const pair={paired:['T2']},miss={status:'miss'}
  for(const [left,right,n] of [[miss,pair,3],[pair,miss,4]]){
    assert.equal((await a.click(left)).shown,n)
    assert.equal(a.edit(right).shown,1)
    const r=await a.report()
    assert.deepEqual(ids(r),['P003'])
    assert.deepEqual(r.steps.map(s=>s.remaining),[n,1])
    assert.equal(r.filteredTotals.miss,1)
    assert.equal(a.describe().shown,1)
    assert.equal((await a.rpc('sessionFilter',{revision:r.revision,action:'remove',index:1})).shown,n)
    a.edit({},'clear')
  }
  assert.equal(a.edit({images:['T1','T2']}).shown,7)
  assert.equal((await a.click({fields:['结局']})).shown,6)
  const actual=a.edit(pair)
  const r=await a.report()
  assert.deepEqual(ids(r),['P001','P002','P008'])
  assert.deepEqual(actual.steps.map(x=>x.remaining),[7,7,6,3])
  assert.deepEqual(r.steps.map(s=>s.removed.map(v=>v.id)),[['P003','P009'],[],['P007'],['P004','P005','P006']])
  assert.deepEqual(r.steps.map(({removed,...s})=>s),actual.steps)
  assert.equal(new Set(r.steps.flatMap(s=>s.removed.map(v=>v.id))).size,6)
  assert.doesNotMatch(JSON.stringify(actual),/P00\d|\.nii|\.csv|removed|reviewSource/)
  assert.equal(a.edit({images:['T1']},'remove').shown,4)
  assert.equal(a.edit({fields:['outcome']},'remove').shown,4)
  assert.equal(a.edit({annotated:['T2']},'replace').shown,7)
  assert.equal(a.edit({nonempty:['T2']}).shown,6)
  assert.equal(a.edit({aligned:['T2']}).shown,4)
  assert.deepEqual(a.ops,['scan'])
  assert.deepEqual(await hashes(),before)
})

test('manual choice commits one checked group, replays filters, isolates sessions and guards stale tokens',async t=>{
  const before=await hashes()
  const session=start(t),a=session('A'),b=session('B')
  await Promise.all([a.scan(),b.scan()])
  const initial=await a.report()
  assert.doesNotMatch(JSON.stringify(initial),/reviewSource|digest|snapshot/)
  const req={token:initial.token,revision:initial.revision,mask,image}
  await assert.rejects(b.rpc('sessionReview',req))
  await assert.rejects(a.review({image:'P001/T2.nii.gz'}))
  await assert.rejects(a.review({mask:'P004/T2_mask.nii.gz',image:'P004/T2.nii.gz'}))
  await assert.rejects(a.review({mask:'P005/T2_mask.nii.gz',image:'P005/T2.nii.gz'}))
  b.edit({status:'miss'})
  a.edit({status:'review'})
  await assert.rejects(a.rpc('sessionReview',req))
  const result=await a.review()
  const r=await a.report()
  assert.deepEqual([r.token,r.revision],[result.token,result.revision])
  assert.notEqual(r.token,initial.token)
  assert.deepEqual(totals(r.totals),[4,3,2,5])
  assert.deepEqual(ids(r),['P004','P005'])
  assert.equal(r.steps[0].remaining,2)
  assert.equal(r.manual[mask],image)
  assert.equal(a.describe().review,2)
  assert.deepEqual(ids(await b.report()),['P003','P007','P009'])
  assert.equal(b.describe().manualCount,0)
  await assert.rejects(a.review({image:''}))
  a.edit({},'clear')
  assert.deepEqual(totals(a.describe()),[4,3,2,5])
  assert.equal(a.edit({paired:['T2']}).shown,5)
  const paired=await a.report()
  const filtered=a.describe()
  assert.deepEqual([filtered.review,filtered.batch.review,filtered.batch.pairedCounts.T2],[0,2,5])
  const c=paired.cases.find(c=>c.id==='P006')
  assert.equal(c.sequences.T2.images,2)
  assert.equal(c.sequences.T2.paired,true)
  assert.equal(c.tableLabels.every(Boolean),true)
  assert.ok((await a.rpc('sessionPreview',{token:paired.token,mask,image})).overlay)
  await assert.rejects(a.rpc('sessionPreview',{token:initial.token,mask,image}))
  await a.review({image:''})
  assert.equal(a.describe().shown,4)
  assert.deepEqual(totals(a.describe().batch),[3,3,3,4])
  assert.deepEqual(totals((await a.report()).totals),[3,3,3,4])
  assert.deepEqual(a.ops,['scan','scan','review','preview','review'])
  assert.deepEqual(await hashes(),before)
})

test('reinterpretation preserves requirements and validated links; new directories start fresh',async t=>{
  const a=start(t)('A')
  await a.scan()
  const initial=await a.report()
  assert.deepEqual(totals(await a.reinterpret()),[3,3,3,4])
  await assert.rejects(a.review({revision:initial.revision,token:initial.token}))
  await a.review()
  a.edit({paired:['T2']})
  const saved=await a.reinterpret()
  assert.equal(saved.manualCount,1)
  assert.equal(saved.shown,5)
  const r=await a.report()
  assert.deepEqual([r.config.required,r.config.maskFor,r.config.manifest],[['T1','T2'],'T2','expected.csv'])
  assert.deepEqual(totals(r.totals),[4,3,2,5])
  const cleared=await a.reinterpret(root,{clearRequirements:true})
  assert.equal(cleared.hasRequirements,false)
  assert.equal(cleared.hasManifest,true)
  const next=await mkdtemp(join(tmpdir(),'imaging-other-'))
  t.after(()=>rm(next,{recursive:true,force:true}))
  await cp(root,next,{recursive:true})
  await a.reinterpret(root,{required:['T1','T2'],maskFor:'T2'})
  await a.reinterpret(next)
  assert.equal(a.describe().hasRequirements,false)
  assert.equal(a.describe().manualCount,0)
  assert.equal(a.describe().shown,9)
  assert.deepEqual((await a.report()).filters,[])
})

test('changed case invalidates old decisions, failed review keeps snapshot; export is once per revision',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'imaging-copy-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await cp(root,dir,{recursive:true})
  const a=start(t)('A')
  await a.scan({root:dir})
  await a.review()
  const reviewed=await a.report()
  await utimes(join(dir,image),1000,1000)
  await assert.rejects(a.review({image:''}),/变化/)
  assert.equal((await a.report()).revision,reviewed.revision)
  const summary=await a.reinterpret(dir)
  assert.equal(summary.reviewReset,true)
  assert.equal(summary.manualCount,0)
  assert.ok((await a.report()).warnings.some(w=>w.includes('重新确认')))
  assert.equal(a.askExport().exportRequested,true)
  const ack=async()=>{
    const {revision,exportRequest}=await a.report()
    return ()=>a.rpc('sessionExportAck',{revision,exportRequest})
  }
  const old=await ack()
  a.edit({status:'review'})
  assert.equal(await old(),false)
  a.askExport()
  const download=await ack()
  assert.deepEqual(await Promise.all([download(),download()]),[true,false])
  assert.deepEqual(a.ops,['scan','review','review','layout','scan'])
})
