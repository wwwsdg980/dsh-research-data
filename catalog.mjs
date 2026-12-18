// Only the host holds absolute paths. The model sees counts, the local pane receives relative paths.
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {createDraft,compileLayout,LayoutError,sequences} from './layout-plan.mjs'

const missing = new Set(['absent_case','missing_modality','missing_mask','missing_label'])
const known = new Set(sequences)
// Mirror the engine's DICOM Modality allowlist. Never use a free-text
// series description, UID, or folder name as a summary key.
export const dicomModalities = Object.freeze(['CT','MR','PT','US','CR','DX','MG','NM','RTSTRUCT','SEG'])
const has = (c, code) => c.issues.some(i => i.code === code)
const onlyZero = c => has(c,'zero_byte') && !c.images.length && !c.masks.length && !c.fileProblems?.invalidDicom
const status = c => !c.issues.length ? 'pass' : c.issues.some(i => missing.has(i.code)) ? 'miss' : 'review'
const labeled = c => !!c.tableLabels?.length && c.tableLabels.every(Boolean)
const covered = (c,required) => required.length>0 && !c.absent && !has(c,'unclassified') &&
  required.every(m=>c.images.some(i=>i.format==='NIfTI' && i.modality===m))
const check = (ok, message) => { if (!ok) throw new Error(message) }

const digest = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value)

// Snapshot authorization from the worker, not from a later UI request. Keep
// the digests off the wire, including in legacy scan responses.
export function preparePreviews(scan) {
  const previews=new Map()
  const cases=scan.cases.map(c=>{
    const local=new Map()
    const images=c.images.map(({stackKey,...image})=>{
      if (image.format==='DICOM') {
        image.previewable=image.previewable===true && digest(stackKey)
        if (!image.previewable) return image
      } else if (image.format!=='NIfTI') return image
      local.set(image.path,{id:c.id,stackKey:image.format==='DICOM'?stackKey:'',masks:new Map()})
      return image
    })
    const masks=c.masks.map(({dicomKey,...mask})=>{
      const nifti=local.get(mask.image)
      if (nifti && !nifti.stackKey) {
        if (mask.state==='ok') nifti.masks.set(mask.path,{})
        if (mask.state==='grid' && Array.isArray(mask.cropOffset))
          nifti.masks.set(mask.path,{reviewOffset:[...mask.cropOffset]})
      }
      // A folder hint alone never authorizes an overlay. A valid DICOM
      // pairing is independent of the mask's NIfTI status (including limit).
      const dicom=local.get(mask.dicomImage)
      if (dicom?.stackKey && digest(dicomKey)) dicom.masks.set(mask.path,{dicomKey})
      else delete mask.dicomImage
      return mask
    })
    for (const [image,grant] of local) previews.set(image,grant)
    return {...c,images,masks}
  })
  return {data:{...scan,cases},previews}
}

export function previewRequest(batch,{image,mask='',index=null,reviewCrop=false}) {
  const grant=batch?.previews.get(image)
  const denied='影像或配对不在当前清单，请重新选择。'
  check(grant && typeof image==='string' && image && typeof mask==='string' &&
    (!batch.rows || batch.rows.some(c=>c.id===grant.id)),denied)
  const pair=mask ? grant.masks.get(mask) : undefined
  check((!mask || pair) && typeof reviewCrop==='boolean',denied)
  check(index===null || (Number.isSafeInteger(index)&&index>=0&&index<100000),'切片位置无效。')
  const request={op:'preview',root:batch.root,image,mask,index}
  if (batch.config?.layout) request.layout=batch.config.layout
  if (grant.stackKey) {
    check(!reviewCrop,denied)
    return {...request,stackKey:grant.stackKey,dicomKey:pair?.dicomKey||''}
  }
  if (reviewCrop) {
    check(batch.rows && pair?.reviewOffset,denied)
    request.reviewOffset=pair.reviewOffset
  } else check(!pair?.reviewOffset,denied)
  return request
}

const inventoryCase = c => !c.absent && !has(c,'unclassified') &&
  (c.images.some(i=>i.format==='NIfTI') || c.masks.length>0)

