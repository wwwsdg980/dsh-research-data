import {randomUUID} from 'node:crypto'
import path from 'node:path'
import {homedir} from 'node:os'
import {buildLayoutProfile} from '../layout-profile.mjs'
import {engineLayout,validPair,selectedMask} from '../research-checks.mjs'
import {reconcileFilters} from '../filter-workflow.mjs'
import {ensure,hash,DatasetError,source,baseFiles,changes,resolveIndex,engineIndex,annotateSources,
  sameRoot,nameOf,normalized} from './sources.mjs'
import {inspectResults,setDecision,publicLayer} from './results.mjs'
import {changeClinical,restoreMaskRoles} from './clinical.mjs'
import {prepareSegmentation,publicPlan,planCounts,segmentationManifest,runSegmentation} from './segmentation.mjs'
import {cohortSelection,cohortViews,freeze} from './manifest.mjs'

const now=()=>new Date().toISOString()
const revision=()=>({revision:randomUUID(),token:randomUUID(),exportRequest:undefined,pending:undefined,segmentation:undefined})
const serialPreviews=previews=>[...previews].map(([k,v])=>[k,{...v,masks:[...v.masks]}])
const savedView=b=>({data:b.data,reviews:[...b.reviews],previews:serialPreviews(b.previews),filters:b.filters,
  manual:b.manual,lastReview:b.lastReview,config:b.config,history:b.history,groups:b.groups})
const counts=b=>({total:b.data.cases.length,shown:b.rows.length,received:b.data.cases.filter(c=>!c.absent).length,
  files:b.data.fileCount,usable:b.totals.usableImageGroups,paired:b.totals.confirmedPairGroups})
const managedSources=d=>d.index.sources
// Mirror the worker's compact probe when a saved dataset is reopened or
// reinterpreted. Only discovery is weighted; the index retains every file.
function profileFiles(index) {
  const files=baseFiles(index), rows=[], bins=new Map()
  const compact=files.reduce((n,f)=>n+(f.format==='DICOM'&&!f.sidecar?1:0),0)>=4096
  for(const f of files) {
    const row={path:f.logical,format:f.format,zeroByte:f.stamp[0]==='0',sidecar:f.sidecar}
    if(compact && row.format==='DICOM' && !f.sidecar) {
      const slot=Number(row.zeroByte)+'/'+row.path.slice(0,row.path.lastIndexOf('/')+1)
      const prior=bins.get(slot)
      if(prior){prior.instances++;continue}
      row.instances=1
      bins.set(slot,row)
    }
    rows.push(row)
  }
  return rows
}
const scope=d=>({root:managedSources(d)[0].root,layoutHash:d.index.treeHash,rules:d.rules,dataset:d})
const findNamed=(items,p)=>items.find(v=>p.id?v.id===p.id:normalized(v.name)===normalized(nameOf(p.name)))
const ready=b=>ensure(!b?.outdated,'数据集已由其他会话更新，请重新打开。')
const available=b=>{
  ready(b)
  ensure(!b.stale,'来源文件已变化，请先比较更新。')
}

