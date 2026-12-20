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
      simulate:(filter,action='add')=>cat.simulate({sessionId,filter,action}),
      pending:()=>cat.describe({sessionId,includeSimulation:true}).pendingSimulation,
      apply:()=>cat.filter({sessionId,applySimulation:true}),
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

test('a trial leaves the pane, export request and review guards unchanged until explicit application',async t=>{
  const a=start(t)('what-if')
  await a.scan()
  a.edit({images:['T1','T2'],fields:['结局'],paired:['T2']})
  assert.equal(a.askExport().shown,3)
  const before=structuredClone(await a.report())
  const current=a.describe()
  assert.equal(a.pending(),null)
  const simulated=a.simulate({images:['T1']},'remove')
  assert.deepEqual([simulated.simulation,simulated.currentShown,simulated.shown],[true,3,4])
  assert.deepEqual(simulated.steps.map(s=>s.label),['有 T2 影像','结局已填写','T2 配对'])
  assert.deepEqual(simulated.steps.map(s=>s.remaining),[8,7,4])
  assert.deepEqual(a.pending(),{shown:4,steps:simulated.steps})
  assert.equal(simulated.exportRequested,undefined)
  assert.doesNotMatch(JSON.stringify(simulated),/P00\d|\.nii|removed|token|revision|what-if|expected\.csv/)
  assert.ok(before.exportRequest)
  assert.deepEqual(await a.report(),before)
  assert.deepEqual(a.describe(),current)
  assert.deepEqual(ids(before),['P001','P002','P008'])
  const applied=a.apply()
  const after=await a.report()
  assert.deepEqual(applied.steps,simulated.steps)
  assert.deepEqual(ids(after),['P001','P002','P003','P008'])
  assert.deepEqual(after.filters,before.filters.slice(1))
  assert.deepEqual(after.config,before.config)
  assert.notEqual(after.revision,before.revision)
  assert.equal(after.exportRequest,undefined)
  assert.equal(a.pending(),null)
  assert.throws(a.apply,/试算/)
  assert.deepEqual(a.ops,['scan'])
})

test('hypotheses branch from the live batch and only the newest same-session revision is applicable',async t=>{
  const session=start(t),a=session('what-if-a'),b=session('what-if-b')
  await Promise.all([a.scan(),b.scan()])
  a.edit({paired:['T2']})
  assert.equal(a.simulate({images:['T1']}).shown,3)
  assert.throws(b.apply,/试算/)
  assert.equal(b.simulate({status:'review'}).shown,3)
  assert.equal(a.simulate({status:'miss'},'replace').shown,3)
  assert.equal(a.simulate({},'clear').shown,9)
  assert.deepEqual(a.pending(),{shown:9,steps:[]})
  assert.equal(a.simulate({status:'miss'}).shown,1)
  assert.deepEqual(ids(await a.report()),['P001','P002','P003','P008'])
  assert.equal(a.apply().shown,1)
  assert.deepEqual(ids(await a.report()),['P003'])
  assert.equal(b.apply().shown,3)
  assert.deepEqual(ids(await b.report()),['P004','P005','P006'])
  for (const update of [()=>a.click({},'clear'),()=>a.askExport(),()=>a.reinterpret(),()=>a.scan()]) {
    a.simulate({images:['T1']})
    await update()
    const latest=await a.report()
    assert.equal(a.pending(),null)
    assert.throws(a.apply,/试算/)
    assert.deepEqual(await a.report(),latest)
  }
  a.simulate({status:'miss'})
  assert.throws(()=>a.simulate({paired:['T1']},'remove'),/未找到/)
  assert.throws(a.apply,/试算/)
  assert.equal(a.simulate({paired:['T1']}).shown,0)
  assert.equal(a.apply().shown,0)
})

test('manual confirmation and undo invalidate proposals without leaking hypothetical counts into the real case list',async t=>{
  const a=start(t)('what-if-review')
  await a.scan()
  a.edit({images:['T1','T2'],fields:['结局'],paired:['T2']})
  const {token,revision}=await a.report()
  assert.equal(a.simulate({images:['T1']},'remove').shown,4)
  await a.rpc('sessionReview',{reviewId:'P006',token,revision,mask,image})
  assert.throws(a.apply,/试算/)
  const confirmed=structuredClone(await a.report())
  assert.deepEqual(ids(confirmed),['P001','P002','P006','P008'])
  assert.equal(confirmed.manual[mask],image)
  const hypothetical=a.simulate({status:'miss'},'replace')
  assert.deepEqual(hypothetical.lastReview,{action:'confirm',included:false})
  assert.deepEqual(a.describe().lastReview,{action:'confirm',included:true})
  assert.equal(a.simulate({images:['T1']},'remove').shown,5)
  assert.deepEqual(await a.report(),confirmed)
  await a.review({image:''})
  assert.throws(a.apply,/试算/)
  assert.deepEqual(ids(await a.report()),['P001','P002','P008'])
  assert.deepEqual(a.ops,['scan','review','review'])
})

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

