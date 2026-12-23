import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {createService} from '../index.mjs'
import {registerTools} from '../host-tools.mjs'
import {imagingIntent} from '../imaging-turns.mjs'

const root=fs.mkdtempSync(path.join(tmpdir(),'dsh-clinical-'))
const input=path.join(root,'data')
execFileSync(process.env.DSH_RESEARCH_PYTHON||'python',['-B',
  fileURLToPath(new URL('./fixtures/clinical.py',import.meta.url)),input])
test.after(()=>fs.rmSync(root,{recursive:true,force:true}))
const a='中心甲/P001',b='中心乙/P001'
const pick=(r,id)=>r.cases.find(c=>c.id===id)
const auth=r=>({token:r.token,revision:r.revision})
const sourceHash=folder=>fs.readdirSync(folder,{recursive:true}).sort().flatMap(rel=>{
  const f=path.join(folder,rel)
  return fs.statSync(f).isFile()?[[rel,createHash('sha256').update(fs.readFileSync(f)).digest('hex')]]:[]
})
function fixture(t) {
  const tmp=fs.mkdtempSync(path.join(root,'run-'))
  const data=path.join(tmp,'source')
  fs.cpSync(input,data,{recursive:true})
  const services=[]
  t.after(()=>services.forEach(s=>s.close()))
  function connect(sessionId,shared) {
    const service=shared??createService({},undefined,{libraryRoot:path.join(tmp,'state')})
    services.push(service)
    const c=service.catalog
    const manage=(action,p={})=>c.manage({sessionId,action,...p})
    const rpc=(method,p={})=>service.call('session'+method,{sessionId,...p})
    const report=()=>rpc('Report')
    const clinical=async(caseId,p)=>rpc('Dataset',{...auth(await report()),caseId,
      action:p?'clinical':'clinicalDetail',...p})
    const filter=(filter,action='add')=>c.filter({sessionId,action,filter})
    const defs=new Map()
    let text=''
    registerTools({tools:{register:d=>defs.set(d.name,d)},workingDirectory:{get:()=>data}},c,
      {definitions:defs,current:()=>({kind:'current',text})})
    const tool=(name,args={},message='')=>{
      text=message
      return defs.get(name+'_imaging_data').execute(args,{agent:{session:{id:sessionId}},signal:new AbortController().signal})
    }
    const scan=async(extra={})=>{
      const probe=await c.probe({sessionId,root:data})
      const summary=await tool('organize',{layoutId:probe.layoutId,caseLevel:2,labelLevel:0,...extra})
      return {probe,summary}
    }
    const apply=()=>manage('apply',{changeId:c.changeId(sessionId)})
    return {sessionId,service,c,manage,rpc,report,clinical,filter,tool,scan,apply}
  }
  return {data,tmp,connect}
}

test('mixed CT and MR inventory distinguishes site, series, missing row, blank, zero and protected counts',async t=>{
  const {connect}=fixture(t),s=connect('A')
  const {probe,summary}=await s.scan()
  assert.deepEqual(probe.tables,{csv:1,xlsx:1,nested:1})
  assert.deepEqual([summary.total,summary.centerCount,summary.clinicalTables,summary.tableMatched,
    summary.tableBlank,summary.tableUnmatched,summary.effectiveLabelGroups],[6,2,2,5,1,1,4])
  assert.deepEqual(summary.imagingTypeCounts,{CT:1,MR:5})
  assert.equal(summary.needsPrimaryGroups,1)
  assert.deepEqual(summary.centerCounts.map(r=>r.groups),[3,3])
  assert.doesNotMatch(JSON.stringify([probe,summary]),/中心甲|病例表\.xlsx|P001|Arterial CT|LOCAL_PATIENT|核对记录/)
  const r=await s.report()
  assert.equal(pick(r,a).center,'中心甲')
  assert.deepEqual(pick(r,a).tableValues,['0'])
  assert.deepEqual(pick(r,b).tableValues,['1'])
  assert.equal(pick(r,b).cellEvidence,undefined)
  assert.equal((await s.clinical(b)).fields[0].evidence[1].sheet,'核对记录')
  assert.equal((await s.tool('filter',{center:'中心甲'},'保留中心甲')).shown,3)
  assert.equal((await s.tool('filter',{labelEquals:{field:'标签',value:'0'}},'label 为 0')).shown,1)
  assert.deepEqual((await s.report()).cases.map(c=>c.id),[a])
  const whatIf=await s.tool('simulate',{action:'replace',imagingType:'MR',series:'T2'},'假如需要 T2')
  assert.equal(whatIf.shown,5)
  assert.equal(whatIf.currentShown,1)
  assert.equal((await s.tool('filter',{applySimulation:true})).shown,5)
  assert.equal(s.filter({issue:'unmatched_table'}).shown,1)
  assert.equal(s.filter({issue:'missing_label'}).shown,1)
  assert.equal(s.filter({series:'Arterial CT'},'replace').shown,1)
  assert.doesNotMatch(JSON.stringify(await s.tool('describe')),/Arterial CT|中心甲|P001/)
  await assert.rejects(s.tool('filter',{center:'中心甲'},'保留最好的中心'),/明确提供/)
  assert.throws(()=>s.filter({center:'不存在'}),/中心/)
})

