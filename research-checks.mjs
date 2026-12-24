// Scope is one local inventory. Patient and study keys are never model output.
// Do not infer study identity from identical shapes, a folder or a patient ID.
export const phaseNames = Object.freeze({
  arterial:'有动脉期影像', venous:'有静脉期影像', dual:'同次检查双期影像',
  arterial_paired:'动脉期配对', venous_paired:'静脉期配对', dual_paired:'同次检查双期配对'
})
export const splitNames = Object.freeze({train:'训练集',validation:'验证集',test:'测试集'})
const splitAliases = new Map([
  ['train','train'],['training','train'],['训练','train'],['训练集','train'],['训练数据','train'],
  ['val','validation'],['valid','validation'],['validation','validation'],['验证','validation'],['验证集','validation'],
  ['test','test'],['testing','test'],['测试','test'],['测试集','test']
])

export function engineLayout(layout) {
  if (!layout?.splitOrder) return layout
  const {splitOrder,...rules}=layout
  return rules
}

export const knownNiftiImage = i => i.format==='NIfTI' && !i.maskCandidate && !i.roleUnknown && !i.emptyImage && !i.phaseConflict
export const validImage = image => image.usable!==false && !image.emptyImage && !image.roleUnknown && !image.maskCandidate && !image.phaseConflict && (image.format==='DICOM'
  ? image.previewable === true && !image.unavailableCount && !image.previewIssue && !image.seriesConflict &&
    !!image.modality && !['SEG','RTSTRUCT'].includes(image.modality)
  : image.format==='NIfTI' && !!image.shape?.length && !image.overLimit)
// DICOM supplies the acquisition modality directly. For NIfTI retain the
// sequence as a separate field and group only recognized families by convention.
export const imagingTypes=['CT','MR','PT','US','CR','DX','MG','NM']
const mrSequences=new Set(['T1','T1C','T1CE','T2','T2F','FLAIR','DWI','ADC','SWI','PD','T2STAR','MRA','DCE','MR','MRI'])
export const inventoryImage=i=>knownNiftiImage(i) || (i.format==='DICOM' && !i.roleUnknown &&
  !i.maskCandidate && !i.emptyImage && !['SEG','RTSTRUCT'].includes(i.modality))
export function imagingType(i) {
  if(!inventoryImage(i))return ''
  if(i.format==='DICOM')return imagingTypes.includes(i.modality)?i.modality:''
  if(i.format!=='NIfTI')return ''
  return mrSequences.has(i.modality)?'MR':i.modality==='PET'?'PT':i.modality==='CT'?'CT':''
}
export function seriesName(i) {
  if(!inventoryImage(i))return ''
  return i.format==='DICOM'? i.seriesDescription?.trim() || i.modality : i.modality
}
const studyOf = image => image.studyKey || ''
const phases = ['arterial','venous']
const overlapEvidence={mixed:'患者编号与另一组病例目录相同',patient:'患者编号相同',folder:'病例目录编号相同',study:'检查 UID 相同',series:'序列 UID 相同'}
const containsBoth = set => phases.every(p=>set.has(p))
export function validPair(c,i,m) {
  if(!i || !m || m.dicomTrial || !validImage(i) || c.absent || c.sourceConflict || c.identityConflict || c.issues.some(x=>x.code==='unclassified')) return false
  if(!m.labels?.length || m.nonzero===0 || m.overLimit || m.phaseConflict ||
      (m.phase && i.phase && m.phase!==i.phase) || (m.studyKey && i.studyKey && m.studyKey!==i.studyKey)) return false
  return i.format==='DICOM' ? m.state==='dicom' && m.dicomImage===i.path : m.state==='ok' && m.image===i.path
}
// A primary annotation is a choice among verified layers of one image.
// It cannot change pairing, anatomy, slice geometry or an external decision.
export function selectedMask(layers=[]) {
  if(layers.length===1)return layers[0]
  const selected=layers.filter(m=>m.primary)
  return selected.length===1?selected[0]:null
}
function studyMapAdd(map,key,phase) {
  if (!key) return
  if (!map.has(key)) map.set(key,new Set())
  map.get(key).add(phase)
}

