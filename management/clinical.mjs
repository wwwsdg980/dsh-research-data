// A doctor's decisions are an overlay on immutable source evidence. This module
// runs on the host only. No cell, note, ID or identifying path is a tool result.
import {ensure,hash} from './sources.mjs'
import {validPair} from '../research-checks.mjs'

const clean=(text,max)=>typeof text==='string' && text.length<=max && !/[\p{C}\u2028\u2029]/u.test(text)
const blank=()=>({labels:{},primary:{},reviews:{}})
const key=(id,item)=>hash([id,item])
const fieldKey=(c,field)=>key(c.id,field.toLowerCase())
const matches=(r,field)=>r.fields.findIndex(name=>name.toLowerCase()===field.toLowerCase())
const received=c=>!c.absent && !c.issues.some(i=>i.code==='unclassified')
const verified=(c,i)=>c.masks.filter(m=>validPair(c,i,m))
const anchors=d=>new Map(d.index.files.filter(f=>f.status==='active'||f.status==='result')
  .map(f=>[f.logical,hash([f.source,f.path,f.sha256])]))
const bytes=(index,i)=>hash((i.slices??[i.path]).map(p=>index.get(p)))
const identity=c=>[c.id,c.center,c.patientKey,c.subjectKey]
const stableCase=c=>received(c) && !c.identityConflict && !c.sourceConflict
const originals=(c,field)=> (c.cellEvidence??[]).flatMap(row=>{
  const i=matches(row,field)
  if(i<0)return []
  const {source,path,sheet,key,row:line}=row
  return [{source,path,sheet,key,row:line,value:row.values[i]??null}]
})
const fieldStamp=(c,field)=>hash([identity(c),field.toLowerCase(),
  // Row numbers belong in the audit, but reordering unchanged rows should
  // not undo an explicit decision.
  originals(c,field).map(({row,...r})=>hash(r)).sort()])
const primaryStamp=(index,c,i,m)=>hash([identity(c),i.path,i.phase,bytes(index,i),m.path,m.labels,bytes(index,m)])
const imageAnchors=(index,c)=>c.images.filter(i=>!i.maskCandidate && !i.roleUnknown).map(i=>bytes(index,i)).sort()
const reviewStamp=(index,c,fields)=>hash([identity(c),fields,c.tableValues,c.labelConflicts,c.manualFields,
  c.images.map(i=>[i.path,i.modality,i.phase,bytes(index,i)]),
  c.masks.map(m=>[m.path,bytes(index,m),m.state,m.image,m.dicomImage,m.primary]),
  c.results?.map(m=>[m.id,m.state,m.reviewedAt]),c.issues.map(i=>i.code),c.clinicalStale])
const editableFields=b=>b.data.labelFields.length?b.data.labelFields:['label']

function localCase(b,id) {
  const row=b.data.cases.find(c=>c.id===id)
  ensure(row && received(row) && (b.rows.includes(row) || b.steps.some(s=>s.removed.some(r=>r.id===id))),
    '请选择当前清单内的一组实收资料。')
  return row
}

export function clinicalDetail(b,p) {
  const c=localCase(b,p.caseId)
  const clinical=b.dataset?.clinical??blank()
  return {caseId:c.id,canEdit:stableCase(c),reviewedAt:c.reviewedAt,
    reviewNote:clinical.reviews[key(c.id,'review')]?.note,
    fields:editableFields(b).map((field,j)=>{
      const edit=clinical.labels[fieldKey(c,field)]
      const evidence=originals(c,field)
      const values=new Set(evidence.map(r=>r.value).filter(v=>v!=null))
      return {field,value:c.tableValues?.[j]??null,conflict:!!c.labelConflicts?.includes(field),evidence,
        original:values.size===1?[...values][0]:null,
        ...(edit?{manual:{value:edit.value,note:edit.note,at:edit.at,stale:!!edit.stale}}:{})}
    }),
    primary:Object.values(clinical.primary).filter(item=>item.id===c.id).map(({image,mask,at,stale})=>({image,mask,at,stale})),
    // Keep retired edits visible even if a replacement table dropped a column.
    retired:Object.values(clinical.labels).filter(e=>e.id===c.id && e.stale &&
      !editableFields(b).some(f=>fieldKey(c,f)===fieldKey(c,e.field)))
      .map(({field,value,note,at})=>({field,value,note,at}))}
}

