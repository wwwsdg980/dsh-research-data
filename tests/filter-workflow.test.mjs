import assert from 'node:assert/strict'
import test from 'node:test'
import {applyFilters, replayFilters, reconcileFilters, publicSteps, sanitizeSteps,
  publicInvalidations, sanitizeInvalidations, FilterError} from '../filter-workflow.mjs'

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
    observed:['T2'],config:{required:['T1','T2'],maskFor:'T2'},totals:{folderCounts:{}},byCase:new Map(),directories:new Map()}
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

function withoutRequirements() {
  const b=batch()
  b.config.required=[]
  b.config.maskFor=''
  for (const c of b.data.cases)
    c.issues=c.issues.filter(i=>!['missing_modality','missing_mask'].includes(i.code))
  return b
}

test('missing checks distinguish findings, zero findings and unavailable checks',()=>{
  const unchecked=withoutRequirements(), unchanged=structuredClone(unchecked)
  const complete=batch()
  complete.data.cases=complete.data.cases.slice(0,2)
  for (const [issue,id,pattern] of [['missing_modality','P003',/必需序列/],['missing_mask','P007',/标注目标/]]) {
    const found=update(batch(),{issue})
    assert.deepEqual(ids(found),[id])
    const zero=reconcileFilters(complete,found.filters)
    assert.deepEqual([zero.rows.length,zero.steps[0].excluded,zero.invalidatedFilters],[0,2,[]])
    assert.equal(update(complete,{issue}).rows.length,0)
    assert.throws(()=>update(unchecked,{issue}),pattern)
    const cleared=reconcileFilters(unchecked,found.filters)
    assert.deepEqual([cleared.rows.length,cleared.steps,cleared.filters],[9,[],[]])
    assert.equal(cleared.invalidatedFilters[0].label,found.steps[0].label)
    assert.match(cleared.invalidatedFilters[0].reason,pattern)
  }
  assert.deepEqual(unchecked,unchanged)
  const noTarget=batch()
  noTarget.config.maskFor=''
  assert.equal(update(noTarget,{issue:'complete_modalities'}).rows.length,7)
  assert.throws(()=>update(noTarget,{issue:'missing_mask'}),/标注目标/)
})

test('clearing requirements preserves T2 pairing, even when no prior matches survived',()=>{
  const b=batch(), clear=withoutRequirements()
  const complete={issue:'complete_modalities'}
  for(const [first,second] of [[complete,pair],[pair,complete]]) {
    const previous=update(update(b,first),second)
    assert.equal(previous.rows.length,3)
    const actual=reconcileFilters(clear,previous.filters)
    assert.deepEqual(ids(actual),['P001','P002','P003','P008'])
    assert.deepEqual(actual.filters,[pair])
    assert.deepEqual(actual.steps,update(clear,pair).steps)
    assert.deepEqual(actual.invalidatedFilters.map(i=>i.label),['必需序列齐全'])
    assert.deepEqual(publicInvalidations(actual),actual.invalidatedFilters)
  }
  const empty=update(update(b,{issue:'missing_mask'}),pair)
  assert.equal(empty.rows.length,0)
  assert.equal(reconcileFilters(clear,empty.filters).rows.length,4)
  const masked=update(update(b,{issue:'missing_mask'}),{issue:'missing_modality'})
  assert.deepEqual(reconcileFilters(clear,masked.filters).invalidatedFilters.map(i=>i.label),
    ['缺指定标注','缺必需序列'])
  assert.throws(()=>update(clear,complete),/必需序列/)
})

test('reconciliation checks each item independently in order, recalculating exclusions from the new batch',()=>{
  const filters=[{issue:'absent_case'},{images:['T1']},{fields:['group']},{fields:['outcome']},
    {issue:'missing_mask'},pair,{issue:'missing_observed'}]
  const b=withoutRequirements()
  b.data.isRoster=false
  b.data.labelFields=['outcome']
  b.data.cases.forEach(c=>{c.tableLabels=c.tableLabels.slice(1)})
  b.observed=[]
  const restored=reconcileFilters(b,filters)
  assert.deepEqual(restored.filters,[{images:['T1']},{fields:['outcome']},pair])
  assert.deepEqual(restored.steps.map(s=>[s.before,s.remaining,s.excluded]),[[9,7,2],[7,6,1],[6,3,3]])
  assert.deepEqual(restored.steps.at(-1).removed.map(r=>r.id),['P004','P005','P006'])
  assert.deepEqual(restored.invalidatedFilters.map(i=>i.label),['整组未收','分组已填写','缺指定标注','缺常见序列'])
  assert.equal(publicSteps({...b,...restored}).length,3)
  assert.deepEqual(reconcileFilters(b,restored.filters).invalidatedFilters,[])
  for (const issue of ['absent_case','extra_case']) {
    assert.throws(()=>update(b,{issue}),/名单/)
    assert.match(reconcileFilters(b,[{issue}]).invalidatedFilters[0].reason,/名单/)
  }
  assert.equal(update(b,{issue:'missing_label'}).rows.length,1)
  assert.throws(()=>reconcileFilters(b,[{unknown:'invalid'}]),FilterError)
})