// Derive a candidate only from corroborating paths. A flat collection of
// patient folders (P001/T2.nii) has no separate class level.
function directoryForCase(c,layout) {
  if (c.absent || has(c,'unclassified')) return ''
  const sources = [...c.images,...c.masks].map(file=>file.path?.replaceAll('\\','/').split('/') || [])
  if (layout) {
    const n=layout.labelLevel, value=sources[0]?.[n-1]
    if (!n || !value || sources.some(parts=>parts.length<=n || parts[n-1]!==value)) return ''
    // Never adopt a patient key as a class when using automatic grouping.
    if (c.id.split('/').length<=n || c.id.split('/')[n-1]!==value) return ''
    return value
  }
  const name = sources[0]?.[0]
  if (!name || !c.id.startsWith(name+'/') || !c.id.slice(name.length+1)) return ''
  // A visit under a patient and a train/site split are not class labels.
  if (/^(?:ses|session|visit|tp|timepoint)[-_]?[a-z0-9]+$/i.test(c.id.split('/')[1])) return ''
  if (/^(?:center|centre|site|hospital|institution|中心|医院|院区|批次)|^(?:train(?:ing)?|test(?:ing)?|val(?:idation)?|dev|eval|训练集?|验证集?|测试集?|影像|图像|标注|分割|mask[s]?|labels?|image[s]?|dicom|nifti|roi[s]?|scans?)(?:[-_ ]?\d+)?$/i.test(name)) return ''
  if (known.has(name.toUpperCase()) || /^(?:case|patient|sub(?:ject)?)[-_]?\d+$/i.test(name)) return ''
  if (sources.some(parts=>parts.length<2 || parts[0]!==name)) return ''
  return name
}

function directoryCounts(rows, byCase) {
  const groups = new Map()
  for (const c of rows) {
    const value = byCase.get(c.id)
    if (value) groups.set(value,(groups.get(value)||0)+1)
  }
  return groups
}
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
function matches(c, {status:group, issue, modality, query, folderGroup, paired, directoryLabel}, b) {
  const {config:{required},observed} = b
  if (directoryLabel && b.byCase.get(c.id)!==directoryLabel) return false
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
  if (issue === 'zero_only') return onlyZero(c)
  if (issue === 'has_directory_label') return !!b.byCase.get(c.id)
  if (issue === 'missing_directory_label') return !b.byCase.get(c.id)
  if (issue === 'has_label') return labeled(c)
  if (issue === 'complete_modalities') return covered(c,required)
  if (issue === 'missing_observed') return inventoryCase(c) && !covered(c,observed)
  if (issue === 'mask_foreground') return c.masks.some(m=>m.labels?.length)
  if (issue === 'usable_mask') return c.masks.some(m=>m.state==='ok')
  if (issue === 'dicom_overlay') return c.masks.some(m=>m.dicomImage)
  if (issue === 'crop_candidate') return c.masks.some(m=>m.cropOffset)
  return !issue || has(c, issue)
}

function fileCount(value=0) {
  check(Number.isSafeInteger(value) && value>=0,'文件数量无效。')
  return value
}

