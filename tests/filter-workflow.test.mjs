import assert from 'node:assert/strict'
import test from 'node:test'
import {applyFilters, replayFilters, publicSteps, sanitizeSteps, FilterError} from '../filter-workflow.mjs'

// In-memory equivalent of the nine groups. The scanner and catalog have
// separate integration tests. No patient records or test files are required.
function batch() {
  const cases=[]
  for (let n=1;n<=9;n++) {
    const id='P00'+n, absent=n===9
    const flags=['','','','missing_modality','grid_mismatch','empty_mask','ambiguous_mask','missing_mask','','absent_case']
    const issues=flags[n]?[{code:flags[n]}]:[]
    if (n===7) issues.push({code:'missing_label'})
    const images=[],masks=[],sequences={}
    if (!absent) {
      if(n!==3) {
        images.push({format:'NIfTI',modality:'T1',path:id+'/T1'})
        sequences.T1={images:1,masks:0,annotated:false,nonempty:false,aligned:false,paired:false}
      }
      images.push({format:'NIfTI',modality:'T2',path:id+'/T2'})
      if(n===6) images.push({format:'NIfTI',modality:'T2',path:id+'/T2_b'})
      if(n!==7) masks.push({modality:'T2',image:n===6?'':id+'/T2',
        state:({4:'grid',5:'empty',6:'ambiguous'})[n]||'ok'})
      sequences.T2={images:n===6?2:1,masks:masks.length,annotated:!!masks.length,
        nonempty:n!==5 && n!==7,aligned:![4,6,7].includes(n),paired:[1,2,3,8].includes(n)}
    }
    cases.push({id,absent,issues,images,masks,sequences,tableLabels:[true,n!==7]})
  }
  return {data:{cases,labelFields:['group','outcome'],isRoster:true},rows:cases,filters:[],steps:[],
    observed:['T2'],config:{required:['T1','T2']},totals:{folderCounts:{}},byCase:new Map(),directories:new Map()}
}

const ids=b=>b.rows.map(c=>c.id)
const update=(b,filter,action='add')=>({...b,...applyFilters(b,{filter,action})})
const miss={status:'miss'}, pair={paired:['T2']}, outcome={fields:['结局']}

test('status and pairing commute, replacement, removal and clear always use the full inventory',()=>{
  const b=batch(), a=update(b,miss), p=update(b,pair)
  assert.equal(a.rows.length,3)
  assert.equal(p.rows.length,4)
  for (const [first,second] of [[a,pair],[p,miss]]) {
    const both=update(first,second)
    assert.deepEqual(ids(both),['P003'])
    assert.deepEqual(both.steps.map(s=>s.remaining),[first.rows.length,1])
    assert.deepEqual(update(both,second,'remove'),first)
    assert.deepEqual(applyFilters(both,{action:'remove',index:1}).rows,first.rows)
    assert.deepEqual(applyFilters(both,{action:'clear'}),{rows:b.data.cases,filters:[],steps:[]})
    assert.deepEqual(applyFilters(both,{filter:pair}).rows,p.rows)
    assert.deepEqual(applyFilters(both,{filter:pair,action:'replace'}).rows,p.rows)
    assert.deepEqual(applyFilters(first,{filter:second,refine:true}).steps,both.steps)
  }
  assert.deepEqual(ids(update(a,{status:'review'})),['P004','P005','P006'])
  assert.equal(b.filters.length,0)
  assert.equal(b.rows.length,9)
})

