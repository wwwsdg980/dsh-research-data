// Only the host holds absolute paths. The model sees counts, the local pane receives relative paths.
import path from 'node:path'
import {randomUUID} from 'node:crypto'

const missing = new Set(['absent_case','missing_modality','missing_mask','missing_label'])
const known = new Set(['T1','T1C','T1CE','T2','T2F','FLAIR','DWI','ADC','CT','PET','SWI','PD','T2STAR','MRA','DCE','MR','MRI'])
const has = (c, code) => c.issues.some(i => i.code === code)
const status = c => !c.issues.length ? 'pass' : c.issues.some(i => missing.has(i.code)) ? 'miss' : 'review'
const labeled = c => !!c.tableLabels?.length && c.tableLabels.every(Boolean)
const covered = (c,required) => required.length>0 && !c.absent && !has(c,'unclassified') &&
  required.every(m=>c.images.some(i=>i.format==='NIfTI' && i.modality===m))
const check = (ok, message) => { if (!ok) throw new Error(message) }

const inventoryCase = c => !c.absent && !has(c,'unclassified') &&
  (c.images.some(i=>i.format==='NIfTI') || c.masks.length>0)
// Per-sequence candidates, never a final inclusion decision. Ambiguous versions
// and unreadable images don't qualify even when a matching filename exists.
function sequenceChecks(c) {
  const rows = {}
  for (const m of known) {
    const images = c.images.filter(i=>i.format==='NIfTI' && i.modality===m)
    const masks = c.masks.filter(a=>a.modality===m || images.some(i=>i.path===a.image))
    if (!images.length && !masks.length) continue
    rows[m] = {images:images.length, masks:masks.length,
      readable:images.length===1 && !!images[0].shape?.length,
      paired:images.length===1 && !!images[0].shape?.length && masks.length===1 && masks[0].state==='ok' &&
        !!masks[0].labels?.length && masks[0].nonzero!==0 && masks[0].image===images[0].path && !has(c,'unclassified'),
      nonzero:masks.length===1 ? masks[0].nonzero : undefined}
  }
  return rows
}
function matches(c, {status:group, issue, modality, query, folderGroup, paired}, required, observed) {
  if (folderGroup && c.folderGroup!==folderGroup) return false
  if (paired?.length && !paired.every(m=>c.sequences[m]?.paired)) return false
  if (group && group !== 'all' && status(c) !== group) return false
  if (query && !c.id.toLowerCase().includes(query.toLowerCase())) return false
  if (modality) {
    const nifti = c.images.filter(i => i.format === 'NIfTI')
    // Do not count a completely absent visit or a DICOM-only exam as a missing sequence.
    return !c.absent && (nifti.length > 0 || c.masks.length > 0) && !nifti.some(i => i.modality === modality)
  }
  if (issue === 'no_mask') return c.images.some(i => i.format === 'NIfTI') && !c.masks.length
  if (issue === 'has_mask') return c.masks.length > 0
  if (issue === 'has_label') return labeled(c)
  if (issue === 'complete_modalities') return covered(c,required)
  if (issue === 'missing_observed') return inventoryCase(c) && !covered(c,observed)
  if (issue === 'mask_foreground') return c.masks.some(m=>m.labels?.length)
  if (issue === 'usable_mask') return c.masks.some(m=>m.state==='ok')
  if (issue === 'crop_candidate') return c.masks.some(m=>m.cropOffset)
  return !issue || has(c, issue)
}