// NIfTI-only acquisitions can qualify individually. "Same examination" additionally
// requires shared, locally resolved study evidence. Count only within each row.
export function assessCase(c) {
  const available=new Set(), paired=new Set(), byStudy=new Map(), pairedStudy=new Map()
  const unknown=new Set()
  const pairs=new Map()
  for(const m of c.masks) {
    if (!m.nonzero || !m.labels?.length || m.overLimit) continue
    const target=m.state==='ok'?m.image:m.state==='dicom'?m.dicomImage:null
    if (!target) continue
    if (!pairs.has(target)) pairs.set(target,[])
    pairs.get(target).push(m)
  }
  c.usableImage=false
  c.verifiedPair=false
  const eligible=!c.identityConflict && !c.sourceConflict && !c.absent && !c.issues.some(i=>i.code==='unclassified')
  for(const i of c.images) {
    if (!eligible || !validImage(i)) continue
    c.usableImage=true
    const masks=pairs.get(i.path)
    const m=selectedMask(masks)
    const ok=validPair(c,i,m)
    if (ok) c.verifiedPair=true
    if (!phases.includes(i.phase)) continue
    available.add(i.phase)
    const study=studyOf(i)
    if (!study) unknown.add(i.phase)
    studyMapAdd(byStudy,study,i.phase)
    if (ok) {
      paired.add(i.phase)
      studyMapAdd(pairedStudy,study,i.phase)
    }
  }
  const dual=[...byStudy.values()].some(containsBoth)
  c.phaseChecks={
    arterial:available.has('arterial'), venous:available.has('venous'), dual,
    arterial_paired:paired.has('arterial'), venous_paired:paired.has('venous'),
    dual_paired:[...pairedStudy.values()].some(containsBoth),
    pendingStudy:containsBoth(available) && !dual && unknown.size>0,
    separateStudies:containsBoth(available) && !dual && !unknown.size
  }
}

function addIssue(c,code,message) {
  if (!c.issues.some(i=>i.code===code)) c.issues.push({code,message})
}
export function annotateInventory(cases,layout,groups,splitFolders) {
  const samePatient=new Map(), splitIds=new Map(), folders=new Map(), dicomIds=new Map()
  function record(map,key,row) {
    if(!key)return
    if(!map.has(key))map.set(key,[])
    map.get(key).push(row)
  }
  function index(type,key,row) {
    if(!key)return
    const k=type+':'+key
    if(!splitIds.has(k))splitIds.set(k,{reason:overlapEvidence[type],rows:new Set()})
    splitIds.get(k).rows.add(row)
  }
  const splitLevel=layout?.splitLevel
  const names=splitFolders ?? groups?.find(g=>g.level===splitLevel)?.names ?? []
  const assigned=new Map(names.map((value,i)=>[value,layout?.splitOrder?.[i]]))
  for(const c of cases) {
    assessCase(c)
    if(c.absent || c.issues.some(i=>i.code==='unclassified')) continue
    const parts=c.id.split('/')
    if(splitLevel) {
      const key=parts[splitLevel-1]
      c.split=assigned.get(key) ?? (layout.splitOrder ? undefined : splitAliases.get(key?.toLowerCase()))
      if(!c.split && layout.splitOrder)addIssue(c,'split_unconfirmed','当前目录不在已确认的数据划分中，请核对后指定。')
    }
    const siteKey=k=>k && c.center?JSON.stringify([c.center,k]):k
    if (c.patientKey && !c.identityConflict) {
      const key=siteKey(c.patientKey)
      if (!samePatient.has(key)) samePatient.set(key,[])
      samePatient.get(key).push(c)
    }
    if (!c.split) continue
    // Never infer patient identity from a visit leaf. A shared exam/series
    // remains evidence even with missing or inconsistent PatientID.
    if(c.patientKey && !c.identityConflict) index('patient',siteKey(c.patientKey),c)
    // A directory is independent evidence, including across DICOM and NIfTI.
    index('folder',siteKey(c.subjectKey ?? (layout?.caseLevel>0 ? parts[layout.caseLevel-1]?.toLowerCase() : '')),c)
    if(c.patientKey && !c.identityConflict) record(dicomIds,siteKey(c.patientFolderKey),c)
    else if(!c.identityConflict && c.images.some(i=>i.format==='NIfTI')) record(folders,siteKey(c.subjectKey),c)
    for(const i of c.images) if(i.format==='DICOM') {
      index('study',i.studyUidKey,c)
      index('series',i.seriesKey,c)
    }
  }
  for(const [key,rows] of folders) {
    const other=dicomIds.get(key)
    if(!other)continue
    for(const row of [...rows,...other]) index('mixed',key,row)
  }
  for (const rows of samePatient.values()) if(rows.length>1)
    for(const c of rows)c.repeatedPatient=true
  for (const {rows,reason} of splitIds.values()) if(new Set([...rows].map(c=>c.split)).size>1)
    for(const c of rows) {
      c.splitOverlap=true
      c.overlapReasons??=[]
      c.overlapReasons.push(reason)
    }
  for(const c of cases) if(c.splitOverlap)
    addIssue(c,'split_overlap','跨集合重复线索（'+c.overlapReasons.join('、')+'），请复核后再划分。')
}