test('excluded review is scoped, read-only until confirmation, and recomputes the original research conditions',async t=>{
  const before=await hashes()
  const session=start(t),a=session('A'),b=session('B')
  await Promise.all([a.scan(),b.scan()])
  const study={images:['T1','T2'],fields:['结局'],paired:['T2']}
  a.edit(study)
  b.edit(study)
  const initial=await a.report()
  const {token,revision}=initial
  const auth={token,revision}, candidate={...auth,reviewId:'P006',image,mask}
  const details=id=>a.rpc('sessionReviewDetails',{...auth,id})
  const denied=['P001','P004','P005','P007','P009','other']
  assert.deepEqual(initial.steps.flatMap(s=>s.removed.filter(v=>v.reviewable).map(v=>v.id)),['P006'])
  for(const id of denied)await assert.rejects(details(id))
  for(const op of ['sessionReviewDetails','sessionPreview','sessionReview']){
    const args={...candidate,id:'P006',trial:op==='sessionPreview'}
    await assert.rejects(b.rpc(op,args))
    await assert.rejects(a.rpc(op,{...args,revision:'stale'}))
    await assert.rejects(a.rpc(op,{...args,token:'stale'}))
  }
  const detail=await details('P006')
  assert.equal(detail.id,'P006')
  assert.doesNotMatch(JSON.stringify(detail),/reviewSource|digest|snapshot/)
  await assert.rejects(a.review())
  await assert.rejects(a.rpc('sessionPreview',{...candidate,mask:'',reviewId:undefined}))
  await assert.rejects(a.rpc('sessionPreview',{...candidate,image:'P001/T2.nii.gz',mask:''}))
  await assert.rejects(a.rpc('sessionPreview',candidate))
  await assert.rejects(a.rpc('sessionPreview',{...candidate,trial:true,mask:'P005/T2_mask.nii.gz'}))
  await assert.rejects(a.rpc('sessionReview',{...candidate,mask:'P004/T2_mask.nii.gz',image:'P004/T2.nii.gz'}))
  for(const base of ['P006/T2_a.nii.gz',image]){
    assert.ok((await a.rpc('sessionPreview',{...candidate,mask:'',image:base})).png)
    const trial=await a.rpc('sessionPreview',{...candidate,trial:true,image:base})
    assert.ok(trial.png && trial.overlay)
  }
  // Leaving the detail view sends no mutation request.
  assert.deepEqual(await a.report(),initial)
  assert.deepEqual(ids(initial),['P001','P002','P008'])
  assert.equal(a.describe().manualCount,0)
  assert.equal(a.askExport().shown,3)
  await assert.rejects(a.rpc('sessionReview',candidate))
  await a.review({reviewId:'P006'})
  const reviewed=await a.report()
  assert.deepEqual(ids(reviewed),['P001','P002','P006','P008'])
  assert.deepEqual(reviewed.filters,initial.filters)
  assert.deepEqual(reviewed.steps.map(s=>s.remaining),[7,7,6,4])
  assert.deepEqual(reviewed.steps.at(-1).removed.map(v=>v.id),['P004','P005'])
  assert.deepEqual(a.describe().lastReview,{action:'confirm',included:true})
  assert.deepEqual(totals(a.describe().batch),[4,3,2,5])
  assert.equal(a.askExport().shown,4)
  await assert.rejects(details('P006'))
  assert.deepEqual(ids(await b.report()),ids(initial))
  assert.equal(b.describe().lastReview,undefined)
  await a.review({image:''})
  assert.deepEqual(a.describe().lastReview,{action:'undo',included:false})
  const reverted=await a.report()
  assert.deepEqual(reverted.filters,initial.filters)
  assert.deepEqual(reverted.steps,initial.steps)
  assert.deepEqual(ids(reverted),ids(initial))
  assert.equal(a.askExport().shown,3)
  assert.equal(a.ops.filter(op=>op==='scan').length,2)
  assert.deepEqual(await hashes(),before)
})

test('a resolved pair cannot override another exclusion and can be undone from that step',async t=>{
  const a=start(t)('still-excluded')
  await a.scan()
  a.edit({paired:['T2'],status:'miss'})
  const initial=await a.report()
  assert.deepEqual(ids(initial),['P003'])
  assert.ok(initial.steps[0].removed.some(v=>v.id==='P006' && v.reviewable))
  await a.review({reviewId:'P006'})
  const r=await a.report()
  assert.deepEqual(r.filters,initial.filters)
  assert.deepEqual(ids(r),['P003'])
  assert.deepEqual(r.steps.map(s=>s.remaining),[5,1])
  assert.ok(r.steps[1].removed.some(v=>v.id==='P006' && v.reviewable && v.reason==='未见异常'))
  assert.deepEqual(a.describe().lastReview,{action:'confirm',included:false})
  await a.review({reviewId:'P006',image:''})
  assert.deepEqual((await a.report()).steps,initial.steps)
})

test('an excluded candidate changed on disk cannot be trialled or confirmed',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'review-candidate-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await cp(root,dir,{recursive:true})
  const a=start(t)('changed')
  await a.scan({root:dir})
  a.edit({paired:['T2']})
  const original=await a.report()
  const {revision,token}=original
  await utimes(join(dir,mask),1000,1000)
  const args={revision,token,reviewId:'P006',image,mask}
  await assert.rejects(a.rpc('sessionPreview',{...args,trial:true}),/变化/)
  await assert.rejects(a.rpc('sessionReview',args),/变化/)
  assert.deepEqual(await a.report(),original)
})

test('an in-flight base preview cannot outlive a filter change',async t=>{
  const engine=worker()
  const sessionId='concurrent'
  const app=createService({},{close:()=>engine.close(),async run(req,...args){
    const result=await engine.run(req,...args)
    if(req.op==='preview')app.catalog.filter({sessionId,filter:{status:'miss'}})
    return result
  }})
  t.after(()=>app.close())
  await app.catalog.scan({...rules,sessionId})
  const {token}=await app.call('sessionReport',{sessionId})
  await assert.rejects(app.call('sessionPreview',{sessionId,token,image:'P001/T2.nii.gz'}),/更新/)
})