function count(cases) {
  const r = {pass:0, miss:0, review:0, images:0, masks:0, maskCases:0, usableMaskCases:0,
    labelCases:0, tableLabels:0, unclassified:0, modalityCounts:{}, folderCounts:{}, sequenceByFolder:{},
    inventoryGroups:0, imageErrors:0, maskErrors:0, emptyMasks:0, gridMismatch:0, unmatchedMask:0,
    unknownSeries:0, duplicateGroups:0, usableMasks:0, gridFailures:0, unmatchedFiles:0,
    pairedCounts:{}, shapeFailures:0, coordinateFailures:0, cropCandidates:0, cropGroups:0}
  for (const c of cases) {
    r[status(c)]++
    if (has(c,'unclassified')) r.unclassified++
    r.images += c.images.filter(i=>i.format==='NIfTI').length
    r.masks += c.masks.length
    if (c.masks.length) r.maskCases++
    if (c.masks.some(m=>m.state==='ok')) r.usableMaskCases++
    if (c.masks.some(m=>m.cropOffset)) r.cropGroups++
    if (c.masks.some(m=>m.labels?.length)) r.labelCases++
    if (labeled(c)) r.tableLabels++
    for (const [key,code] of [['imageErrors','invalid_image'],['maskErrors','invalid_mask'],['emptyMasks','empty_mask'],
      ['gridMismatch','grid_mismatch'],['unmatchedMask','unmatched_mask'],['unknownSeries','unknown_modality'],
      ['duplicateGroups','duplicate_source_id']]) if (has(c,code)) r[key]++
    for (const m of c.masks) {
      if (m.state==='ok') r.usableMasks++
      if (m.state==='grid') r.gridFailures++
      if (m.gridReason==='shape') r.shapeFailures++
      if (m.cropOffset) r.cropCandidates++
      if (m.gridReason==='coordinates') r.coordinateFailures++
      if (m.state==='unmatched') r.unmatchedFiles++
    }
    const g = ['HGG','LGG'].includes(c.folderGroup) ? c.folderGroup : null
    if (g) {
      r.inventoryGroups++
      r.folderCounts[g]=(r.folderCounts[g]||0)+1
      r.sequenceByFolder[g]??={}
    }
    for (const m of new Set(c.images.filter(i=>i.format==='NIfTI').map(i=>i.modality))) {
      if (!known.has(m)) continue
      r.modalityCounts[m] = (r.modalityCounts[m] || 0) + 1
      r.pairedCounts[m] = (r.pairedCounts[m]||0) + Number(!!c.sequences[m]?.paired)
      if (g) r.sequenceByFolder[g][m]=(r.sequenceByFolder[g][m]||0)+1
    }
  }
  return r
}

function summarize(b) {
  const r = count(b.rows)
  return {...r, total:b.data.cases.length, shown:b.rows.length, files:b.data.fileCount,
    ...(b.observed.length ? {completeObserved:b.rows.filter(c=>covered(c,b.observed)).length}:{}),
    received:b.rows.filter(c=>!c.absent&&!has(c,'unclassified')).length,
    ...(b.config.required.length ? {completeModalities:b.rows.filter(c=>covered(c,b.config.required)).length}:{}),
    tableLabels:b.data.labelFields.length ? r.tableLabels : null, hasManifest:!!b.data.isRoster,
    hasRequirements:!!(b.config.required.length || b.config.maskFor)}
}