test('multi-sequence presence, field presence and paired candidates are separate, ordered steps',()=>{
  const b=batch()
  const selected=update(b,{images:['T1','T2'],fields:['OUTCOME'],paired:['T2']})
  assert.deepEqual(selected.filters,[{images:['T1']},{images:['T2']},{fields:['outcome']},pair])
  assert.deepEqual(selected.steps.map(s=>[s.before,s.remaining,s.excluded]),[[9,7,2],[7,7,0],[7,6,1],[6,3,3]])
  assert.deepEqual(ids(selected),['P001','P002','P008'])
  const removed=selected.steps.flatMap(s=>s.removed.map(m=>m.id))
  assert.equal(new Set(removed).size,6)
  assert.deepEqual(removed,['P003','P009','P007','P004','P005','P006'])
  assert.deepEqual(selected.steps.at(-1).removed.map(m=>m.reason),
    ['影像与标注网格不符','标注无前景','影像与标注对应关系待确认'])
  for (const step of selected.steps) {
    assert.equal(step.reasons.reduce((n,r)=>n+r.count,0),step.excluded)
    assert.equal(step.removed.length,step.excluded)
  }
  assert.deepEqual(update(selected,outcome),selected)
  assert.deepEqual(update(selected,{images:['T2','T1','T1']}),selected)
  assert.deepEqual(update(selected,{images:['T1']},'remove').rows,update(b,pair).rows)
  assert.deepEqual(update(selected,{fields:['结局'],images:['T1','T2']},'remove'),update(b,pair))
  assert.deepEqual(ids(update(b,{paired:['T2'],images:['T2','T1'],fields:['结局']})),ids(selected))
  assert.equal(update(b,{annotated:['T2']}).rows.length,7)
  assert.equal(update(b,{nonempty:['T2']}).rows.length,6)
  assert.equal(update(b,{aligned:['T2']}).rows.length,5)
  assert.equal(update(b,{annotated:['T1','T2']}).rows.length,0)
})

test('replay uses revised sequence decisions and restores the same exclusions after undo',()=>{
  const before=update(batch(),pair)
  const next=batch()
  next.data.cases[5].sequences.T2.paired=true
  next.data.cases[5].issues=[]
  const after=replayFilters(next,before.filters)
  assert.deepEqual(ids(after),['P001','P002','P003','P006','P008'])
  assert.deepEqual(after.filters,before.filters)
  assert.equal(after.steps[0].excluded,4)
  assert.deepEqual(replayFilters(batch(),after.filters).steps,before.steps)
  assert.equal(before.steps[0].excluded,5)
})

test('opposite conditions replace each other while independent requirements accumulate',()=>{
  const initial=batch()
  const missing=update(initial,{issue:'missing_modality',modality:'T1'})
  assert.deepEqual(missing.filters,[{modality:'T1'}])
  assert.deepEqual(ids(missing),['P003'])
  assert.deepEqual(update(missing,{images:['T1']}),update(initial,{images:['T1']}))
  assert.deepEqual(update(update(initial,{issue:'no_mask'}),{issue:'has_mask'}),update(initial,{issue:'has_mask'}))
  const selected=update(initial,{issue:'missing_label',query:'p007'})
  assert.deepEqual(update(selected,{query:'P007'}),selected)
  assert.deepEqual(update(selected,{query:'P008',issue:'has_label'}).filters,[{query:'P008'},{issue:'has_label'}])
  assert.deepEqual(update(initial,{fields:['分组','GROUP','组别']}).filters,[{fields:['group']}])
  initial.data.labelFields=['分组','结局']
  assert.deepEqual(update(initial,{fields:['outcome','group']}).filters,[{fields:['结局']},{fields:['分组']}])
  initial.data.labelFields=['GROUP','分组']
  assert.deepEqual(update(initial,{fields:['group','分组']}).steps.map(s=>s.label),['「GROUP」已填写','「分组」已填写'])
})

test('legacy folder groups and equivalent directory labels share one condition without mixing levels',()=>{
  const b=batch()
  b.config.useDirectoryLabels=true
  b.totals.folderCounts={HGG:1,LGG:1}
  for(const [i,name] of ['HGG','LGG'].entries()){
    const c=b.data.cases[i]
    c.folderGroup=name
    b.byCase.set(c.id,name)
    b.directories.set(name,1)
  }
  const hgg=update(b,{folderGroup:'HGG'})
  const lgg=update(b,{directoryLabel:'LGG'})
  assert.deepEqual(update(hgg,{directoryLabel:'HGG'}),hgg)
  assert.deepEqual(update(hgg,{folderGroup:'LGG'}),lgg)
  assert.deepEqual(update(lgg,{folderGroup:'LGG'},'remove').filters,[])
  b.byCase.set('P001','LGG')
  b.byCase.set('P002','HGG')
  const independent=update(b,{folderGroup:'HGG',directoryLabel:'LGG'})
  assert.deepEqual(ids(independent),['P001'])
  assert.equal(independent.steps.length,2)
})

