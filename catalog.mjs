// Only the host holds absolute paths. The model sees counts, the local pane receives relative paths.
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {createDatasets,datasetCounts,datasetPanel} from './management/datasets.mjs'
import {publicLayer} from './management/results.mjs'
import {paneOverview,clinicalSummary} from './management/overview.mjs'
import {clinicalDetail,replayClinical,updatePrimaryChoices,restoreMaskRoles} from './management/clinical.mjs'
import {stableFiles,engineIndex,ensure} from './management/sources.mjs'
import {createDraft,compileLayout,checkCorrectionScope,LayoutError,sequences,publicCorrections} from './layout-plan.mjs'
import {acquisitionPhases,candidateKind} from './layout-profile.mjs'
import {assessCase,annotateInventory,researchCounts,engineLayout,validPair,knownNiftiImage,selectedMask} from './research-checks.mjs'

import {applyFilters, replayFilters, reconcileFilters, publicSteps, publicInvalidations, FilterError,
  has, onlyZero, blockedNumberedMask, status, labeled, covered, inventoryCase, knownField, received} from './filter-workflow.mjs'

const known = new Set(sequences)
// Mirror the engine's DICOM Modality allowlist. Never use a free-text
// series description, UID, or folder name as a summary key.
export const dicomModalities = Object.freeze(['CT','MR','PT','US','CR','DX','MG','NM','RTSTRUCT','SEG'])
const check = (ok, message) => { if (!ok) throw new Error(message) }

const digest = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value)

function allowTrial(c,images,row) {
  if (!row.dicomTrial) return !row.partialReview
  if (row.dicomImage || row.image || row.maskCandidate || row.phaseConflict || c.sourceConflict || c.identityConflict ||
      !['unmatched','limit'].includes(row.state) || row.dicomFolderHint!==row.dicomTrial ||
      path.posix.dirname(row.path)!==path.posix.dirname(row.dicomTrial)) return false
  const image=images.find(i=>i.format==='DICOM' && i.path===row.dicomTrial)
  if (!image?.previewable || image.phaseConflict || image.seriesConflict || image.unreadableMembers) return false
  if (!row.partialReview) return !image.previewIssue && !image.unavailableCount && !image.partialPreview &&
    (image.usable===true || (image.isolatedPreview && image.studyDateConflict))
  // A grant limited to the received planes is valid only for an explicit
  // numbered mask on this exact incomplete series, never a study pair.
  const {visible,total}=row.partialReview
  return row.roiCode && row.nameSource==='roi_code' && row.state==='unmatched' &&
    !row.overLimit && row.nonzero>0 && row.labels?.length && !row.studyKey &&
    Number.isSafeInteger(visible) && visible>0 && Number.isSafeInteger(total) && total>=visible &&
    visible<=image.shape?.[2]-(image.unavailableCount||0) && total<=row.shape?.[2] &&
    image.partialPreview===true && image.usable===false && !!(image.unavailableCount || image.previewIssue) &&
    !!image.studyDateConflict===!!row.studyDateConflict
}

// Snapshot authorization from the worker, not from a later UI request. Keep
// the digests off the wire, including in legacy scan responses.
export function preparePreviews(scan) {
  const previews=new Map(), reviews=new Map()
  const cases=scan.cases.map(({reviewSource,conflictPatientKeys,...c})=>{
    if(reviewSource) reviews.set(c.id,reviewSource)
    const local=new Map()
    const images=c.images.map(({stackKey,dicomKey,...image})=>{
      if (image.format==='DICOM') {
        image.previewable=image.previewable===true && digest(stackKey)
        if (!image.previewable) return image
      } else if (image.format!=='NIfTI') return image
      local.set(image.path,{id:c.id,stackKey:image.format==='DICOM'?stackKey:'',masks:new Map()})
      return image
    })
    function measuredLabels(row) {
      // Grants are stored as JSON when saving a dataset.
      return row.labels?.length>1 ? {labelValues:[...row.labels]} : {}
    }
    function grantOverlay(row,key) {
      const target=local.get(row.dicomImage||row.dicomTrial)
      // The scanner must have verified the physical grid in this exact series.
      // Trial-only grants cannot stand in for assigned images or formal pairs.
      const safe=allowTrial(c,images,row)
      if (safe && target?.stackKey && digest(key)) target.masks.set(row.path,{dicomKey:key,...measuredLabels(row)})
      else {
        delete row.dicomImage
        delete row.dicomTrial
        delete row.partialReview
      }
    }
    // A candidate often precedes its stack. Resolve grants only after indexing
    // every series in this case. Never promote a trial overlay to a study or Mask.
    for (const [i,image] of images.entries()) {
      if (image.format==='NIfTI' && image.maskCandidate && image.candidateNonzero>0)
        grantOverlay(image,c.images[i].dicomKey)
      else delete image.dicomImage
    }
    const masks=c.masks.map(({dicomKey,...mask})=>{
      const nifti=local.get(mask.image)
      if (nifti && !nifti.stackKey) {
        if (mask.state==='ok') nifti.masks.set(mask.path,measuredLabels(mask))
        if (mask.state==='grid' && Array.isArray(mask.cropOffset))
          nifti.masks.set(mask.path,{reviewOffset:[...mask.cropOffset]})
      }
      // A folder hint alone never authorizes an overlay. A valid DICOM
      // pairing is independent of the mask's NIfTI status (including limit).
      grantOverlay(mask,dicomKey)
      return mask
    })
    for(const layer of c.results??[])for(const {image,dicomKey} of layer.candidates) {
      const grant=local.get(image)
      if(grant && !grant.masks.has(layer.path) && (!grant.stackKey || digest(dicomKey)))
        grant.masks.set(layer.path,dicomKey?{dicomKey}:{})
    }
    for (const [image,grant] of local) previews.set(image,grant)
    const issues=(c.issues??[]).filter(i=>i.code!=='dicom_inventory')
    if(scan.labelFields?.length && received(c) && !c.tableLabels?.length && !has(c,'unmatched_table'))
      issues.push({code:'unmatched_table',message:'实收资料未匹配到病例表记录，请核对编号。'})
    return {...c,images,masks,issues,...(c.results?{results:c.results.map(publicLayer)}:{})}
  })
  return {data:{...scan,cases},previews,reviews}
}