export function datasetCounts(b) {
  const d=b.dataset
  if(!d)return {}
  const layers=d.layers
  const includedExternalGroups=b.rows.filter(c=>c.masks.some(m=>{
    if(!m.external)return false
    const image=c.images.find(i=>i.path===(m.image||m.dicomImage))
    return validPair(c,image,m) && selectedMask(c.masks.filter(a=>validPair(c,image,a)))===m
  })).length
  const views=cohortViews(b)
  const changes=b.pending?.description
  return {...planCounts(b.segmentation),...(changes?{addedFiles:changes.added,modifiedFiles:changes.modified,removedFiles:changes.removed,
      incomingDuplicates:changes.duplicates,incomingConflicts:changes.conflicts,incomingResults:changes.results,
      newGroups:changes.newCases.length,lostGroups:changes.lostCases.length,projectedShown:changes.after.shown,
      labelChanges:changes.labelChanges.length,newlyUsable:changes.completed.length,joinedGroups:changes.joined.length,leftGroups:changes.left.length,
      resetPairings:changes.resetDecisions,resetResults:changes.resetResults}:{}),
    changeState:!changes?'none':!changes.entries.length?'unchanged':changes.kind==='result'?'resultsPreview':'filesPreview',
    includedExternalGroups,secondaryResults:layers.filter(l=>l.secondary).length,
    pendingChange:Number(!!changes?.entries.length),changedCohorts:changes?.cohorts.filter(c=>c.after!==c.before).length??0,
    cohortCounts:views.slice(0,50).map((v,i)=>({position:i+1,shown:v.shown,blocked:v.blocked,
      projected:changes?.cohorts[i]?.after??v.shown,projectedBlocked:changes?.cohorts[i]?.blocked??v.blocked})),
    blockedCohorts:views.filter(c=>c.blocked).length,datasetVersion:d.version,sourceCount:d.index.sources.length,
    savedCohorts:d.cohorts.length,savedSnapshots:d.snapshots.length,
    externalResults:layers.length,approvedResults:layers.filter(x=>x.state==='approved').length,
    pendingResults:layers.filter(x=>!['approved','rejected'].includes(x.state)).length,
    duplicateFiles:d.index.files.filter(f=>f.status==='duplicate').length,
    conflictFiles:d.index.files.filter(f=>f.status==='conflict').length,
    reusedGroups:d.reused??0,changedSources:Number(!!b.stale),outdatedDataset:Number(!!b.outdated)}
}

export function datasetPanel(b) {
  const d=b.dataset
  if(!d)return {}
  const images=new Map(b.data.cases.flatMap(c=>c.images.map(i=>[i.path,i])))
  const layers=d.layers.map(l=>({...publicLayer(l),candidates:l.candidates.map(({image})=>{
    const {format,modality,shape,spacing}=images.get(image)
    return {image,base:{path:image,format,modality,shape,spacing}}
  })}))
  const data={id:d.id,name:d.name,version:d.version,updatedAt:d.updatedAt,stale:!!b.stale,outdated:!!b.outdated,
    sources:managedSources(d).map(({root,generation,...s})=>({...s,title:path.basename(root),
      ...(generation?{taskId:generation.id,taskVersion:generation.datasetVersion}:{})})),
    segmentation:publicPlan(b.segmentation),
    layers,cohorts:cohortViews(b),snapshots:d.snapshots,
    pending:b.pending?.description,lastChange:d.lastChange,
    conflicts:d.index.files.filter(f=>f.status==='conflict').map(({path,source,caseId,conflictId})=>({path,source,caseId,conflictId})),
    ...datasetCounts(b)}
  return {dataset:data}
}

function compare(before,after,delta) {
  const ids=b=>new Set(b.data.cases.filter(c=>!c.absent).map(c=>c.id))
  const old=ids(before), next=ids(after)
  const oldRows=new Map(before.data.cases.map(c=>[c.id,c]))
  const selected=new Set(before.rows.map(c=>c.id)), projected=new Set(after.rows.map(c=>c.id))
  const compareLabels=(c,fields)=>Object.fromEntries(fields.map((key,i)=>[key.toLowerCase(),
    c.labelConflicts?.includes(key)?{conflict:true}:c.tableValues?.[i]??null]))
  const labelChanges=[], completed=[]
  for(const c of after.data.cases)if(old.has(c.id)&&next.has(c.id)){
    const earlier=oldRows.get(c.id)
    const prev=compareLabels(earlier,before.data.labelFields), current=compareLabels(c,after.data.labelFields)
    if([...new Set([...Object.keys(prev),...Object.keys(current)])].some(k=>JSON.stringify(prev[k])!==JSON.stringify(current[k])))
      labelChanges.push(c.id)
    if((!earlier.verifiedPair&&c.verifiedPair)||(!earlier.usableImage&&c.usableImage))completed.push(c.id)
  }
  const prior=cohortViews(before)
  const cohorts=cohortViews(after).map(c=>({name:c.name,before:prior.find(r=>r.id===c.id)?.shown??0,
    after:c.shown,blocked:c.blocked}))
  return {...delta,before:counts(before),after:counts(after),
    newCases:[...next].filter(id=>!old.has(id)),lostCases:[...old].filter(id=>!next.has(id)),cohorts,
    labelChanges,completed,joined:[...projected].filter(id=>!selected.has(id)),left:[...selected].filter(id=>!projected.has(id)),
    needsReview:after.dataset.layers.filter(l=>l.state==='pending').length,
    resetClinical:after.data.cases.filter(c=>c.clinicalStale&&!oldRows.get(c.id)?.clinicalStale).length,
    resetReviews:before.data.cases.filter(c=>c.reviewedAt && !after.data.cases.some(n=>n.id===c.id && n.reviewedAt)).length,
    resetResults:before.dataset.layers.filter(l=>l.reviewedAt && !after.dataset.layers.some(n=>n.id===l.id&&n.reviewedAt)).length,
    resetDecisions:Math.max(0,Object.keys(before.manual).length-Object.keys(after.manual).length),
    reused:after.dataset.reused}
}