test('local labels and exclusions remain available for export, agent steps contain only vetted labels and counts',()=>{
  const b=batch()
  b.data.labelFields=['privateField','outcome']
  b.config.useDirectoryLabels=true
  b.directories.set('privateFolder',1)
  b.directories.set('HGG',1)
  b.byCase.set('P001','privateFolder')
  b.byCase.set('P002','HGG')
  const selected=update(b,{query:'P001',directoryLabel:'privateFolder',fields:['privateField','outcome'],paired:['T2']})
  assert.deepEqual(ids(selected),['P001'])
  assert.match(selected.steps[0].label,/P001/)
  assert.match(selected.steps[1].label,/privateFolder/)
  assert.match(selected.steps[2].label,/privateField/)
  const visible=publicSteps(selected)
  assert.deepEqual(visible.map(s=>s.label),['按编号筛选','指定目录标签','指定字段已填写','结局已填写','T2 配对'])
  assert.doesNotMatch(JSON.stringify(visible),/private|P00|removed|query|directoryLabel|field/i)
  assert.equal(publicSteps(update(b,{directoryLabel:'HGG'}))[0].label,'目录标签 HGG')
  const injected=visible.map(s=>({...s,removed:['private'],comment:'P009',
    reasons:s.reasons.map(r=>({...r,patient:'P001'}))}))
  assert.deepEqual(sanitizeSteps(injected,{total:9,shown:1}),visible)
  for (const bad of [{before:8},{remaining:-1},{excluded:7.5},{label:'privateFolder'},
    {reasons:[]},{reasons:[{reason:'P001',count:8}]},{reasons:[{reason:'编号不匹配',count:7}]}]) {
    assert.throws(()=>sanitizeSteps([{...visible[0],...bad}]),FilterError)
  }
  assert.throws(()=>sanitizeSteps(visible,{total:8,shown:1}),FilterError)
  assert.throws(()=>sanitizeSteps(visible,{total:9,shown:0}),FilterError)
  assert.throws(()=>sanitizeSteps([...visible,visible[0]]),FilterError)
})

test('reject malformed, unsupported, ambiguous or stale conditions without changing the selection',()=>{
  const b=update(batch(),pair), original=structuredClone(b)
  for (const filter of [null,[],{unknown:'x'},{status:'ok'},{issue:'__proto__'},{images:[]},
    {fields:['unlisted']},{fields:[1]},{fields:[]},{modality:'unknown'},{query:' '},
    {paired:['bad']},{directoryLabel:'absent'},{images:['T1'],modality:'T1'},
    {modality:'T2',issue:'no_mask'}, {annotated:'T2'}, {aligned:['T2',null]}, {folderGroup:'other'}]) {
    assert.throws(()=>applyFilters(b,{filter}),FilterError)
  }
  for (const op of [null,[],{select:'all'},{action:'unknown'},{action:'add'},{action:'remove'},{action:'clear',filter:pair},
    {action:'remove',index:-1},{action:'remove',index:3},{action:'remove',index:0.5},
    {action:'remove',index:0,filter:pair},{action:'add',filter:pair,index:0},{action:'remove',filter:miss},
    {refine:'true',filter:pair}]) assert.throws(()=>applyFilters(b,op),FilterError)
  assert.deepEqual(b,original)
  const noRoster=batch()
  noRoster.data.labelFields=[]
  noRoster.data.isRoster=false
  noRoster.config.required=[]
  noRoster.observed=[]
  assert.throws(()=>update(noRoster,outcome),/字段/)
  assert.throws(()=>update(noRoster,{issue:'missing_label'}),/标签/)
  assert.throws(()=>update(noRoster,{issue:'absent_case'}),/名单/)
  assert.throws(()=>update(noRoster,{issue:'complete_modalities'}),/必需序列/)
  assert.throws(()=>update(noRoster,{issue:'missing_observed'}),/常见序列/)
  noRoster.data.labelFields=['分组','组别']
  assert.throws(()=>update(noRoster,{fields:['group']}),/唯一/)
  const wide=batch()
  wide.data.labelFields=Array.from({length:24},(_,i)=>'field'+i)
  const full=update(wide,{fields:wide.data.labelFields})
  assert.equal(full.steps.length,24)
  assert.throws(()=>update(full,pair),/过多/)
})