export function previewRequest(batch,{image,mask='',index=null,reviewCrop=false,labelValue=null}) {
  const grant=batch?.previews.get(image)
  const denied='影像或配对不在当前清单，请重新选择。'
  check(grant && typeof image==='string' && image && typeof mask==='string' &&
    (!batch.rows || batch.rows.some(c=>c.id===grant.id)),denied)
  const pair=mask ? grant.masks.get(mask) : undefined
  check((!mask || pair) && typeof reviewCrop==='boolean',denied)
  check(index===null || (Number.isSafeInteger(index)&&index>=0&&index<100000),'切片位置无效。')
  const request={op:'preview',root:batch.root,image,mask,index}
  if (labelValue!==null) {
    // Older saved grants contain only the pair key. Use the original
    // measurements of this exact mask, never a proposed label table.
    const values=pair?.labelValues??batch.rows?.find(c=>c.id===grant.id)?.masks.find(m=>m.path===mask)?.labels
    check(pair && !reviewCrop && Number.isSafeInteger(labelValue) && labelValue>0 && labelValue<=65535 &&
      Array.isArray(values) && values.length>1 && values.includes(labelValue),'请选择当前标注实际存在的非零标签。')
    request.labelValue=labelValue
  }
  if (batch.config?.layout) request.layout=engineLayout(batch.config.layout)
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
  if (!name || name===c.center || !c.id.startsWith(name+'/') || !c.id.slice(name.length+1)) return ''
  // A visit under a patient and a train/site split are not class labels.
  if (/^(?:ses|session|visit|tp|timepoint)[-_]?[a-z0-9]+$/i.test(c.id.split('/')[1])) return ''
  if (/^(?:center|centre|site|hospital|institution|中心|医院|院区|批次)|^(?:train(?:ing)?|test(?:ing)?|val(?:idation)?|dev|eval|训练集?|验证集?|测试集?|影像|图像|标注|分割|mask[s]?|labels?|image[s]?|dicom|nifti|roi[s]?|scans?)(?:[-_ ]?\d+)?$/i.test(name)) return ''
  if (/(?:医院|院区|中心)$/.test(name)) return ''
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
    const images = c.images.filter(i=>knownNiftiImage(i) && i.modality===m)
    const masks = c.masks.filter(a=>!a.dicomImage && (a.modality===m || images.some(i=>i.path===a.image)))
    if (!images.length && !masks.length) continue
    const mask=selectedMask(masks)
    const selected=images.find(i=>i.path===mask?.image)
    // A human decision resolves the version only. Keep both original files
    // in the inventory. Empty masks and failed spatial checks never qualify.
    const resolved=images.length===1 ? images[0] : (mask?.manual||mask?.external||mask?.primary) ? selected : undefined
    const annotated=masks.length>0
    const nonempty=masks.some(a=>a.labels?.length && a.nonzero!==0)
    const aligned=masks.some(a=>a.image && images.some(i=>i.path===a.image) && (a.aligned || a.state==='ok'))
    const paired=selected===resolved && validPair(c,resolved,mask)
    rows[m] = {images:images.length, masks:masks.length, annotated, nonempty, aligned, paired,
      readable:images.length===1 && !!images[0].shape?.length, nonzero:mask?.nonzero}
  }
  return rows
}

function fileCount(value=0) {
  check(Number.isSafeInteger(value) && value>=0,'文件数量无效。')
  return value
}

// One terminal state per Mask. Other counters mix file and group totals and
// may overlap, so never add them up to infer the number of ambiguous files.
const maskLabels={ok:'NIfTI可叠加',dicom:'DICOM网格匹配',empty:'空标注',ambiguous:'配对待定',
  unmatched:'未配对',limit:'超限',invalid:'无法核验'}
export const maskCategories=[...Object.values(maskLabels),'尺寸不同','同尺寸空间不一致','其他']
function maskCategory(m) {
  if (m.state==='grid') return m.gridReason==='shape'?'尺寸不同':
    m.gridReason==='coordinates'?'同尺寸空间不一致':'其他'
  return Object.hasOwn(maskLabels,m.state)?maskLabels[m.state]:'其他'
}

function count(cases) {
  function recordPhase(file,key) {
    if(!acquisitionPhases.includes(file.phase) || file.phaseConflict)return
    r.phaseFiles??={}
    const files=r.phaseFiles[file.phase]??={images:0,candidates:0,masks:0}
    files[key]++
  }
  const r = {pass:0, miss:0, review:0, images:0, masks:0, maskCheckCounts:{}, maskCases:0, usableMaskCases:0,
    dicomSeries:0, dicomFiles:0, dicomCases:0, dicomModalities:{},
    dicomPreviewableSeries:0, dicomPreviewableGroups:0, dicomDateConflictGroups:0,
    dicomOverlayMasks:0, dicomOverlayCases:0, roiCodeMasks:0, dicomDateReviewMasks:0, streamedMasks:0,
    blockedRoiMasks:0, blockedRoiGroups:0, partialReviewMasks:0, partialReviewGroups:0,
    partialMarkedLayers:0, partialVisibleLayers:0, partialHiddenMasks:0,
    dicomCandidateOverlays:0, dicomCandidateGroups:0, dicomReviewMasks:0, dicomReviewGroups:0,
    emptyDicom:0, emptyNifti:0, zeroByteCases:0, zeroOnlyCases:0, invalidDicom:0, invalidDicomCases:0,
    overLimitMasks:0, overLimitImages:0, overLimitCases:0,
    labelCases:0, tableLabels:0, tableMatched:0, tableUnmatched:0, tableBlank:0, tableFilled:0, tableConflicts:0,
    unclassified:0, modalityCounts:{}, folderCounts:{}, sequenceByFolder:{},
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
      if(knownNiftiImage(image)){
        r.images++
        recordPhase(image,'images')
      }
      if(image.maskCandidate) {
        recordPhase(image,'candidates')
        const kind=candidateKind(image)
        r.candidateKinds??={}
        r.candidateKinds[kind]=(r.candidateKinds[kind]||0)+1
      }
      if (image.format!=='DICOM') continue
      dicom=true
      r.dicomSeries++
      if (image.previewable) r.dicomPreviewableSeries++
      r.dicomFiles+=fileCount(image.fileCount)
      const m=image.modality
      if (dicomModalities.includes(m)) r.dicomModalities[m]=(r.dicomModalities[m]||0)+1
    }
    if (dicom) r.dicomCases++
    if (c.images.some(i=>i.format==='DICOM' && i.previewable))r.dicomPreviewableGroups++
    if (c.images.some(i=>i.studyDateConflict))r.dicomDateConflictGroups++
    r.roiCodeMasks+=c.masks.filter(m=>m.roiCode).length
    const blocked=c.masks.filter(blockedNumberedMask).length
    if(blocked)r.blockedRoiGroups++
    r.blockedRoiMasks+=blocked
    const partial=c.masks.filter(m=>m.dicomTrial&&m.partialReview)
    if(partial.length)r.partialReviewGroups++
    r.partialReviewMasks+=partial.length
    // Count marked planes per mask. Two different ROIs on the same CT
    // slice are two opportunities to verify an annotation.
    for(const {partialReview:{total,visible}} of partial){
      r.partialMarkedLayers+=total
      r.partialVisibleLayers+=visible
      if(visible<total)r.partialHiddenMasks++
    }
    r.dicomDateReviewMasks+=c.masks.filter(m=>m.dicomTrial&&m.studyDateConflict).length
    r.streamedMasks+=c.masks.filter(m=>m.streamChecked).length
    const candidates=c.images.filter(i=>i.maskCandidate && i.dicomImage).length
    if(candidates) r.dicomCandidateGroups++
    r.dicomCandidateOverlays+=candidates
    const review=c.masks.filter(m=>m.dicomTrial).length
    if(review)r.dicomReviewGroups++
    r.dicomReviewMasks+=review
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
    if(received(c) && c.tableLabels?.length && !has(c,'unmatched_table')) {
      r.tableMatched++
      if(labeled(c)) r.tableFilled++
      if(c.labelConflicts?.length)r.tableConflicts++
      if(!labeled(c) && (!c.labelConflicts?.length || has(c,'missing_label')))r.tableBlank++
    } else if(has(c,'unmatched_table')) r.tableUnmatched++
    for (const [key,code] of [['imageErrors','invalid_image'],['maskErrors','invalid_mask'],['emptyMasks','empty_mask'],
      ['gridMismatch','grid_mismatch'],['unmatchedMask','unmatched_mask'],['unknownSeries','unknown_modality'],
      ['zeroByteCases','zero_byte'],['invalidDicomCases','invalid_dicom'],
      ['duplicateGroups','duplicate_source_id']]) if (has(c,code)) r[key]++
    for (const m of c.masks) {
      recordPhase(m,'masks')
      const category=maskCategory(m)
      r.maskCheckCounts[category]=(r.maskCheckCounts[category]||0)+1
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
    for (const m of new Set(c.images.filter(knownNiftiImage).map(i=>i.modality))) {
      if (!known.has(m)) continue
      r.modalityCounts[m] = (r.modalityCounts[m] || 0) + 1
      r.pairedCounts[m] = (r.pairedCounts[m]||0) + Number(!!c.sequences[m]?.paired)
      if (g) r.sequenceByFolder[g][m]=(r.sequenceByFolder[g][m]||0)+1
    }
  }
  return Object.assign(r,researchCounts(cases))
}