test('replaying labels never switches from a table to folders or silently rebinds a different field',()=>{
  const b=batch()
  b.config.useDirectoryLabels=true
  b.directories.set('HGG',1)
  b.byCase.set('P001','HGG')
  const before=structuredClone(b)
  b.data.labelFields=[]
  for (const [table,folder] of [['missing_label','missing_directory_label'],['has_label','has_directory_label']]) {
    const prior=update(before,{issue:table})
    const cleared=reconcileFilters(b,prior.filters)
    assert.equal(cleared.filters.length,0)
    assert.match(cleared.invalidatedFilters[0].reason,/病例表标签/)
    assert.throws(()=>replayFilters(b,prior.filters),/病例表标签/)
    const fresh=update(b,{issue:table})
    assert.deepEqual(fresh.filters,[{issue:folder}])
    assert.deepEqual(reconcileFilters(before,fresh.filters).filters,[{issue:folder}])
    const missing=reconcileFilters(batch(),fresh.filters)
    assert.match(missing.invalidatedFilters[0].reason,/目录标签/)
  }
  b.data.labelFields=['group','结局']
  const previous=update(before,{fields:['结局']})
  assert.deepEqual(previous.filters,[{fields:['outcome']}])
  assert.equal(reconcileFilters(b,previous.filters).filters.length,0)
  assert.deepEqual(update(b,{fields:['outcome']}).filters,[{fields:['结局']}])
  const changed=reconcileFilters(b,[{folderGroup:'HGG'},{directoryLabel:'LGG'},pair])
  assert.deepEqual(changed.invalidatedFilters.map(f=>f.label),['来源 HGG','目录标签 LGG'])
  assert.deepEqual(changed.filters,[pair])
})

test('named series filters work without requirements and fail only when NIfTI cannot be checked',()=>{
  const b=withoutRequirements()
  assert.deepEqual(ids(update(b,{issue:'missing_modality',modality:'T1'})),['P003'])
  const criteria=[{modality:'T1'},...['images','paired','annotated','nonempty','aligned'].map(key=>({[key]:['ADC']}))]
  const dicom=batch()
  dicom.data.cases=[{id:'demo',issues:[],images:[{format:'DICOM',modality:'CT'}],sequences:{},
    masks:[{dicomImage:'ct/series'}]}]
  for (const criterion of criteria) {
    const selected=update(b,criterion)
    if (!criterion.modality) assert.equal(selected.rows.length,0)
    assert.deepEqual(reconcileFilters(b,selected.filters).filters,[criterion])
    assert.throws(()=>update(dicom,criterion),/NIfTI/)
  }
  const valid={status:'pass'}
  const result=reconcileFilters(dicom,[...criteria,valid])
  assert.deepEqual(result.filters,[valid])
  assert.equal(result.invalidatedFilters.length,criteria.length)
  assert.ok(result.invalidatedFilters.every(i=>/NIfTI/.test(i.reason)))
})

test('invalidation labels are local, model output redacts arbitrary names and rejects unexpected reasons',()=>{
  const b=batch()
  b.data.labelFields=[]
  const stale=[{fields:['sensitive field']},{directoryLabel:'private folder'},{issue:'has_label'}]
  const result=reconcileFilters(b,stale)
  assert.match(result.invalidatedFilters[0].label,/sensitive field/)
  assert.match(result.invalidatedFilters[1].label,/private folder/)
  const visible=publicInvalidations(result)
  assert.deepEqual(visible.map(i=>i.label),['指定字段已填写','指定目录标签','病例表标签已填'])
  assert.doesNotMatch(JSON.stringify(visible),/sensitive|private|P00/)
  assert.deepEqual(publicInvalidations({}),[])
  assert.deepEqual(sanitizeInvalidations(visible.map(i=>({...i,raw:'private'}))),visible)
  for (const invalid of [null,{},[null],result.invalidatedFilters,[{...visible[0],reason:'private file'}],
    [{...visible[1],label:'P001'}],Array(25).fill(visible[0])]) {
    assert.throws(()=>sanitizeInvalidations(invalid),FilterError)
  }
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