// Only numeric fields cross the tool boundary. Study totals are deduplicated,
// independent of how many series or slices each study contains.
export const researchFields = [
  'mixedCandidateGroups','niftiOnlyCandidateGroups','dicomOnlyCandidateGroups','sidecarOnlyGroups','phaseConflicts',
  'phaseGroups','candidateNamed','candidateBinary','candidateOnlyGroups',
  'dicomPatients','dicomStudies','mixedGroups','niftiOnlyGroups','dicomOnlyGroups',
  'readableNifti','niftiHeaders','maskCandidates','maskCandidateGroups','dualPhaseStudies','dualPhaseGroups',
  'pairedPhaseGroups','arterialGroups','venousGroups','arterialPairGroups','venousPairGroups',
  'pendingStudyGroups','separateStudyGroups','identityConflicts','repeatedPatientGroups',
  'splitTrain','splitValidation','splitTest','splitUnknown','splitOverlapGroups','sidecarGroups',
  'usableImageGroups','niftiBaseGroups','dicomBaseGroups','bothBaseGroups','confirmedPairGroups','distinctShapes','distinctSpacings','unknownRoles','unknownRoleGroups',
  'overlapPatientGroups','overlapStudyGroups','overlapSeriesGroups','overlapFolderGroups'
]
export const sidecarFields = ['sidecarNifti','sidecarDicom','sidecarFolders']
export function researchCounts(cases) {
  const r=Object.fromEntries(researchFields.map(k=>[k,0]))
  const patients=new Set(), studies=new Set(), dual=new Set(), shapes=new Set(), spacings=new Set()
  for(const c of cases) {
    if (c.absent) continue
    if (c.patientKey && !c.identityConflict) patients.add(JSON.stringify([c.center,c.patientKey]))
    if (c.identityConflict) r.identityConflicts++
    if (c.repeatedPatient) r.repeatedPatientGroups++
    if (c.splitOverlap) r.splitOverlapGroups++
    if(c.overlapReasons?.includes(overlapEvidence.study)) r.overlapStudyGroups++
    if(c.overlapReasons?.includes(overlapEvidence.series)) r.overlapSeriesGroups++
    if(c.overlapReasons?.includes(overlapEvidence.patient)) r.overlapPatientGroups++
    if(c.overlapReasons?.includes(overlapEvidence.folder)) r.overlapFolderGroups++
    if (c.sidecarCount) r.sidecarGroups++
    if (c.usableImage) {
      r.usableImageGroups++
      const hasVolume=c.images.some(i=>i.format==='NIfTI' && validImage(i))
      const hasSeries=c.images.some(i=>i.format==='DICOM' && validImage(i))
      if(hasVolume)r.niftiBaseGroups++
      if(hasSeries)r.dicomBaseGroups++
      if(hasVolume&&hasSeries)r.bothBaseGroups++
    }
    if (c.verifiedPair) r.confirmedPairGroups++
    if (c.split==='train') r.splitTrain++
    else if (c.split==='validation') r.splitValidation++
    else if (c.split==='test') r.splitTest++
    else r.splitUnknown++
    const nifti=[...c.images.filter(i=>i.format==='NIfTI'),...c.masks]
    const dicom=c.images.some(i=>i.format==='DICOM')
    const hasNifti=nifti.length || c.sidecarNifti || c.fileProblems?.emptyNifti
    const hasDicom=dicom || c.sidecarDicom || c.fileProblems?.emptyDicom || c.fileProblems?.invalidDicom
    if (hasDicom && hasNifti) r.mixedCandidateGroups++
    else if (hasDicom) r.dicomOnlyCandidateGroups++
    else if (hasNifti) r.niftiOnlyCandidateGroups++
    if (c.sidecarCount && !dicom && !nifti.length && !Object.values(c.fileProblems??{}).some(Boolean)) r.sidecarOnlyGroups++
    if ([...c.images,...c.masks].some(i=>i.phaseConflict)) r.phaseConflicts++
    if (dicom && nifti.length) r.mixedGroups++
    else if (dicom) r.dicomOnlyGroups++
    else if (nifti.length) r.niftiOnlyGroups++
    const unclear=c.images.filter(i=>i.roleUnknown&&!i.maskCandidate).length
    r.unknownRoles+=unclear
    if(unclear)r.unknownRoleGroups++
    for (const i of c.images) {
      if (i.format==='DICOM' && i.studyKey && !c.identityConflict) studies.add(i.studyKey)
      if (validImage(i)) {
        if (i.shape?.length) shapes.add(i.shape.join('x'))
        if (i.spacing?.length) spacings.add(i.spacing.map(n=>Number(n).toFixed(4)).join('x'))
      }
    }
    if(nifti.some(i=>i.maskCandidate)) r.maskCandidateGroups++
    if (!c.usableImage && nifti.length && nifti.every(i=>i.maskCandidate)) r.candidateOnlyGroups++
    if ([...c.images,...c.masks].some(i=>phases.includes(i.phase))) r.phaseGroups++
    for (const f of nifti) {
      if(f.maskCandidate) r.maskCandidates++
      if(f.maskCandidate && ['name','both'].includes(f.candidateBasis)) r.candidateNamed++
      if(f.maskCandidate && ['binary','both','copy'].includes(f.candidateBasis)) r.candidateBinary++
      if(f.headerReadable || f.shape?.length) r.niftiHeaders++
      if(f.shape?.length && !f.overLimit) r.readableNifti++
    }
    const flags=c.phaseChecks
    if (flags?.dual) {
      r.dualPhaseGroups++
      const map=new Map()
      for (const i of c.images) if (validImage(i)) studyMapAdd(map,studyOf(i),i.phase)
      for (const [key,p] of map) if (containsBoth(p)) dual.add(key)
    }
    if (flags?.dual_paired) r.pairedPhaseGroups++
    if (flags?.arterial) r.arterialGroups++
    if (flags?.venous) r.venousGroups++
    if (flags?.arterial_paired) r.arterialPairGroups++
    if (flags?.venous_paired) r.venousPairGroups++
    if (flags?.pendingStudy) r.pendingStudyGroups++
    if (flags?.separateStudies) r.separateStudyGroups++
  }
  return {...r,dicomPatients:patients.size,dicomStudies:studies.size,dualPhaseStudies:dual.size,
    distinctShapes:shapes.size,distinctSpacings:spacings.size}
}