function requirementChecks(b) {
  function checkFor(enabled,code) {
    if(!enabled)return {state:'unset',missing:null}
    const missing=b.data.cases.filter(c=>has(c,code)).length
    return {state:missing?'missing':'complete',missing}
  }
  return {required:checkFor(b.config.required.length,'missing_modality'),
    maskFor:checkFor(b.config.maskFor,'missing_mask')}
}

// Return positional counts only. The tool verifies that the requested words
// came from this turn. Never enumerate the dataset's prefixes to a model.
function numberedCounts(b,codes) {
  const rules=new Set((b.config.layout?.roleRules??[]).filter(r=>r.role==='roi_code').map(r=>r.word.toUpperCase()))
  const results=codes.map((code,i)=>({position:i+1,confirmed:rules.has(code),groups:0,masks:0,
    overlay:0,trial:0,partial:0,hidden:0,blocked:0}))
  const byCode=new Map(codes.map((code,i)=>[code,results[i]]))
  for(const row of b.rows){
    const seen=new Set()
    for(const m of row.masks){
      if(!m.roiCode)continue
      const r=byCode.get(m.roiCode.toUpperCase())
      if(!r?.confirmed)continue
      if(!seen.has(r)){seen.add(r);r.groups++}
      r.masks++
      if(blockedNumberedMask(m))r.blocked++
      else if(!m.dicomTrial)r.overlay++
      else {
        r.trial++
        if(m.partialReview){
          r.partial++
          if(m.partialReview.visible<m.partialReview.total)r.hidden++
        }
      }
    }
  }
  return results
}

function summarize(b) {
  const r = count(b.rows)
  const labels=b.data.labelFields.map(knownField)
  // Never pass a user-defined header or value, or combine ambiguous aliases.
  const fieldCoverage={}, receivedFieldCoverage={}
  for(const [i,name] of labels.entries()) {
    if(name && labels.indexOf(name)===labels.lastIndexOf(name)) {
      fieldCoverage[name]=b.rows.filter(row=>row.tableLabels?.[i]).length
      receivedFieldCoverage[name]=b.rows.filter(row=>received(row) && row.tableLabels?.[i]).length
    }
  }
  if(Object.keys(fieldCoverage).length)Object.assign(r,{fieldCoverage,receivedFieldCoverage})
  if(!labels.length) for(const key of ['tableMatched','tableUnmatched','tableFilled','tableBlank','tableConflicts']) delete r[key]
  const classes = b.config.useDirectoryLabels ? directoryCounts(b.rows,b.byCase) : null
  const {pass,miss,review,pairedCounts}=b.totals
  return {...r,...datasetCounts(b),...clinicalSummary(b), total:b.data.cases.length, shown:b.rows.length, files:b.data.fileCount,
    sidecarNifti:b.data.sidecars?.nifti??0,sidecarDicom:b.data.sidecars?.dicom??0,sidecarFolders:b.data.sidecars?.folders??0,
    batch:{pass,miss,review,pairedCounts:{...pairedCounts}},
    requirementChecks:requirementChecks(b),invalidatedFilters:publicInvalidations(b),
    ...(b.lastReview?{lastReview:{action:b.lastReview.action,included:b.rows.some(c=>c.id===b.lastReview.id)}}:{}),
    steps:publicSteps(b), manualCount:Object.keys(b.manual).length, ...(b.reviewReset?{reviewReset:true}:{}),
    hasDirectoryLabels:!!classes,
    ...(classes ? {directoryLabels:[...classes.values()].reduce((n,k)=>n+k,0),directoryClasses:classes.size}:{}),
    ...(b.observed.length ? {completeObserved:b.rows.filter(c=>covered(c,b.observed)).length}:{}),
    received:b.rows.filter(received).length,
    canUndoCorrection:!!b.history?.length,
    ...(b.config.layout?.pendingLevel?{pendingLevel:b.config.layout.pendingLevel,
      ...uniformBranches(b)}:{}),
    ...(b.config.layout?.roleRules || b.config.layout?.phaseRules ?
      {corrections:publicCorrections(undefined,b.config.layout)}:{}),
    ...(b.config.required.length ? {completeModalities:b.rows.filter(c=>covered(c,b.config.required)).length}:{}),
    tableLabels:b.data.labelFields.length ? r.tableLabels : null, hasManifest:!!b.data.isRoster,
    hasRequirements:!!(b.config.required.length || b.config.maskFor)}
}