test('a case edit is local, reversible and replayed into cohorts, trials, snapshots and subsequent sessions',async t=>{
  const {connect,data}=fixture(t),s=connect('A')
  const before=sourceHash(data)
  await s.scan()
  await assert.rejects(s.clinical(a,{kind:'label',field:'label',value:'1'}),/保存/)
  await s.manage('save',{name:'混合'})
  s.filter({labelEquals:{field:'label',value:'1'}})
  await s.manage('saveCohort',{name:'研究组'})
  await s.manage('freeze',{name:'基线'})
  const r=await s.report()
  assert.equal(r.cases.length,2)
  await s.tool('simulate',{action:'clear'})
  const other=connect('B',s.service)
  await other.manage('open',{name:'混合'})
  const old=await other.report()
  const next=await s.clinical(a,{kind:'label',field:'label',value:'1',note:'核对原表后更改'})
  assert.deepEqual([next.shown,next.manualLabelGroups,next.cohortCounts[0].shown],[3,1,3])
  assert.equal((await s.tool('describe',{includeSimulation:true})).pendingSimulation,null)
  assert.equal((await other.report()).dataset.outdated,true)
  await assert.rejects(other.rpc('Dataset',{...auth(old),caseId:a,action:'clinicalDetail'}),/更新/)
  await assert.rejects(s.rpc('Dataset',{...auth(r),caseId:a,action:'clinicalDetail'}),/更新/)
  await assert.rejects(s.manage('clinical',{kind:'label',caseId:a,field:'label',value:'0'}),/本机/)
  const detail=await s.clinical(a)
  assert.equal(detail.fields[0].original,'0')
  assert.equal(detail.fields[0].value,'1')
  assert.equal(detail.fields[0].manual.note,'核对原表后更改')
  const ct=pick(await s.report(),a)
  await s.clinical(a,{kind:'primary',image:ct.images[0].path,mask:ct.masks[0].path})
  assert.equal((await s.clinical(a,{kind:'review'})).reviewedGroups,1)
  assert.doesNotMatch(JSON.stringify([await s.report(),await s.tool('describe')]),/核对原表后更改/)
  await s.manage('freeze',{name:'修订后'})
  const snap=await s.manage('snapshot',{name:'修订后'})
  const sheet=await s.rpc('Dataset',{...auth(await s.report()),action:'labelExport'})
  assert.deepEqual(sheet.rows.find(c=>c.id===a).values,['1'])
  await assert.rejects(s.manage('labelExport'),/本机/)
  const row=snap.cases.find(c=>c.caseId===a)
  assert.equal(row.labels.label,'1')
  assert.ok(row.reviewedAt)
  assert.deepEqual(row.manualFields,['label'])
  assert.equal(row.center,'中心甲')
  assert.equal(row.labelSources[0].row,2)
  s.service.close()
  const restarted=connect('C')
  assert.equal((await restarted.manage('open',{name:'混合'})).shown,3)
  assert.equal((await restarted.clinical(a)).fields[0].value,'1')
  await restarted.clinical(a,{kind:'review',reset:true})
  const reset=await restarted.clinical(a,{kind:'label',field:'label',reset:true})
  assert.deepEqual([reset.shown,reset.manualLabelGroups,reset.reviewedGroups],[2,0,0])
  assert.equal((await restarted.clinical(a)).fields[0].value,'0')
  assert.equal((await restarted.manage('snapshot',{name:'基线'})).caseCount,2)
  assert.equal((await restarted.manage('snapshot',{name:'修订后'})).caseCount,3)
  assert.deepEqual(sourceHash(data),before)
})