export function changeClinical(b,p) {
  const c=localCase(b,p.caseId)
  const d=b.dataset, clinical=structuredClone(d.clinical??blank())
  ensure(!b.pending?.next,'正在比较来源，请先应用或取消补交。')
  ensure(stableCase(c) || p.reset===true,'存在病例或来源冲突，请先核对归属。')
  const at=new Date().toISOString(), index=anchors(d)
  const {kind,reset=false,note=''}=p
  ensure(typeof reset==='boolean' && clean(note,240),'请使用不超过 240 个字的单行复核备注。')
  let bucket,slot,entry={id:c.id,note:note.trim(),at}
  if(kind==='label') {
    ensure(clean(p.field,128) && p.field.trim(),'请选择病例标签列。')
    bucket=clinical.labels
    slot=fieldKey(c,p.field)
    if(!reset) {
      ensure(editableFields(b).includes(p.field),'该字段已变化，请核对当前标签列。')
      ensure(p.value===null || clean(p.value,128),'标签应为不超过 128 个字的单行取值。')
      const value=p.value?.trim()||null
      const current=c.tableValues?.[b.data.labelFields.indexOf(p.field)]??null
      ensure(current!==value || bucket[slot]?.stale || c.labelConflicts?.includes(p.field),'标签值没有变化。')
      Object.assign(entry,{field:p.field,value,original:originals(c,p.field),binding:fieldStamp(c,p.field),
        anchors:imageAnchors(index,c)})
    }
  } else if(kind==='primary') {
    bucket=clinical.primary
    ensure(typeof p.image==='string','请选择底图。')
    slot=key(c.id,p.image)
    if(!reset) {
      const i=c.images.find(i=>i.path===p.image)
      const choices=i?verified(c,i):[]
      const m=choices.find(m=>m.path===p.mask)
      ensure(m && choices.length>1,'只能在同一底图的多份非空、空间检查通过的标注中选择。')
      ensure(!m.primary,'该标注已经是主 ROI。')
      Object.assign(entry,{image:i.path,mask:m.path,binding:primaryStamp(index,c,i,m)})
    }
  } else {
    ensure(kind==='review','不支持这项人工处理。')
    bucket=clinical.reviews
    slot=key(c.id,'review')
    if(!reset) {
      ensure(!c.clinicalStale && !c.labelConflicts?.length && !c.needsPrimary,
        '仍有取值冲突、待重核的修改或未选择的主 ROI，请处理后再标记。')
      ensure(!c.reviewedAt,'这组资料已经核阅。')
      entry.binding=reviewStamp(index,c,b.data.labelFields)
    }
  }
  const previous=bucket[slot]
  if(reset) {
    ensure(previous,'这项人工指定已不存在。')
    delete bucket[slot]
  } else bucket[slot]=entry
  // No earlier "reviewed" stamp can automatically reappear on undo.
  if(kind!=='review')delete clinical.reviews[key(c.id,'review')]
  const audit={caseId:c.id,kind,reset,at,field:p.field,image:p.image,mask:p.mask,
    previous:kind==='label'?c.tableValues?.[b.data.labelFields.indexOf(p.field)]??null:previous?.mask,
    value:kind==='label'&&!reset?entry.value:undefined,note:entry.note}
  return {record:{...d,clinical},audit}
}

function applyLabel(c,fields,i,value) {
  if(!c.tableLabels?.length) {
    c.tableLabels=fields.map(()=>false)
    c.tableValues=fields.map(()=>null)
  }
  c.tableLabels[i]=value!==null
  c.tableValues[i]=value
  const field=fields[i]
  ;(c.manualFields??=[]).push(field)
  if(c.labelConflicts)c.labelConflicts=c.labelConflicts.filter(f=>f!==field)
}

function labelIssues(c,fields) {
  c.issues=c.issues.filter(i=>!['missing_label','label_conflict'].includes(i.code))
  if(c.labelConflicts?.length)c.issues.push({code:'label_conflict',message:'多份表格取值冲突，暂不采用：'+c.labelConflicts.join('、')})
  const missing=fields.filter((f,i)=>!c.tableLabels[i] && !c.labelConflicts?.includes(f))
  if(missing.length)c.issues.push({code:'missing_label',message:'病例标签未填写：'+missing.join('、')})
}

// Call once on a fresh scan, after replaying manual image/Mask pairings.
// All binding checks are local, against the newly verified source index.
export function replayClinical(b) {
  const d=b.dataset
  const clinical=structuredClone(d?.clinical??blank())
  const {cases,labelFields:fields}=b.data
  const index=d?.clinical?anchors(d):null
  const rows=new Map(cases.map(c=>[c.id,c]))
  if(d?.clinical)d.clinical=clinical
  if(!fields.length && Object.values(clinical.labels).some(e=>e.field==='label')) {
    fields.push('label')
    b.data.binaryFields=[true]
    for(const c of cases)if(received(c))c.issues.push({code:'unmatched_table',message:'没有原始病例表记录，可在本机填写标签。'})
  }
  const reject=(c,e)=>{
    e.stale=true
    if(c)c.clinicalStale=true
  }
  for(const e of Object.values(clinical.labels)) {
    const c=rows.get(e.id), i=fields.findIndex(f=>f.toLowerCase()===e.field.toLowerCase())
    if(!c || e.stale || i<0 || !stableCase(c) || e.binding!==fieldStamp(c,e.field) ||
       !e.anchors.every(a=>imageAnchors(index,c).includes(a))) {
      reject(c,e)
      continue
    }
    applyLabel(c,fields,i,e.value)
    if(e.value!=null && !['0','1'].includes(e.value))b.data.binaryFields[i]=false
  }
  for(const e of Object.values(clinical.primary)) {
    const c=rows.get(e.id), i=c?.images.find(i=>i.path===e.image)
    const m=i && verified(c,i).find(m=>m.path===e.mask)
    if(!m || e.stale || e.binding!==primaryStamp(index,c,i,m)) {
      reject(c,e)
      continue
    }
    m.primary=e.at
    c.issues=c.issues.filter(issue=>issue.code!=='multiple_masks'||issue.file!==i.path)
  }
  for(const c of cases) {
    if(c.manualFields)labelIssues(c,fields)
    if(c.clinicalStale)c.issues.push({code:'clinical_changed',message:'来源已变化，旧的人工判断已停用。请重新核对或撤销。'})
    updatePrimaryChoices(c)
  }
  for(const [k,e] of Object.entries(clinical.reviews)) {
    const c=rows.get(e.id)
    if(c && stableCase(c) && e.binding===reviewStamp(index,c,fields))c.reviewedAt=e.at
    else delete clinical.reviews[k]
  }
}

export function updatePrimaryChoices(c) {
  let pending=false
  for(const i of c.images) {
    const layers=verified(c,i)
    if(layers.length<2)continue
    for(const m of layers)m.primaryOption=true
    if(!layers.some(m=>m.primary))pending=true
  }
  if(pending)c.needsPrimary=true
  else delete c.needsPrimary
}