// A later delivery can change the number or mix of folders within each
// case. Only describe an exact count while every case has all branches.
function uniformBranches(b) {
  const level=b.config.layout.pendingLevel
  const names=b.groups?.find(g=>g.level===level)?.names
  if(!names?.length)return {}
  for(const c of b.data.cases.filter(received)) {
    const seen=new Set([...c.images,...c.masks].filter(i=>!i.external).map(i=>i.path.split('/')[level-1]))
    if(!names.every(name=>seen.has(name)))return {}
  }
  return {branchesPerCase:names.length}
}

// The same inventory and filter machinery powers temporary and saved views.
function assemble(input,stored=false) {
  const {raw,config,...state}=input
  const {data,previews,reviews}=raw?preparePreviews(raw):state
  const layout=config.layout
  if(!stored) {
    for(const c of data.cases) {
      if(layout?.pendingLevel && received(c))c.issues.push({code:'pending_directory',
        message:'第 '+layout.pendingLevel+' 层目录含义待确认，暂不跨目录配对。请在对话中说明各目录用途。'})
      updatePrimaryChoices(c)
      c.sequences=sequenceChecks(c)
    }
    annotateInventory(data.cases,layout,state.groups,state.dataset?.splitFolders)
    for(const c of data.cases)c.status=status(c)
  }
  const byCase=new Map(data.cases.map(c=>[c.id,directoryForCase(c,layout)]).filter(([,v])=>v))
  const directories=directoryCounts(data.cases,byCase)
  config.useDirectoryLabels=layout ? layout.labelLevel>0 :
    directories.size>=2 || [...directories.keys()].some(value=>/^(HGG|LGG)$/i.test(value))
  if(!stored && layout?.labelLevel && !directories.size)data.warnings.push('选定的标签层没有与病例一致的目录，未赋予病例标签。')
  const totals=count(data.cases), inventory=data.cases.filter(inventoryCase)
  const coverage=count(inventory).modalityCounts
  const observed=inventory.length<5?[]:Object.keys(coverage).filter(m=>coverage[m]>=inventory.length*.8).sort()
  return {manual:{},...state,config,data,previews,reviews,byCase,directories,rows:data.cases,filters:[],
    steps:[],invalidatedFilters:[],revision:randomUUID(),token:randomUUID(),totals,observed,
    missingObserved:observed.length?inventory.filter(c=>!covered(c,observed)).length:0}
}

function withIndex(b,request) {
  if(!b.dataset)return request
  const index=engineIndex(b.dataset.index)
  if(request.op!=='scan') {
    const refs=new Set([request.image,request.mask,...(request.snapshot?.entries??[]).map(([p])=>p)])
    // Cold DICOM stacks need every member, even after an interpreter restart.
    const stack=request.stackKey && b.data.cases.flatMap(c=>c.images).find(i=>i.path===request.image)
    for(const slice of stack?.slices??[])refs.add(slice)
    index.files=index.files.filter(f=>refs.has(f.logical))
  }
  return {...request,sourceIndex:index}
}