test('choosing one verified CT ROI retains alternatives, updates the pair filter, and is independently reversible',async t=>{
  const {connect}=fixture(t),s=connect('A')
  await s.scan()
  await s.manage('save',{name:'靶区'})
  const r=await s.report(),row=pick(r,a),image=row.images[0].path
  assert.equal(row.needsPrimary,true)
  assert.equal(row.verifiedPair,false)
  const mask=row.masks.find(m=>m.path.includes('瘤体')).path
  for(const m of row.masks) {
    assert.equal(m.primaryOption,true)
    assert.ok((await s.rpc('Preview',{...auth(r),image,mask:m.path})).overlay)
  }
  await assert.rejects(s.clinical(a,{kind:'primary',image,mask:pick(r,b).masks[0].path}),/非空/)
  await assert.rejects(s.clinical(a,{kind:'review'}),/主 ROI/)
  assert.equal(s.filter({issue:'verified_pair'}).shown,2)
  const update=await s.clinical(a,{kind:'primary',image,mask})
  assert.deepEqual([update.shown,update.confirmedPairGroups,update.primaryGroups],[3,3,1])
  const after=await s.report()
  assert.equal(pick(after,a).masks.length,2)
  assert.ok(pick(after,a).masks.find(m=>m.path===mask).primary)
  await s.manage('freeze',{name:'双标注'})
  const shot=await s.manage('snapshot',{name:'双标注'})
  const ct=shot.cases.find(c=>c.caseId===a).images[0]
  assert.equal(ct.masks.length,2)
  assert.equal(ct.masks.filter(m=>m.selected).length,1)
  assert.equal(ct.masks.find(m=>m.selected).primaryBy,'manual')
  assert.equal(shot.files.find(f=>f.id===ct.masks.find(m=>m.selected).file).path,mask)
  assert.equal((await s.clinical(a,{kind:'primary',image,reset:true})).shown,2)
  assert.equal(s.filter({issue:'needs_primary'},'replace').shown,1)
})

test('missing source row and effective manual value remain independent, including nonbinary custom values',async t=>{
  const {connect}=fixture(t),s=connect('A')
  const id='中心乙/P003'
  await s.scan()
  await s.manage('save',{name:'表格'})
  await s.clinical(id,{kind:'label',field:'label',value:'局部核定'})
  const r=await s.report(),out=await s.tool('describe')
  assert.deepEqual([out.tableMatched,out.tableUnmatched,out.tableBlank,out.effectiveLabelGroups],[5,1,1,5])
  assert.equal(pick(r,id).tableLabels[0],true)
  assert.doesNotMatch(JSON.stringify([out,r]),/局部核定/)
  assert.equal((await s.clinical(id)).fields[0].value,'局部核定')
  assert.equal(s.filter({labelEquals:{field:'label',value:'局部核定'}}).shown,1)
  assert.equal(s.filter({issue:'unmatched_table'}).shown,1)
  await assert.rejects(s.clinical(id,{kind:'label',field:'__proto__',value:'no'}),/字段/)
  await assert.rejects(s.clinical(id,{kind:'label',field:'label',value:'bad\nvalue'}),/单行/)
  await assert.rejects(s.clinical(id,{kind:'label',field:'label',value:'1',note:'x'.repeat(241)}),/备注/)
})