function count(cases) {
  const r = {pass:0, miss:0, review:0, images:0, masks:0, maskCases:0, usableMaskCases:0,
    dicomSeries:0, dicomFiles:0, dicomCases:0, dicomModalities:{},
    dicomPreviewableSeries:0, dicomOverlayMasks:0, dicomOverlayCases:0,
    emptyDicom:0, emptyNifti:0, zeroByteCases:0, zeroOnlyCases:0, invalidDicom:0, invalidDicomCases:0,
    overLimitMasks:0, overLimitImages:0, overLimitCases:0,
    labelCases:0, tableLabels:0, unclassified:0, modalityCounts:{}, folderCounts:{}, sequenceByFolder:{},
    inventoryGroups:0, imageErrors:0, maskErrors:0, emptyMasks:0, gridMismatch:0, unmatchedMask:0,
    unknownSeries:0, duplicateGroups:0, usableMasks:0, gridFailures:0, unmatchedFiles:0,
    pairedCounts:{}, shapeFailures:0, coordinateFailures:0, cropCandidates:0, cropGroups:0}
  for (const c of cases) {
    r[status(c)]++
    if (has(c,'unclassified')) r.unclassified++
    // One DICOM row represents a series of readable headers, not one file.
    // Failed headers and zero-byte files are counted separately by the engine.
    let dicom=false
    for (const image of c.images) {
      if (image.format==='NIfTI') r.images++
      if (image.format!=='DICOM') continue
      dicom=true
      r.dicomSeries++
      if (image.previewable) r.dicomPreviewableSeries++
      r.dicomFiles+=fileCount(image.fileCount)
      const m=image.modality
      if (dicomModalities.includes(m)) r.dicomModalities[m]=(r.dicomModalities[m]||0)+1
    }
    if (dicom) r.dicomCases++
    const overlays=c.masks.filter(m=>m.dicomImage).length
    if(overlays) r.dicomOverlayCases++
    r.dicomOverlayMasks+=overlays
    if (onlyZero(c)) r.zeroOnlyCases++
    if (has(c,'volume_limit')) r.overLimitCases++
    r.overLimitImages+=c.images.filter(i=>i.overLimit).length
    r.overLimitMasks+=c.masks.filter(m=>m.overLimit).length
    for (const field of ['emptyDicom','emptyNifti','invalidDicom']) r[field]+=fileCount(c.fileProblems?.[field])
    r.masks += c.masks.length
    if (c.masks.length) r.maskCases++
    if (c.masks.some(m=>m.state==='ok')) r.usableMaskCases++
    if (c.masks.some(m=>m.cropOffset)) r.cropGroups++
    if (c.masks.some(m=>m.labels?.length)) r.labelCases++
    if (labeled(c)) r.tableLabels++
    for (const [key,code] of [['imageErrors','invalid_image'],['maskErrors','invalid_mask'],['emptyMasks','empty_mask'],
      ['gridMismatch','grid_mismatch'],['unmatchedMask','unmatched_mask'],['unknownSeries','unknown_modality'],
      ['zeroByteCases','zero_byte'],['invalidDicomCases','invalid_dicom'],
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
  const classes = b.config.useDirectoryLabels ? directoryCounts(b.rows,b.byCase) : null
  return {...r, total:b.data.cases.length, shown:b.rows.length, files:b.data.fileCount,
    hasDirectoryLabels:!!classes,
    ...(classes ? {directoryLabels:[...classes.values()].reduce((n,k)=>n+k,0),directoryClasses:classes.size}:{}),
    ...(b.observed.length ? {completeObserved:b.rows.filter(c=>covered(c,b.observed)).length}:{}),
    received:b.rows.filter(c=>!c.absent&&!has(c,'unclassified')).length,
    ...(b.config.required.length ? {completeModalities:b.rows.filter(c=>covered(c,b.config.required)).length}:{}),
    tableLabels:b.data.labelFields.length ? r.tableLabels : null, hasManifest:!!b.data.isRoster,
    hasRequirements:!!(b.config.required.length || b.config.maskFor)}
}

export function createCatalog(engine, safeRoot, demo) {
  const batches = new Map(), busy = new Map(), drafts = new Map()
  function draftFor(id) {
    const draft=drafts.get(id)
    if (draft && Date.now()>=draft.expires) drafts.delete(id)
    return drafts.get(id)
  }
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
  async function probe({sessionId,root,signal}) {
    check(sessionId && !busy.has(sessionId),'本会话已有检查在进行。')
    signal?.throwIfAborted()
    if (!root) {
      const draft=draftFor(sessionId)
      if (!draft) throw new LayoutError('本会话没有待整理的结构。请先提供明确的本机目录。仅当用户已给出目录时，传入该目录作为 path 调用 probe_imaging_layout，否则请询问用户。')
      return draft.data
    }
    drafts.delete(sessionId)
    busy.set(sessionId,{revision:randomUUID(),loading:true,probing:true})
    try {
      check(await safeRoot(root)===root,'目录已改变，请重新选择。')
      const snapshot=await engine.run({op:'layout',root},signal)
      signal?.throwIfAborted()
      const draft=createDraft(root,snapshot)
      if (drafts.size>=8) drafts.delete(drafts.keys().next().value)
      drafts.set(sessionId,draft)
      return draft.data
    } finally {busy.delete(sessionId)}
  }
  function activeRoot(sessionId) {
    if (!draftFor(sessionId) && !busy.has(sessionId)) return batches.get(sessionId)?.root
  }
  function organize({sessionId,plan,required,maskFor,manifest,labelColumn,signal}) {
    signal?.throwIfAborted()
    check(!busy.has(sessionId),'正在更新清单，请稍后再试。')
    const draft=draftFor(sessionId)
    const layout=compileLayout(draft,plan)
    return scan({sessionId,root:draft.root,required,maskFor,manifest,labelColumn,signal},
      {layout,expectedLayoutHash:draft.hash})
  }
  async function scan({sessionId, root, required=[], maskFor='', manifest='', labelColumn='', signal}, execution) {
    check(sessionId && !busy.has(sessionId), '本会话已有检查在进行。')
    // One scoped probe can authorize at most one execution. The engine
    // compares its inventory with the probe before opening any volume.
    drafts.delete(sessionId)
    busy.set(sessionId,{revision:randomUUID(),loading:true})
    try {
      signal?.throwIfAborted()
      check(await safeRoot(root) === root, '目录已改变，请重新选择。')
      const scanResult = await engine.run({op:'scan',root,required,maskFor,manifest,labelColumn,discover:!manifest,...execution},signal,
        ({done,total})=>{
          if(Number.isSafeInteger(done)&&Number.isSafeInteger(total)&&total>0&&done>=0&&done<=total)
            busy.get(sessionId).progress={done,total}
        })
      const layout=execution?.layout
      const isDemo = root === await safeRoot(demo)
      signal?.throwIfAborted()
      const {data,previews}=preparePreviews(scanResult)
      const config = {source:isDemo?'demo':'local', title:isDemo?'内置合成示例':path.basename(root), required, maskFor, manifest:data.manifestName||manifest, labelColumn}
      for (const c of data.cases) c.sequences=sequenceChecks(c)
      if(layout)config.layout=layout
      const byCase = new Map(data.cases.map(c=>[c.id,directoryForCase(c,layout)]).filter(([,v])=>v))
      const directories = directoryCounts(data.cases,byCase)
      config.useDirectoryLabels = layout ? layout.labelLevel>0 :
        directories.size>=2 || [...directories.keys()].some(value=>/^(HGG|LGG)$/i.test(value))
      if (layout?.labelLevel && !directories.size) data.warnings.push('选定的标签层没有与病例一致的目录，未赋予病例标签。')
      const totals = count(data.cases), inventory = data.cases.filter(inventoryCase)
      const coverage = count(inventory).modalityCounts
      const observed = inventory.length<5 ? [] : Object.keys(coverage).filter(m=>coverage[m]>=inventory.length*.8).sort()
      const b = {root, config, data, previews, byCase, directories, rows:data.cases, filters:[], revision:randomUUID(), token:randomUUID(), totals, observed,
        missingObserved:observed.length ? inventory.filter(c=>!covered(c,observed)).length : 0}
      commit(sessionId,b)
      return summarize(b)
    } finally { busy.delete(sessionId) }
  }
  function filter({sessionId, filter={}, refine=false, signal}) {
    signal?.throwIfAborted()
    check(!draftFor(sessionId),'请先完成当前目录的结构整理。')
    check(!busy.has(sessionId), '正在更新清单，请稍后筛选。')
    const b = current(sessionId)
    if (['missing_label','has_label'].includes(filter.issue) && !b.data.labelFields.length) {
      check(b.config.useDirectoryLabels, '未识别目录标签，也未核对病例表标签。请指定名单及标签列后重新检查。')
      filter = {...filter,issue:filter.issue==='has_label'?'has_directory_label':'missing_directory_label'}
    }
    if (['missing_directory_label','has_directory_label'].includes(filter.issue) || filter.directoryLabel!==undefined)
      check(b.config.useDirectoryLabels,'未识别到独立的目录标签。')
    if (filter.directoryLabel!==undefined) check(b.directories.has(filter.directoryLabel),'未找到该目录标签。')
    if (filter.issue==='absent_case') check(b.data.isRoster,'未提供应收名单，无法判断整例未收。')
    if (filter.issue==='complete_modalities') check(b.config.required.length,'请先指定必需序列。')
    if (filter.issue==='missing_observed') check(b.observed.length,'本批未识别出常见序列，请明确指定需要检查的序列。')
    if (filter.folderGroup) check(b.totals.folderCounts[filter.folderGroup]>0,'本批没有该目录分组。')
    if (filter.paired) check(Array.isArray(filter.paired) && filter.paired.length>0 && filter.paired.every(m=>known.has(m)), '请选择已识别序列。')
    const clear = !filter.directoryLabel && !filter.paired && !filter.folderGroup && !filter.issue && !filter.modality && !filter.query && (!filter.status || filter.status==='all')
    const rows = clear ? b.data.cases : (refine ? b.rows : b.data.cases).filter(c => matches(c,filter,b))
    const filters = clear ? [] : [...(refine ? b.filters : []),filter]
    check(filters.length <= 24, '筛选条件过多，请先显示全部。')
    const updated = {...b,rows,filters,revision:randomUUID()}
    commit(sessionId,updated)
    return summarize(updated)
  }
  function describe({sessionId,signal}) {
    signal?.throwIfAborted()
    if(draftFor(sessionId))throw new LayoutError('已读取目录结构，请先用 probe_imaging_layout 空参数获取结构，再用 organize_imaging_data 整理。')
    check(!busy.has(sessionId),'正在更新清单，请稍后查询。')
    return summarize(current(sessionId))
  }
  async function rpc(method, p, signal) {
    const {sessionId} = p
    check(typeof sessionId === 'string' && sessionId, '无效会话。')
    if (busy.has(sessionId) && ['sessionStatus','sessionReport'].includes(method)) return busy.get(sessionId)
    const draft=draftFor(sessionId)
    if (method==='sessionCancelLayout') {
      check(draft && !busy.has(sessionId) && draft.data.layoutId===p.revision,'目录结构已更新，请重试。')
      drafts.delete(sessionId)
      return true
    }
    if (draft) {
      const state={revision:draft.data.layoutId,planning:true}
      if(method==='sessionStatus')return state
      if(method==='sessionReport')return {...state,title:path.basename(draft.root),profile:draft.data,hasPrevious:batches.has(sessionId),
        words:draft.data.tokens.map(t=>({code:t.code,value:draft.dictionary.get(t.code)}))}
      throw new Error('请先完成当前目录的结构整理。')
    }
    if (method==='sessionStatus') {
      const b = batches.get(sessionId)
      return b ? {revision:b.revision, total:b.data.cases.length, shown:b.rows.length} : null
    }
    const b = current(sessionId)
    if (method==='sessionReport') {
      return {revision:b.revision, config:b.config, filters:b.filters, token:b.token,
        totals:b.totals, total:b.data.cases.length, fileCount:b.data.fileCount,
        directoryOptions:b.config.useDirectoryLabels ? [...b.directories].map(([value,count])=>({value,count})) : [],
        directoryCoverage:b.config.useDirectoryLabels ? b.byCase.size : 0,
        cases:b.config.useDirectoryLabels ? b.rows.map(c=>({...c,directoryLabel:b.byCase.get(c.id)||''})) : b.rows,
        observed:b.observed, missingObserved:b.missingObserved,
        dicomSeries:b.totals.dicomSeries, dicomTypes:Object.keys(b.totals.dicomModalities),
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
      if (p.directoryLabel!==undefined)
        return filter({sessionId,filter:{directoryLabel:p.directoryLabel,...(p.paired ? {paired:p.paired}:{})},signal})
      if (p.paired) return filter({sessionId,filter:{paired:p.paired},signal})
      if (['HGG','LGG'].includes(p.status)) return filter({sessionId,filter:{folderGroup:p.status},signal})
      if (['missing_observed','duplicate_source_id','grid_mismatch','crop_candidate','usable_mask','invalid_image',
        'unmatched_mask','missing_directory_label','zero_byte','zero_only','volume_limit','invalid_dicom','dicom_inventory','dicom_overlay'].includes(p.status))
        return filter({sessionId,filter:{issue:p.status},signal})
      check(['pass','miss','review','all'].includes(p.status),'清单已更新，请重试。')
      return filter({sessionId,filter:{status:p.status},signal})
    }
    if (method==='sessionPreview') {
      check(b.token===p.token,'影像不在当前清单，请重新选择。')
      const request=previewRequest(b,p)
      check(await safeRoot(b.root)===b.root,'目录已改变，请重新检查。')
      check(batches.get(sessionId)===b && !busy.has(sessionId) && !draftFor(sessionId),'清单已更新，请重试。')
      return engine.run(request,signal)
    }
    throw new Error('请求不受支持。')
  }
  function stage(id) {
    return draftFor(id) ? 'draft' : batches.has(id) ? 'report' : undefined
  }
  return {scan,filter,describe,probe,activeRoot,organize,stage,rpc,close:()=>{batches.clear();drafts.clear()}}
}