export function createCatalog(engine, safeRoot, demo) {
  const batches = new Map(), busy = new Map()
  const current = id => {
    const b = batches.get(id)
    check(b, '本次会话没有可用清单，请在对话中重新指定目录。')
    return b
  }
  const commit = (sessionId,b) => {
    batches.delete(sessionId)
    if (batches.size >= 8) batches.delete(batches.keys().next().value)
    batches.set(sessionId, b)
  }
  async function scan({sessionId, root, required=[], maskFor='', manifest='', labelColumn='', signal}) {
    check(sessionId && !busy.has(sessionId), '本会话已有检查在进行。')
    busy.set(sessionId,{revision:randomUUID(),loading:true})
    try {
      signal?.throwIfAborted()
      check(await safeRoot(root) === root, '目录已改变，请重新选择。')
      const data = await engine.run({op:'scan',root,required,maskFor,manifest,labelColumn,discover:!manifest},signal)
      const isDemo = root === await safeRoot(demo)
      signal?.throwIfAborted()
      const config = {source:isDemo?'demo':'local', title:isDemo?'内置合成示例':path.basename(root), required, maskFor, manifest:data.manifestName||manifest, labelColumn}
      for (const c of data.cases) c.sequences=sequenceChecks(c)
      const totals = count(data.cases), inventory = data.cases.filter(inventoryCase)
      const coverage = count(inventory).modalityCounts
      const observed = inventory.length<5 ? [] : Object.keys(coverage).filter(m=>coverage[m]>=inventory.length*.8).sort()
      const b = {root, config, data, rows:data.cases, filters:[], revision:randomUUID(), token:randomUUID(), totals, observed,
        missingObserved:observed.length ? inventory.filter(c=>!covered(c,observed)).length : 0}
      commit(sessionId,b)
      return summarize(b)
    } finally { busy.delete(sessionId) }
  }
  function filter({sessionId, filter={}, refine=false, signal}) {
    signal?.throwIfAborted()
    check(!busy.has(sessionId), '正在更新清单，请稍后筛选。')
    const b = current(sessionId)
    if (['missing_label','has_label'].includes(filter.issue)) check(b.data.labelFields.length, '未核对病例表标签，请指定名单及标签列后重新检查。')
    if (filter.issue==='absent_case') check(b.data.isRoster,'未提供应收名单，无法判断整例未收。')
    if (filter.issue==='complete_modalities') check(b.config.required.length,'请先指定必需序列。')
    if (filter.issue==='missing_observed') check(b.observed.length,'本批未识别出常见序列，请明确指定需要检查的序列。')
    if (filter.folderGroup) check(b.totals.folderCounts[filter.folderGroup]>0,'本批没有该目录分组。')
    if (filter.paired) check(Array.isArray(filter.paired) && filter.paired.length>0 && filter.paired.every(m=>known.has(m)), '请选择已识别序列。')
    const clear = !filter.paired && !filter.folderGroup && !filter.issue && !filter.modality && !filter.query && (!filter.status || filter.status==='all')
    const rows = clear ? b.data.cases : (refine ? b.rows : b.data.cases).filter(c => matches(c,filter,b.config.required,b.observed))
    const filters = clear ? [] : [...(refine ? b.filters : []),filter]
    check(filters.length <= 24, '筛选条件过多，请先显示全部。')
    const updated = {...b,rows,filters,revision:randomUUID()}
    commit(sessionId,updated)
    return summarize(updated)
  }
  function describe({sessionId,signal}) {
    signal?.throwIfAborted()
    check(!busy.has(sessionId),'正在更新清单，请稍后查询。')
    return summarize(current(sessionId))
  }
  async function rpc(method, p, signal) {
    const {sessionId} = p
    check(typeof sessionId === 'string' && sessionId, '无效会话。')
    if (busy.has(sessionId) && ['sessionStatus','sessionReport'].includes(method)) return busy.get(sessionId)
    if (method==='sessionStatus') {
      const b = batches.get(sessionId)
      return b ? {revision:b.revision, total:b.data.cases.length, shown:b.rows.length} : null
    }
    const b = current(sessionId)
    if (method==='sessionReport') {
      return {revision:b.revision, config:b.config, filters:b.filters, token:b.token,
        totals:b.totals, total:b.data.cases.length, cases:b.rows, fileCount:b.data.fileCount,
        observed:b.observed, missingObserved:b.missingObserved,
        dicomSeries:b.data.cases.reduce((n,c)=>n+c.images.filter(i=>i.format==='DICOM').length,0),
        dicomTypes:[...new Set(b.data.cases.flatMap(c=>c.images.filter(i=>i.format==='DICOM'&&i.modality).map(i=>i.modality)))],
        completeModalities:b.data.cases.filter(c=>covered(c,b.config.required)).length,
        labelCount:b.data.labelCount,
        maskValues:[...new Set(b.data.cases.flatMap(c=>c.masks.flatMap(m=>m.labels||[])))].sort((a,b)=>a-b),
        emptyMasks:b.data.cases.filter(c=>has(c,'empty_mask')).length,
        missingLabels:b.data.cases.filter(c=>has(c,'missing_label')).length,
        labelFields:b.data.labelFields, warnings:b.data.warnings, expectedCount:b.data.expectedCount,
        received:b.data.cases.filter(c=>!c.absent && !has(c,'unclassified')).length,
        coverage:b.data.labelFields.map((_,j)=>b.data.cases.filter(c=>c.tableLabels?.[j]).length)}
    }
    if (method==='sessionFilter') {
      check(p.revision===b.revision,'清单已更新，请重试。')
      if (p.paired) return filter({sessionId,filter:{paired:p.paired},signal})
      if (['HGG','LGG'].includes(p.status)) return filter({sessionId,filter:{folderGroup:p.status},signal})
      if (['missing_observed','duplicate_source_id','grid_mismatch','crop_candidate','usable_mask','invalid_image','unmatched_mask'].includes(p.status))
        return filter({sessionId,filter:{issue:p.status},signal})
      check(['pass','miss','review','all'].includes(p.status),'清单已更新，请重试。')
      return filter({sessionId,filter:{status:p.status},signal})
    }
    if (method==='sessionPreview') {
      const {token,image,mask='',index=null}=p
      const c = b.rows.find(c=>c.images.some(i=>i.format==='NIfTI' && i.path===image))
      const paired = c?.masks.find(m=>m.path===mask && m.image===image)
      const reviewOffset = p.reviewCrop===true && paired?.state==='grid' ? paired.cropOffset : undefined
      check(b.token===token && c && (p.reviewCrop===true ? !!reviewOffset : !mask || paired?.state==='ok'),
        '影像不在当前清单，请重新选择。')
      check(index===null || (Number.isSafeInteger(index)&&index>=0&&index<100000),'切片位置无效。')
      check(await safeRoot(b.root)===b.root,'目录已改变，请重新检查。')
      return engine.run({op:'preview',root:b.root,image,mask,index,reviewOffset},signal)
    }
    throw new Error('请求不受支持。')
  }
  return {scan,filter,describe,rpc,close:()=>batches.clear()}
}
