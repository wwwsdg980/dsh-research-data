import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {ensure,hash,nameOf} from './sources.mjs'
import {validImage,validPair,selectedMask,imagingType,seriesName} from '../research-checks.mjs'
import {reconcileFilters} from '../filter-workflow.mjs'

// A broken dependency blocks a saved study. Dropping its condition silently
// would expand that study's inclusion criteria on the next delivery.
export function cohortSelection(b,cohort) {
  const next=reconcileFilters(b,cohort.filters)
  ensure(!next.invalidatedFilters.length,'这组研究条件缺少判断依据，请核对字段或课题要求。')
  return next
}
export function cohortViews(b) {
  return (b.dataset?.cohorts??[]).map(c=>{
    try {
      const result=cohortSelection(b,c)
      return {...c,shown:result.rows.length,blocked:false,steps:result.steps.map(s=>s.label)}
    } catch {
      return {...c,shown:0,blocked:true,steps:[]}
    }
  })
}
export function freeze(b,name,now) {
  const d=b.dataset
  ensure(b.rows.length,'没有可固定的候选，请先检查当前条件。')
  ensure(b.rows.every(c=>c.usableImage && !c.sourceConflict && !c.identityConflict && !c.labelConflicts?.length && !c.clinicalStale),
    '当前清单仍有无可用影像、来源冲突、标签冲突或需重核的病例，请先复核，或筛选可用病例。')
  const files=new Map(), sources=new Map(d.index.sources.map(s=>[s.id,s]))
  const byPath=new Map(d.index.files.filter(f=>['active','result'].includes(f.status)).map(f=>[f.logical,f]))
  const tables=new Map(d.index.files.filter(f=>f.status==='table').map(f=>[f.source+'/'+f.path,f]))
  function ref(f) {
    ensure(f,'缺少文件来源，无法固定快照。')
    const fileId=hash([f.source,f.path])
    if(!files.has(fileId)) {
      const source=sources.get(f.source)
      files.set(fileId,{id:fileId,source:f.source,path:f.path,absolutePath:path.join(source.root,...f.path.split('/')),
        sha256:f.sha256,bytes:Number(f.stamp[0]),format:f.format})
    }
    return fileId
  }
  const cases=b.rows.map(c=>{
    const images=c.images.filter(validImage).map(i=>{
      const layers=c.masks.filter(m=>validPair(c,i,m))
      const primary=selectedMask(layers)
      const masks=layers.map(m=>{
        const result=m.external && d.layers.find(l=>l.id===m.external)
        return {file:ref(byPath.get(m.path)),labels:m.labels,nonzero:m.nonzero,
          ...(m.annotationName?{annotationName:m.annotationName,nameSource:m.nameSource}:{}),
          ...(m.labelNames?.length?{labelNames:m.labelNames,labelSource:'nifti_header'}:{}),
          origin:result?'external':'original',pairing:m.manual?'manual':result?'reviewed':'verified',
          ...(result?{resultId:result.id,method:result.method,modelVersion:result.modelVersion,
            reviewedAt:result.reviewedAt,taskId:result.taskId,taskVersion:result.taskVersion}:{}),selected:m===primary,
          ...(m.confirmedRoleAt?{confirmedRoleAt:m.confirmedRoleAt}:{}),
          ...(m.primary?{primaryBy:'manual',selectedAt:m.primary}:{})}
      })
      // Do not let a consumer mistake directory order for the selected image.
      const peers=c.images.filter(p=>validImage(p) && p.modality===i.modality && p.phase===i.phase)
      const selected=peers.length===1 || (!!(primary?.manual||primary?.external||primary?.primary) &&
        peers.filter(p=>c.masks.some(m=>validPair(c,p,m))).length===1)
      return {modality:i.modality,imagingType:imagingType(i)||null,series:seriesName(i)||null,phase:i.phase||null,format:i.format,shape:i.shape,spacing:i.spacing,
        selected,study:i.studyKey||null,
        files:(i.slices??[i.path]).map(p=>ref(byPath.get(p))),masks}
    })
    const labels=Object.fromEntries(b.data.labelFields.map((field,i)=>[field,c.tableValues?.[i]??null]))
    return {caseId:c.id,center:c.center??null,reviewedAt:c.reviewedAt??null,manualFields:c.manualFields??[],
      labelSources:(c.tableSources??[]).map(({source,path,row,sheet,basis,key})=>({file:ref(tables.get(source+'/'+path)),row,sheet,basis,key})),
      splitOverlap:!!c.splitOverlap,split:c.split??null,directoryLabel:b.byCase.get(c.id)??null,labels,
      tables:(c.tableSources??[]).map(t=>ref(tables.get(t.source+'/'+t.path))),
      images,warnings:c.issues.map(i=>i.code)}
  })
  const cohort=d.cohorts.find(c=>JSON.stringify(c.filters)===JSON.stringify(b.filters))
  const id=randomUUID()
  const snap={schema:'dsh-research-data/experiment-manifest/v1',id,name:nameOf(name,'快照 '+(d.snapshots.length+1)),
    datasetId:d.id,datasetVersion:d.version,createdAt:now,cohort:cohort?.name??null,
    filters:b.filters,requirements:b.rules,layout:d.layout,splitFolders:d.splitFolders,caseCount:cases.length,cases,
    sources:d.index.sources.map(({generation,...s})=>generation?
      {...s,generation:{id:generation.id,sha256:generation.sha256,datasetVersion:generation.datasetVersion,
        adapterSha256:generation.adapterSha256}}:s),files:[...files.values()]}
  return {...snap,sha256:hash(snap)}
}