test('changed source evidence retires the old override and review, while unrelated rows preserve decisions',async t=>{
  const {data,connect}=fixture(t),s=connect('A')
  await s.scan()
  await s.manage('save',{name:'补交'})
  await s.clinical(a,{kind:'label',field:'label',value:'1'})
  await s.clinical(b,{kind:'label',field:'label',value:'0'})
  await s.clinical(b,{kind:'review'})
  const csv=path.join(data,'labels.csv')
  fs.writeFileSync(csv,fs.readFileSync(csv,'utf8').replace('中心乙,P001,1','中心乙,P001,0'))
  await assert.rejects(s.clinical(a,{kind:'label',field:'label',reset:true}),/变化/)
  await s.manage('stage')
  const pending=await s.report()
  assert.equal(pending.dataset.pending.resetClinical,1)
  assert.equal(pending.dataset.pending.resetReviews,1)
  await s.apply()
  const d=await s.clinical(b)
  assert.equal(d.reviewedAt,undefined)
  assert.equal(d.fields[0].manual.stale,true)
  assert.equal(d.fields[0].conflict,true)
  assert.equal(d.fields[0].value,null)
  assert.equal((await s.clinical(a)).fields[0].value,'1')
  await assert.rejects(s.manage('freeze',{name:'不应固定'}),/冲突|重核/)
  await s.clinical(b,{kind:'label',field:'label',value:'0'})
  assert.equal((await s.clinical(b)).fields[0].value,'0')
  assert.equal((await s.tool('describe')).tableConflicts,0)
})

test('short follow-ups about centers, labels and review are in scope; hypothetical questions are read only',()=>{
  for(const text of ['只看中心乙','label 为 0 的有几例？','哪些还没核阅？','筛出尚未审核的','如果只看主 ROI 呢？']) {
    const intent=imagingIntent({source:{kind:'user'},content:[{type:'text',text}]},'report')
    assert.equal(intent?.kind,'current')
    if(text.includes('？'))assert.equal(intent.readOnly,true)
  }
})

test('manual label without an original table is explicit, filterable and never counted as a matched row',async t=>{
  const {data,connect}=fixture(t),s=connect('A')
  fs.unlinkSync(path.join(data,'labels.csv'))
  fs.unlinkSync(path.join(data,'中心乙','病例表.xlsx'))
  await s.scan()
  await s.manage('save',{name:'无表'})
  const first=await s.clinical(b,{kind:'label',field:'label',value:'0'})
  assert.deepEqual([first.tableMatched,first.tableUnmatched,first.effectiveLabelGroups],[0,6,1])
  const shown=await s.tool('filter',{labelEquals:{field:'label',value:'0'}},'保留 label 为 0 的')
  assert.equal(shown.shown,1)
  const updated=await s.clinical(b,{kind:'label',field:'label',reset:true})
  assert.equal(updated.shown,6)
  assert.equal(updated.invalidatedFilters.length,1)
  assert.equal((await s.report()).labelFields.length,0)
})

test('saved site criteria and exact local fields never expose names in agent steps or survive lost prerequisites',async t=>{
  const {data,connect}=fixture(t),s=connect('A')
  await s.scan()
  await s.manage('save',{name:'分中心'})
  s.filter({center:'中心甲',imagingType:'MR'})
  await s.manage('saveCohort',{name:'甲中心 MR'})
  const profile=await s.c.probe({sessionId:'A',root:data})
  const summary=await s.tool('organize',{layoutId:profile.layoutId,caseLevel:2,centerLevel:0,labelLevel:0})
  assert.equal(summary.shown,5)
  assert.equal(summary.invalidatedFilters[0].label,'指定中心')
  assert.equal(summary.blockedCohorts,1)
  assert.deepEqual((await s.report()).filters,[{imagingType:'MR'}])
  assert.doesNotMatch(JSON.stringify(summary),/中心甲|中心乙|甲中心 MR|P001/)
})

test('unrelated case switching and foreign grants cannot reach a case table or run a label export',async t=>{
  const {connect}=fixture(t),s=connect('A'),other=connect('B',s.service)
  await s.scan()
  await s.manage('save',{name:'边界'})
  await other.scan()
  const scope=auth(await s.report())
  for(const action of ['clinicalDetail','clinical','labelExport']){
    await assert.rejects(other.rpc('Dataset',{...scope,action,caseId:a}),/更新/)
  }
  await assert.rejects(s.clinical('../中心甲/P001'),/选择/)
  await assert.rejects(s.clinical(a,{kind:'label',field:'label',value:1}),/单行/)
  assert.equal((await s.report()).dataset.version,1)
})