export function createCatalog(engine, safeRoot, demo,options={}) {
  const batches = new Map(), busy = new Map(), drafts = new Map()
  // Every revision gets a new batch object. Store only the normalized proposal
  // against that exact revision, outside the live report and export state.
  const simulations = new WeakMap()
  const viewedOverlays = new WeakMap()
  const datasets=createDatasets({engine,safeRoot,assemble,restore,folder:options.libraryRoot,
    adapter:options.adapter,python:options.python})
  // Expose only aggregate, non-negative counters. Never put file paths or
  // unverified cases in a partial report while a scan is running.
  function progressFor(id) {
    const state=busy.get(id)
    const count=n=>Number.isSafeInteger(n) && n>=0
    return value=>{
      if(!state || busy.get(id)!==state || !value)return
      const {done,total,phase,files,emptyFiles,zeroOnlyGroups,partialZeroGroups}=value
      if(!count(done)||!count(total)||done>total)return
      if(phase==='inventory' && count(files) && count(emptyFiles) && emptyFiles<=files)
        state.progress={phase,done,total,files,emptyFiles}
      else if(phase==='checking' && [files,emptyFiles,zeroOnlyGroups,partialZeroGroups].every(count) &&
        emptyFiles<=files && zeroOnlyGroups+partialZeroGroups<=total)
        state.progress={phase,done,total,files,emptyFiles,zeroOnlyGroups,partialZeroGroups}
      else if(!phase && total>0)
        state.progress={...(state.progress?.phase==='checking'?state.progress:{}),done,total}
    }
  }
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
  function publish(sessionId,b) {
    if(b.dataset)for(const [id,other] of batches) {
      if(id!==sessionId && other.dataset?.id===b.dataset.id && other.dataset.version<b.dataset.version)
        batches.set(id,{...other,outdated:true,pending:undefined,segmentation:undefined,token:randomUUID(),revision:randomUUID(),exportRequest:undefined})
    }
    commit(sessionId,b)
  }
  async function update(sessionId,task) {
    const state={revision:randomUUID(),loading:true}
    busy.set(sessionId,state)
    try {
      const b=await task(value=>{state.progress=value})
      publish(sessionId,b)
      return b
    } finally {busy.delete(sessionId)}
  }
  async function manage({sessionId,signal,...p},local=false) {
    ensure(sessionId && !busy.has(sessionId) && !draftFor(sessionId),'请先完成当前目录的整理或取消探查。')
    const b=batches.get(sessionId)
    if(p.action==='list')return datasets.read(b,p,signal)
    if(p.action!=='open') {
      ensure(b,'请先盘点目录或打开已保存的数据集。')
      if(local)reviewScope(sessionId,b,p)
    }
    if(p.action==='clinicalDetail' || p.action==='clinical') {
      ensure(local,'请在本机右栏核对和修改标签。')
      if(p.action==='clinicalDetail')return clinicalDetail(b,p)
      if(p.kind==='role'&&!p.reset)ensure(viewedOverlays.get(b)?.has(JSON.stringify([p.image,p.mask])),
        '请先在当前清单核对这份候选与 DICOM 底图的叠加。')
    }
    if(['segmentationInput','runSegmentation'].includes(p.action)) {
      ensure(local,'请在本机右栏查看任务并确认分割。')
      if(p.action==='segmentationInput') {
        const manifest=await datasets.read(b,p,signal)
        ensure(batches.get(sessionId)===b && !busy.has(sessionId) && !draftFor(sessionId),'清单已变更，请重新准备任务。')
        return manifest
      }
      ensure(Object.keys(p).every(k=>['token','revision','action','planId'].includes(k)),
        '仅可运行右栏已准备的分割任务。')
    }
    if(p.action==='labelExport') {
      ensure(local && b.dataset && b.data.labelFields.length && b.rows.length,'请在本机打开有病例标签的已保存清单。')
      await exportable(b,sessionId,signal)
      const fields=b.data.labelFields
      ensure(!b.rows.some(c=>c.clinicalStale || c.labelConflicts?.length || c.identityConflict || c.sourceConflict),
        '存在未解决的来源或标签冲突，请先复核或调整筛选。')
      return {fields,version:b.dataset.version,rows:b.rows.map(c=>({id:c.id,center:c.center,
        values:fields.map((_,i)=>c.tableValues?.[i]??null),manual:c.manualFields??[],reviewedAt:c.reviewedAt}))}
    }
    if(['snapshot','verify','history'].includes(p.action))return datasets.read(b,p,signal)
    const next=await update(sessionId,progress=>datasets.edit(b,p,signal,progress))
    return summarize(next)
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
      const current=batches.get(sessionId)
      const previous=current?.root===root ? current : undefined
      const snapshot=previous?.dataset ? await datasets.probe(previous,signal):await engine.run({op:'layout',root,tableHints:true,compactDicom:true},signal,progressFor(sessionId))
      signal?.throwIfAborted()
      const draft=createDraft(root,snapshot,previous?.config.layout,previous?.layoutHash)
      if (drafts.size>=8) drafts.delete(drafts.keys().next().value)
      drafts.set(sessionId,draft)
      return draft.data
    } finally {busy.delete(sessionId)}
  }
  function activeRoot(sessionId) {
    if (!draftFor(sessionId) && !busy.has(sessionId)) return batches.get(sessionId)?.root
  }
  function organize({sessionId,plan,required,maskFor,manifest,labelColumn,clearRequirements=false,clearMaskFor=false,signal,requestText}) {
    signal?.throwIfAborted()
    check(!busy.has(sessionId),'正在更新清单，请稍后再试。')
    const draft=draftFor(sessionId)
    const prior=batches.get(sessionId)
    const previous=prior?.root===draft?.root ? prior : undefined
    const old=previous?.config.layout
    const history=previous?.layoutHash===draft?.hash ? [...(previous?.history??[])] : []
    let layout
    if(plan.undoCorrection) {
      if(!history.length || Object.keys(plan).some(k=>!['layoutId','caseLevel','labelLevel','undoCorrection'].includes(k)))
        throw new LayoutError('当前目录没有可单独撤销的纠正，或数据已变化。请核对后再整理。')
      if(draft?.data.layoutId!==plan.layoutId) throw new LayoutError('目录结构已更新，请重新探查。')
      layout=history.pop()
    } else {
      layout=compileLayout(draft,plan,old,previous?.layoutHash)
      checkCorrectionScope(draft,plan,requestText)
      if(old && previous.layoutHash===draft.hash && JSON.stringify(layout)!==JSON.stringify(old))
        history.push(old)
    }
    if (layout.splitOrder && !plan.splitOrder && previous?.config.layout?.splitOrder) {
      const names=groups=>groups?.find(g=>g.level===layout.splitLevel)?.names
      if(JSON.stringify(previous.dataset?.splitFolders??names(previous.groups))!==JSON.stringify(names(draft.groups)))
        throw new LayoutError('数据划分目录已变化，请重新核对各集合的顺序。')
    }
    const saved=previous?.rules
    // Reinterpreting names is independent of the protocol and the temporary cohort.
    // Retain the original manifest *argument*, not an auto-discovered label-only table.
    required=clearRequirements ? [] : required?.length ? required : saved?.required||[]
    maskFor=clearRequirements||clearMaskFor ? '' : maskFor || saved?.maskFor || ''
    manifest=manifest || saved?.manifest || ''
    labelColumn=labelColumn || saved?.labelColumn || ''
    check(!maskFor || required.includes(maskFor),'原标注目标不在必需序列中，请明确新目标或先取消检查要求。')
    check(!labelColumn || manifest,'指定病例表字段时需要明确名单文件。')
    if(previous?.dataset) {
      drafts.delete(sessionId)
      return update(sessionId,progress=>datasets.reorganize(previous,layout,{required,maskFor,manifest,labelColumn},
        history.slice(-12),signal,progress)).then(summarize)
    }
    return scan({sessionId,root:draft.root,required,maskFor,manifest,labelColumn,signal},
      {layout,expectedLayoutHash:draft.hash,groups:draft.groups,history:history.slice(-12)},previous)
  }
  async function scan({sessionId, root, required=[], maskFor='', manifest='', labelColumn='', signal}, execution, previous) {
    check(sessionId && !busy.has(sessionId), '本会话已有检查在进行。')
    // One scoped probe can authorize at most one execution. The engine
    // compares its inventory with the probe before opening any volume.
    drafts.delete(sessionId)
    busy.set(sessionId,{revision:randomUUID(),loading:true})
    try {
      signal?.throwIfAborted()
      check(await safeRoot(root) === root, '目录已改变，请重新选择。')
      const layout=execution?.layout
      const {inventoryHash,tableStamp,tableStamps,...scanResult} = await engine.run({op:'scan',root,required,maskFor,manifest,labelColumn,reviewable:true,localIdentity:true,discover:!manifest,recordEvidence:true,
        ...(layout?{layout:engineLayout(layout),expectedLayoutHash:execution.expectedLayoutHash}:{})},signal,
        progressFor(sessionId))
      const isDemo = root === await safeRoot(demo)
      signal?.throwIfAborted()
      const config={source:isDemo?'demo':'local',title:isDemo?'内置合成示例':path.basename(root),
        required,maskFor,manifest:scanResult.manifestName||manifest,labelColumn,...(layout?{layout}:{})}
      const b=assemble({root,raw:scanResult,config,groups:execution?.groups,layoutHash:execution?.expectedLayoutHash??inventoryHash,tableStamp,tableStamps,
        history:execution?.history,rules:{required,maskFor,manifest,labelColumn}})
      if(previous) await restore(b,previous,signal)
      signal?.throwIfAborted()
      commit(sessionId,b)
      return summarize(b)
    } finally { busy.delete(sessionId) }
  }
  async function recheck(b, row, manual, signal) {
    const snapshot=b.reviews.get(row.id)
    check(snapshot,'该组没有可复核的候选，请重新盘点。')
    const choices=Object.fromEntries(row.masks.filter(m=>Object.hasOwn(manual,m.path))
      .map(m=>[m.path,manual[m.path]]))
    check(await safeRoot(b.root)===b.root,'目录已改变，请重新检查。')
    const updated=await engine.run(withIndex(b,{op:'review',root:b.root,snapshot,choices,
      required:b.rules.required,maskFor:b.rules.maskFor,layout:engineLayout(b.config.layout),localIdentity:true}),signal)
    signal?.throwIfAborted()
    check(updated?.id===row.id,'复核分组已变化，请重新盘点。')
    if(b.dataset){
      const originals=new Map([...row.images,...row.masks].map(r=>[r.path,r]))
      for(const item of [...updated.images,...updated.masks]){
        const original=originals.get(item.path)
        if(original?.origin)item.origin=original.origin
        if(original?.sliceSources)item.sliceSources=original.sliceSources
      }
    }
    if(row.masks.some(m=>m.confirmedRoleAt)) {
      updated.center=row.center
      restoreMaskRoles({...b.dataset},[updated],row.id)
    }
    if(row.results) {
      updated.results=b.dataset.layers.filter(l=>l.caseId===row.id)
      for(const m of row.masks.filter(x=>x.external)) {
        const layer=updated.results.find(l=>l.id===m.external)
        const key=layer?.candidates.find(l=>l.image===m.dicomImage)?.dicomKey
        updated.masks.push({...m,...(key?{dicomKey:key}:{})})
      }
    }
    const {data,previews}=preparePreviews({cases:[updated]})
    // The case reviewer does not evaluate cohort-wide duplicates or the case table.
    const reconciled={...row,...data.cases[0]}
    reconciled.issues.push(...row.issues.filter(i=>['missing_label','unmatched_table','extra_case','duplicate_source_id','split_overlap','split_unconfirmed','pending_directory','label_conflict','source_conflict','pending_result'].includes(i.code)))
    updatePrimaryChoices(reconciled)
    reconciled.status=status(reconciled)
    reconciled.sequences=sequenceChecks(reconciled)
    assessCase(reconciled)
    for(const image of row.images) b.previews.delete(image.path)
    for(const [key,grant] of previews) b.previews.set(key,grant)
    b.data.cases[b.data.cases.indexOf(row)]=reconciled
    b.manual=manual
  }
  async function restore(b,previous,signal) {
    // A delivery can add a different sequence to an already reviewed case.
    // Retain only independently verified bindings, then run the current
    // reviewer on today's entire group and its freshly issued grant.
    const stable=b.dataset && previous.dataset && stableFiles(previous.dataset.index,b.dataset.index)
    for(const row of b.data.cases) {
      const chosen=row.masks.filter(m=>Object.hasOwn(previous.manual,m.path))
      if(!chosen.length) continue
      const snapshot=b.reviews.get(row.id)
      const prior=previous.reviews.get(row.id)
      if(!snapshot || !prior || row.identityConflict || row.sourceConflict)continue
      const valid=chosen.filter(m=>{
        const selected=previous.manual[m.path]
        if(!['ambiguous','unmatched'].includes(m.state)||!m.eligible?.includes(selected))return false
        return stable ? stable(m.path) && stable(selected) : prior.digest===snapshot.digest
      })
      if(!valid.length)continue
      const manual={...b.manual}
      for(const mask of valid) manual[mask.path]=previous.manual[mask.path]
      await recheck(b,row,manual,signal)
    }
    if(Object.keys(previous.manual).length!==Object.keys(b.manual).length) {
      b.reviewReset=true
      b.data.warnings.push('病例分组、文件或候选关系已变化，无法沿用的人工对应已撤下，请重新确认。')
    }
    if(b.dataset) {
      replayClinical(b)
      for(const c of b.data.cases) {
        c.sequences=sequenceChecks(c)
        assessCase(c)
        c.status=status(c)
      }
    }
    b.totals=count(b.data.cases)
    Object.assign(b,reconcileFilters(b,previous.filters))
    const last=previous.lastReview
    if(last?.action==='confirm' && b.manual[last.mask]===previous.manual[last.mask] &&
        b.manual[last.mask] && b.reviews.has(last.id)) b.lastReview=last
  }
  // Only an excluded item in the current ordered trace can open this path.
  // Its source snapshot is private, and no preview ever changes b.rows.
  function clinicalReview(b,row,step) {
    if(!b.dataset || !row || !received(row))return false
    const f=b.filters[step]
    return !!(row.needsPrimary || row.clinicalStale || f?.fields || f?.labelEquals ||
      row.images.some(i=>i.maskCandidate&&i.dicomImage) || row.masks.some(m=>m.confirmedRoleAt) ||
      ['reviewed','unreviewed','has_label','missing_label','label_conflict','manual_label'].includes(f?.issue))
  }
  function excludedCase(b,id) {
    const found=b.data.cases.find(c=>c.id===id)
    check(typeof id==='string' &&
      b.steps.some((step,index)=>(b.reviews.has(id)||clinicalReview(b,found,index)) && step.removed.some(r=>r.id===id)), '该组不在当前可复核的排除明细中。')
    check(found,'清单已更新，请重新选择。')
    return found
  }
  function panelRow(b,{cellEvidence,...row}) {
    const binary=b.data.binaryFields
    // Keep source values in the saved record for the downstream manifest.
    // The pane only needs filled/blank and full-column binary values.
    if(binary && row.tableValues)
      row={...row,tableValues:row.tableValues.map((v,i)=>binary[i]?v:null)}
    return b.config.useDirectoryLabels?{...row,directoryLabel:b.byCase.get(row.id)||''}:row
  }
  function reviewScope(sessionId,b,p) {
    check(!busy.has(sessionId) && !draftFor(sessionId) && p.token===b.token && p.revision===b.revision,
      '清单已更新，请重新选择。')
  }
  function trialRequest(b,row,p) {
    const {image,mask,index=null}=p
    const snapshot=b.reviews.get(row.id)
    const item=row.masks.find(m=>m.path===mask)
    check(!p.reviewCrop && typeof image==='string' && typeof mask==='string' &&
      snapshot?.candidates?.[mask]?.includes(image) && item?.eligible?.includes(image) &&
      ['ambiguous','unmatched'].includes(item.state),'请在当前组选择待复核的标注和候选影像。')
    check(index===null || (Number.isSafeInteger(index)&&index>=0&&index<100000),'切片位置无效。')
    return {op:'reviewPreview',root:b.root,image,mask,index,snapshot,
      required:b.rules.required,maskFor:b.rules.maskFor,layout:engineLayout(b.config.layout)}
  }
  async function review(sessionId,b,p,signal) {
    const {mask,image,reviewId}=p
    reviewScope(sessionId,b,p)
    if(b.dataset)datasets.available(b)
    const row=reviewId===undefined?b.rows.find(c=>c.masks.some(m=>m.path===mask)):excludedCase(b,reviewId)
    const match=row?.masks.find(m=>m.path===mask)
    const decided=Object.hasOwn(b.manual,mask)
    check(match && typeof mask==='string' && typeof image==='string' && (image ?
      (decided || ['ambiguous','unmatched'].includes(match.state)) && match.eligible?.includes(image) :
      decided),'请指定当前分组中可复核的候选影像，或撤销已有对应。')
    const manual={...b.manual}
    if(image) manual[mask]=image
    else delete manual[mask]
    const next={...b, data:{...b.data,cases:b.data.cases.slice()}, previews:new Map(b.previews),
      revision:randomUUID(), token:randomUUID(), exportRequest:undefined}
    busy.set(sessionId,{revision:b.revision,loading:true,reviewing:true})
    try {
      await recheck(next,row,manual,signal)
      check(batches.get(sessionId)===b,'清单已更新，请重试。')
      if(image) check(next.data.cases.find(c=>c.id===row.id)?.masks.some(m=>
        m.path===mask && m.image===image && m.state==='ok'),'所选对应未通过标注或空间检查，请核对底图。')
      next.totals=count(next.data.cases)
      next.lastReview={id:row.id,mask,action:image?'confirm':'undo'}
      Object.assign(next,replayFilters(next,b.filters))
      const saved=b.dataset?await datasets.review(next,signal):next
      publish(sessionId,saved)
      return {revision:saved.revision,token:saved.token}
    } finally {busy.delete(sessionId)}
  }
  function filterSource(sessionId,signal) {
    signal?.throwIfAborted()
    check(!draftFor(sessionId),'请先完成当前目录的结构整理。')
    check(!busy.has(sessionId), '正在更新清单，请稍后筛选。')
    const b=current(sessionId)
    if(b.dataset)datasets.available(b)
    return b
  }
  function simulate({sessionId,signal,...request}) {
    const b=filterSource(sessionId,signal)
    simulations.delete(b)
    const preview=applyFilters(b,request)
    const result=summarize({...b,...preview})
    simulations.set(b,preview.filters)
    return {...result,simulation:true,currentShown:b.rows.length}
  }
  function filter({sessionId, signal, applySimulation, ...request}) {
    const b=filterSource(sessionId,signal)
    let selection
    if(applySimulation!==undefined) {
      if(applySimulation!==true || Object.keys(request).length)
        throw new FilterError('应用试算时请勿同时指定其他筛选条件。')
      const proposal=simulations.get(b)
      if(!proposal) throw new FilterError('当前清单没有可用的试算，可能已更新。请重新试算并由用户确认后再应用。')
      selection=replayFilters(b,proposal)
    } else selection=applyFilters(b,request)
    const updated={...b,...selection,revision:randomUUID(),exportRequest:undefined,pending:undefined,segmentation:undefined}
    commit(sessionId,updated)
    return summarize(updated)
  }
  function requestExport({sessionId,signal}) {
    const summary=describe({sessionId,signal})
    datasets.available(current(sessionId))
    check(summary.shown>0,'当前筛选没有候选组，请调整筛选后再导出。')
    const b=current(sessionId)
    commit(sessionId,{...b,revision:randomUUID(),exportRequest:randomUUID(),exportUntil:Date.now()+60000})
    return {...summary,exportRequested:true}
  }
  function describe({sessionId,signal,includeSimulation=false,roiCodes}) {
    signal?.throwIfAborted()
    if(draftFor(sessionId))throw new LayoutError('已读取目录结构，请先用 probe_imaging_layout 空参数获取结构，再用 organize_imaging_data 整理。')
    check(!busy.has(sessionId),'正在更新清单，请稍后查询。')
    const b=current(sessionId)
    const result=summarize(b)
    if(roiCodes)result.roiCodeCounts=numberedCounts(b,roiCodes)
    if(includeSimulation) {
      const proposal=simulations.get(b)
      const preview=proposal && replayFilters(b,proposal)
      result.pendingSimulation=preview ? {shown:preview.rows.length,steps:publicSteps({...b,...preview})} : null
    }
    return result
  }
  async function exportable(b,sessionId,signal) {
    datasets.available(b)
    await datasets.unchanged(b.dataset,signal)
    await datasets.currentVersion(b.dataset,signal)
    check(batches.get(sessionId)===b && !busy.has(sessionId) && !draftFor(sessionId),'清单已变化，请重新导出。')
  }
  async function rpc(method, p, signal) {
    const {sessionId} = p
    check(typeof sessionId === 'string' && sessionId, '无效会话。')
    if(method==='sessionDataset')return manage({...p,signal},true)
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
        groups:draft.groups,
        words:draft.data.tokens.map(t=>({code:t.code,value:draft.dictionary.get(t.code)}))}
      throw new Error('请先完成当前目录的结构整理。')
    }
    if (method==='sessionStatus') {
      const b = batches.get(sessionId)
      return b ? {revision:b.revision, total:b.data.cases.length, shown:b.rows.length} : null
    }
    const b = current(sessionId)
    if (method==='sessionReviewDetails') {
      reviewScope(sessionId,b,p)
      const row=excludedCase(b,p.id)
      return panelRow(b,row)
    }
    if (method==='sessionReview') return review(sessionId,b,p,signal)
    if (method==='sessionExportAck') {
      if (!p.exportRequest || p.exportRequest!==b.exportRequest || b.revision!==p.revision ||
          busy.has(sessionId) || Date.now()>=b.exportUntil) return false
      if(b.dataset) {
        await exportable(b,sessionId,signal)
        // Another pane can claim the download while we check the files.
        if(p.exportRequest!==b.exportRequest || Date.now()>=b.exportUntil)return false
      }
      b.exportRequest=undefined
      return true
    }
    // A chat filter changes revision, not token. Read the latest committed
    // rows and conditions together, never export the browser's cached view.
    if(method==='sessionExportSnapshot') {
      check(!busy.has(sessionId) && p.token===b.token && typeof p.revision==='string' && !!p.revision,
        '清单已变化或正在更新，请刷新后再导出。')
      if(b.dataset)await exportable(b,sessionId,signal)
    }
    if (method==='sessionReport' || method==='sessionExportSnapshot') {
      const byId=new Map(b.data.cases.map(c=>[c.id,c]))
      return {revision:b.revision, config:b.config, filters:b.filters, token:b.token,sidecars:b.data.sidecars,
        ...datasetPanel(b),clinical:paneOverview(b),
        totals:b.totals, filteredTotals:count(b.rows), total:b.data.cases.length, fileCount:b.data.fileCount,
        requirementChecks:requirementChecks(b),invalidatedFilters:b.invalidatedFilters,
        steps:b.steps.map((step,i)=>({...step,removed:step.removed.map(r=>b.reviews.has(r.id) ||
          clinicalReview(b,byId.get(r.id),i)?{...r,reviewable:true}:r)})),
        manual:{...b.manual}, reviewReset:!!b.reviewReset,
        exportRequest:Date.now()<b.exportUntil?b.exportRequest:undefined,
        directoryOptions:b.config.useDirectoryLabels ? [...b.directories].map(([value,count])=>({value,count})) : [],
        directoryCoverage:b.config.useDirectoryLabels ? b.byCase.size : 0,
        cases:b.rows.map(c=>panelRow(b,c)),
        observed:b.observed, missingObserved:b.missingObserved,
        dicomSeries:b.totals.dicomSeries, dicomTypes:Object.keys(b.totals.dicomModalities),
        completeModalities:b.data.cases.filter(c=>covered(c,b.config.required)).length,
        labelCount:b.data.labelCount,
        maskValues:[...new Set(b.data.cases.flatMap(c=>c.masks.flatMap(m=>m.labels||[])))].sort((a,b)=>a-b),
        emptyMasks:b.data.cases.filter(c=>has(c,'empty_mask')).length,
        missingLabels:b.data.cases.filter(c=>has(c,'missing_label')).length,
        labelFields:b.data.labelFields, warnings:b.data.warnings, expectedCount:b.data.expectedCount,
        received:b.data.cases.filter(received).length,
        // Only the local pane receives the distribution, and only for
        // columns already checked as binary across the whole table.
        binaryLabels:b.data.labelFields.map((_,j)=>{
          if(b.data.binaryFields?.[j]===false)return null
          const counts=[0,0]
          for (const c of b.data.cases) {
            const value=c.tableValues?.[j]
            if(received(c) && c.tableLabels?.[j] && value!=null) {
              if(value!=='0' && value!=='1')return null
              counts[Number(value)]++
            }
          }
          return counts[0]+counts[1] ? counts : null
        }),
        receivedCoverage:b.data.labelFields.map((_,j)=>b.data.cases.filter(c=>received(c)&&c.tableLabels?.[j]).length),
        coverage:b.data.labelFields.map((_,j)=>b.data.cases.filter(c=>c.tableLabels?.[j]).length)}
    }
    if (method==='sessionFilter') {
      check(p.revision===b.revision,'清单已更新，请重试。')
      if(p.action || p.filter) {
        check(['add','remove','replace','clear'].includes(p.action),'不支持的筛选操作。')
        return filter({sessionId,action:p.action,filter:p.filter,index:p.index,signal})
      }
      // v0.5 clients sent complete replacements; new panes send explicit operations.
      if (p.directoryLabel!==undefined)
        return filter({sessionId,filter:{directoryLabel:p.directoryLabel,...(p.paired ? {paired:p.paired}:{})},signal})
      if (p.paired) return filter({sessionId,filter:{paired:p.paired},signal})
      if (['HGG','LGG'].includes(p.status)) return filter({sessionId,filter:{folderGroup:p.status},signal})
      if (['missing_observed','duplicate_source_id','grid_mismatch','crop_candidate','usable_mask','invalid_image',
        'unmatched_mask','missing_directory_label','zero_byte','zero_only','partial_zero','volume_limit','invalid_dicom','dicom_inventory','dicom_overlay','dicom_candidate','dicom_review','blocked_roi','dicom_partial_review','dicom_preview','dicom_date_conflict'].includes(p.status))
        return filter({sessionId,filter:{issue:p.status},signal})
      check(['pass','miss','review','all'].includes(p.status),'清单已更新，请重试。')
      return filter({sessionId,filter:{status:p.status},signal})
    }
    if (method==='sessionPreview') {
      check(b.token===p.token,'影像不在当前清单，请重新选择。')
      let request
      check(p.labelValue==null || (p.resultId===undefined && !p.trial),'待确认的配对只支持查看全部标签。')
      if(p.resultId!==undefined) {
        reviewScope(sessionId,b,p)
        const layer=b.dataset?.layers.find(l=>l.id===p.resultId)
        const row=layer && b.data.cases.find(c=>c.id===layer.caseId)
        check(row && !p.trial && !p.reviewCrop && p.mask===layer.path &&
          layer.candidates.some(c=>c.image===p.image),'请选择该处理结果已核对的候选影像。')
        request=previewRequest({...b,rows:[row]},p)
      } else if(p.reviewId!==undefined||p.trial) {
        reviewScope(sessionId,b,p)
        const row=(p.trial && b.rows.find(c=>c.id===p.reviewId)) || excludedCase(b,p.reviewId)
        request=p.trial===true ? trialRequest(b,row,p) : previewRequest({...b,rows:[row]},p)
      } else request=previewRequest(b,p)
      check(await safeRoot(b.root)===b.root,'目录已改变，请重新检查。')
      check(batches.get(sessionId)===b && !busy.has(sessionId) && !draftFor(sessionId),'清单已更新，请重试。')
      if(b.dataset)datasets.available(b)
      const result=await engine.run(withIndex(b,request),signal)
      check(batches.get(sessionId)===b && !busy.has(sessionId) && !draftFor(sessionId),'清单已更新，请重试。')
      if(b.dataset && p.mask && request.dicomKey && request.labelValue==null && !p.resultId && !p.trial && result.overlay && result.foreground!==false && !result.overlayIssue) {
        if(!viewedOverlays.has(b))viewedOverlays.set(b,new Set())
        viewedOverlays.get(b).add(JSON.stringify([p.image,p.mask]))
      }
      return result
    }
    throw new Error('请求不受支持。')
  }
  function stage(id) {
    return draftFor(id) ? 'draft' : batches.has(id) ? 'report' : undefined
  }
  return {scan,filter,simulate,describe,requestExport,probe,activeRoot,organize,stage,rpc,manage,
    changeId:sessionId=>batches.get(sessionId)?.pending?.description.id,close:()=>{batches.clear();drafts.clear()}}
}