export function createDatasets({engine,safeRoot,assemble,restore,folder,adapter,python}) {
  const directory=folder??path.join(process.env.DSH_HOME||path.join(homedir(),'.dsh'),'research-data')
  const db=(action,args={},signal)=>engine.run({op:'library',folder:directory,action,...args},signal)
  async function authorize(sources,permission) {
    for(const s of sources) {
      if(permission)await permission(s.root)
      ensure(sameRoot(await safeRoot(s.root),s.root),'来源目录已变化，请核对后重新打开。')
      const rel=path.relative(s.root,directory)
      ensure(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel),'本地索引不能放在原始数据目录内。请改选具体数据子目录。')
    }
  }
  const inventory=(sources,prior,signal,progress,strong=false)=>
    engine.run({op:'sourceIndex',sources,prior:strong?[]:prior?.files,strong},signal,progress)
  async function currentVersion(d,signal){
    const version=await db('version',{datasetId:d.id},signal)
    ensure(version===d.version,'数据集已由其他会话更新，请重新打开。')
  }
  async function unchanged(d,signal,strong=false) {
    const current=await inventory(managedSources(d),d.index,signal,null,strong)
    ensure(current.treeHash===d.index.treeHash,'来源文件已变化，请重新比较更新。')
  }
  async function checkCase(d,caseId,signal,progress) {
    // Rehash every file relevant to this clinical decision, including every
    // table and derivative. Inspect the entire tree for other additions,
    // removals and metadata changes, just as on opening the dataset. Snapshots,
    // segmentation and delivery comparisons still rehash all input bytes.
    const affected=new Set(d.layers.filter(l=>l.caseId===caseId).map(l=>l.path))
    const canScope=d.index.files.some(f=>f.caseId===caseId && f.status==='active')
    const prior=canScope?{files:d.index.files.filter(f=>f.caseId!==caseId && f.format!=='table' &&
      !affected.has(f.logical)).map(({source,path,stamp,sha256,sidecar})=>({source,path,stamp,sha256,sidecar}))}:undefined
    const current=await inventory(managedSources(d),prior,signal,progress,!canScope)
    ensure(current.treeHash===d.index.treeHash,'来源文件已变化，请重新比较更新。')
  }
  function hydrate(record) {
    const {view,...d}=record
    const previews=new Map(view.previews.map(([k,v])=>[k,{...v,masks:new Map(v.masks)}]))
    const b=assemble({...scope(d),...view,reviews:new Map(view.reviews),previews},true)
    Object.assign(b,reconcileFilters(b,view.filters))
    return b
  }
  async function open(p,signal) {
    const d=await db('load',p.id?{datasetId:p.id}:{name:nameOf(p.name)},signal)
    if(p.permission)for(const s of managedSources(d))await p.permission(s.root)
    const b=hydrate(d)
    try {
      await authorize(managedSources(d))
      await unchanged(d,signal)
    } catch {
      signal?.throwIfAborted()
      b.stale=true
    }
    return b
  }
  async function materialize(record,previous,signal,progress,history) {
    // Reclassification must not edit file bindings of the committed revision.
    const d={...record,index:{...record.index,files:record.index.files.map(({caseId,...file})=>file)}}
    // An explicit order identifies the folders present when it was confirmed.
    // Supplementary sources must never shift an existing cohort by sort order.
    if(d.layout?.splitOrder && (!d.splitFolders || history!==undefined)){
      d.splitFolders=previous.groups?.find(g=>g.level===d.layout.splitLevel)?.names
      ensure(d.splitFolders?.length===d.layout.splitOrder.length,'请核对当前数据划分后再保存。')
    }
    if(!d.layout?.splitOrder)delete d.splitFolders
    const {required,maskFor,manifest,labelColumn}=d.rules
    const {cache,reused,caseByFile,...raw}=await engine.run({op:'scan',sourceIndex:engineIndex(d.index),reuse:d.cache,
      required,maskFor,manifest,labelColumn,layout:engineLayout(d.layout),
      replayLayout:!!previous.dataset && history===undefined},signal,progress)
    d.cache=cache
    d.reused=reused
    annotateSources(raw,d.index,caseByFile)
    restoreMaskRoles(d,raw.cases)
    d.layers=await inspectResults(engine,d,raw,signal)
    // An approval invalidated by a changed/removed target must not come back
    // silently when a later delivery happens to restore the same bytes.
    d.decisions=Object.fromEntries(d.layers.filter(l=>l.reviewedAt).map(l=>[l.id,d.decisions[l.id]]))
    const {groups}=buildLayoutProfile(profileFiles(d.index))
    const b=assemble({...scope(d),raw,groups,history:history??previous.history,
      config:{...previous.config,layout:d.layout,splitFolders:d.splitFolders,title:d.name,required,maskFor,manifest:raw.manifestName||manifest,labelColumn}})
    await restore(b,previous,signal)
    return b
  }
  async function persist(b,event,detail={},signal,snapshot) {
    const expected=b.dataset.version
    const {index}=b.dataset
    const overview=counts(b)
    const record={...b.dataset,version:expected+1,updatedAt:now(),overview}
    if(['update','register','resolve'].includes(event)) {
      const {entries,newCases,lostCases,labelChanges,completed,joined,left,...summary}=detail
      record.lastChange={...summary,newCases:newCases?.length??0,lostCases:lostCases?.length??0}
    }
    const next={...b,...revision(),dataset:record,stale:false}
    // Once SQLite begins a transaction, wait for its outcome even if the
    // browser disconnects. A late cancellation must not hide a committed edit.
    signal?.throwIfAborted()
    await db('commit',{expected,record:{...record,view:savedView(next)},event,detail,snapshot})
    return next
  }
  async function save(b,p,signal,progress) {
    ensure(!b.dataset,'此清单已保存，后续修改会写入同一数据集。')
    const first=source(b.root,'base')
    await authorize([first])
    const inventory0=await inventory([first],null,signal,progress)
    ensure(!b.layoutHash || b.layoutHash===inventory0.evidence[0].layoutHash,'盘点后目录已变化，请重新盘点后保存。')
    const table=inventory0.files.find(f=>f.format==='table'&&normalized(f.path)===normalized(b.config.manifest))
    ensure(!b.tableStamp || JSON.stringify(b.tableStamp)===JSON.stringify(table?.stamp),'盘点后病例表已变化，请重新盘点后保存。')
    if(b.tableStamps) {
      const tables=new Map(inventory0.files.filter(f=>f.format==='table').map(f=>[normalized(f.path),f.stamp]))
      ensure(tables.size===b.tableStamps.length && b.tableStamps.every(([f,stamp])=>
        JSON.stringify(tables.get(normalized(f)))===JSON.stringify(stamp)),'盘点后病例表已变化，请重新盘点后保存。')
    }
    const d={id:randomUUID(),name:nameOf(p.name,b.config.title),version:0,createdAt:now(),
      index:resolveIndex([first],inventory0),rules:b.rules,layout:b.config.layout,
      cohorts:[],snapshots:[],decisions:{},resolutions:{},layers:[]}
    const next=await materialize(d,b,signal,progress)
    ensure((b.data.manifestName||'')===(next.data.manifestName||''),'病例表已变化，请重新盘点后保存。')
    await unchanged(d,signal)
    return persist(next,'create',{counts:counts(next)},signal)
  }
  async function stage(b,p,signal,progress,generation) {
    ready(b)
    const d=b.dataset
    const sources=[...managedSources(d)]
    if(p.root && !sources.some(s=>sameRoot(s.root,p.root))) {
      sources.push(source(p.root,p.kind==='result'?'result':'delivery',p))
    } else if(p.kind==='result')throw new DatasetError('请指定独立的处理结果目录，不能覆盖原始资料。')
    await authorize(sources)
    const index=resolveIndex(sources,await inventory(sources,d.index,signal,progress,true),
      b.data.cases.map(c=>c.id),d.resolutions)
    if(sources.length>d.index.sources.length)ensure(index.files.some(f=>f.source===sources.at(-1).id),
      '指定目录内没有可登记的影像、标注或病例表。')
    if(generation) {
      const output=sources.at(-1)
      const byPath=new Map(index.files.filter(f=>f.source===output.id && f.status==='result').map(f=>[f.path,f]))
      ensure(byPath.size===generation.tasks.length && generation.tasks.every(t=>byPath.has(t.output)),
        '分割结果与输入任务不一致，未登记。')
      output.generation={...generation,tasks:generation.tasks.map(t=>({...t,sha256:byPath.get(t.output).sha256}))}
    }
    const delta=changes(d.index,index)
    const next=delta.entries.length ? await materialize({...d,index},b,signal,progress) : b
    const description={...compare(b,next,delta),id:randomUUID(),kind:p.kind==='result'?'result':'delivery'}
    return {...b,...revision(),stale:!!b.stale && !!delta.entries.length,pending:{next:delta.entries.length?next:null,description}}
  }
  async function apply(b,p,signal) {
    ready(b)
    const plan=b.pending
    ensure(plan && plan.description.id===p.changeId,'没有对应的待应用变化，或清单已更新，请重新比较。')
    ensure(plan.next,'已登记文件没有变化，无需更新。')
    await unchanged(plan.next.dataset,signal,true)
    return persist(plan.next,plan.description.kind==='result'?'register':'update',plan.description,signal)
  }
  async function adjust(b,p,signal,progress) {
    available(b)
    const d=b.dataset
    const choice=p.action==='reviewResult'
    let record
    if(choice)record=setDecision(d,p)
    else {
      ensure(d.index.files.some(f=>f.status==='conflict' && f.conflictId===p.conflictId),'请核对补交冲突项。')
      record=structuredClone(d)
      record.resolutions[p.conflictId]='keep'
      record.index.files.find(f=>f.conflictId===p.conflictId).status='retained'
    }
    await unchanged(d,signal,true)
    const next=await materialize(record,b,signal,progress)
    const detail=choice?{resultId:p.resultId,decision:p.decision,image:p.image}:
      {...compare(b,next,changes(d.index,record.index)),resolution:'keep',conflictId:p.conflictId}
    if(choice && p.decision==='approve')ensure(next.dataset.layers.some(l=>l.id===p.resultId&&l.state==='approved'),
      '对应影像或结果已变化，不能沿用这项确认。')
    return persist(next,choice?'resultDecision':'resolve',detail,signal)
  }
  async function edit(b,p,signal,progress) {
    if(p.action==='open')return open(p,signal)
    if(p.action==='save')return save(b,p,signal,progress)
    ensure(b.dataset,'请先将这批资料保存为数据集。')
    const d=b.dataset
    if(p.action==='stage')return stage(b,p,signal,progress)
    if(p.action==='apply')return apply(b,p,signal)
    if(p.action==='discard')return {...b,...revision()}
    available(b)
    if(['reviewResult','keepOriginal'].includes(p.action))return adjust(b,p,signal,progress)
    if(p.action==='prepareSegmentation') {
      await unchanged(d,signal)
      await currentVersion(d,signal)
      const plan=await prepareSegmentation(b,p,adapter)
      return {...b,...revision(),segmentation:plan}
    }
    if(p.action==='runSegmentation') {
      const manifest=await read(b,{action:'segmentationInput',planId:p.planId},signal)
      const result=await runSegmentation(b,manifest,{directory,python,adapter},signal)
      await currentVersion(d,signal)
      await unchanged(d,signal,true)
      return stage(b,result,signal,progress,result.generation)
    }
    if(p.action==='clinical') {
      const {record,audit}=changeClinical(b,p)
      await currentVersion(d,signal)
      await checkCase(d,p.caseId,signal,progress)
      const next=await materialize(record,b,signal,progress)
      const row=next.data.cases.find(c=>c.id===p.caseId)
      if(!p.reset)ensure(row && (p.kind==='review'?row.reviewedAt:p.kind==='role'?
        row.masks.some(m=>m.path===p.mask && m.confirmedRoleAt):p.kind==='primary'?
        row.masks.some(m=>m.path===p.mask && m.primary):row.manualFields?.includes(p.field)),
        '资料或关联依据发生了变化，请重新核对。')
      await checkCase(d,p.caseId,signal)
      if(p.kind==='label')audit.value=row?.tableValues?.[next.data.labelFields.indexOf(p.field)]??null
      return persist(next,'clinical',audit,signal)
    }
    if(p.action==='saveCohort') {
      ensure(b.filters.length,'请先设置要保存的研究条件。')
      const name=nameOf(p.name)
      ensure(!d.cohorts.some(c=>normalized(c.name)===normalized(name)),'已有同名队列，请使用其他名称。')
      const cohort={name,id:randomUUID(),filters:structuredClone(b.filters),createdAt:now()}
      return persist({...b,dataset:{...d,cohorts:[...d.cohorts,cohort]}},'cohort',cohort,signal)
    }
    if(p.action==='useCohort') {
      const cohort=findNamed(d.cohorts,p)
      ensure(cohort,'未找到该研究队列。')
      return {...b,...cohortSelection(b,cohort),...revision()}
    }
    if(p.action==='freeze') {
      ensure(!b.pending?.next,'请先应用或取消正在比较的补交。')
      await unchanged(d,signal,true)
      const snapshot=freeze(b,p.name,now())
      ensure(!d.snapshots.some(x=>normalized(x.name)===normalized(snapshot.name)),'已有同名快照，请另取名称。')
      const {name,id,caseCount,datasetVersion,createdAt,sha256}=snapshot
      const summary={name,id,caseCount,datasetVersion,createdAt,sha256}
      return persist({...b,dataset:{...d,snapshots:[...d.snapshots,summary]}},'snapshot',summary,signal,snapshot)
    }
    throw new DatasetError('不支持的数据集操作。')
  }
  async function read(b,p,signal) {
    if(p.action==='list')return db('list',{},signal)
    const d=b?.dataset
    ensure(d,'请先打开已保存的数据集。')
    if(p.action==='history')return db('changes',{datasetId:d.id},signal)
    if(p.action==='segmentationInput') {
      available(b)
      const manifest=segmentationManifest(b,p.planId)
      await unchanged(d,signal,true)
      await currentVersion(d,signal)
      return manifest
    }
    const s=findNamed(d.snapshots,p)
    ensure(s,'请选择当前数据集中的快照。')
    const manifest=await db('snapshot',{datasetId:d.id,snapshotId:s.id},signal)
    const {sha256,...content}=manifest
    ensure(sha256===s.sha256 && hash(content)===sha256,'快照校验失败，不能导出。')
    if(p.action==='verify')return engine.run({op:'verifyMembers',sources:manifest.sources,files:manifest.files},signal)
    return manifest
  }
  async function reorganize(b,layout,rules,history,signal,progress) {
    available(b)
    await unchanged(b.dataset,signal)
    const next=await materialize({...b.dataset,layout,rules},b,signal,progress,history)
    return persist(next,'correction',{layout,rules},signal)
  }
  return {edit,read,available,unchanged,reorganize,currentVersion,
    probe:async(b,signal)=>{
      available(b)
      await unchanged(b.dataset,signal)
      const tables=b.dataset.index.files.filter(f=>f.format==='table')
      const csv=tables.filter(f=>f.path.toLowerCase().endsWith('.csv')).length
      return {layoutHash:b.layoutHash,files:profileFiles(b.dataset.index),
        tables:{csv,xlsx:tables.length-csv,nested:tables.filter(f=>f.path.includes('/')).length}}
    },
    review:async(b,signal)=>{
      await unchanged(b.dataset,signal)
      if(!b.dataset.clinical)return persist(b,'pair',b.lastReview,signal)
      const next=await materialize(b.dataset,b,signal)
      ensure(JSON.stringify(next.manual)===JSON.stringify(b.manual) ||
        (Object.keys(next.manual).length===Object.keys(b.manual).length &&
          Object.keys(next.manual).every(k=>next.manual[k]===b.manual[k])),'人工对应已经变化，请重新核对。')
      return persist({...next,lastReview:b.lastReview},'pair',b.lastReview,signal)
    }}
}
