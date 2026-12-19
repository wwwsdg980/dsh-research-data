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

const validImage = image => !image.maskCandidate && !image.phaseConflict && (image.format==='DICOM'
  ? image.previewable === true && !image.unavailableCount
  : image.format==='NIfTI' && !!image.shape?.length && !image.overLimit)
const studyOf = image => image.studyKey || ''
const phases = ['arterial','venous']
const containsBoth = set => phases.every(p=>set.has(p))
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
  const eligible=!c.identityConflict && !c.absent && !c.issues.some(i=>i.code==='unclassified')
  for(const i of c.images) {
    if (!eligible || !validImage(i)) continue
    c.usableImage=true
    const masks=pairs.get(i.path)
    const m=masks?.length===1 ? masks[0] : null
    const ok=!!(m && !(m.phase && i.phase && m.phase!==i.phase) &&
      !(m.studyKey && i.studyKey && m.studyKey!==i.studyKey))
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
export function annotateInventory(cases,layout,groups) {
  const samePatient=new Map(), splitIds=new Map()
  const splitLevel=layout?.splitLevel
  const names=groups?.find(g=>g.level===splitLevel)?.names ?? []
  const assigned=new Map(names.map((value,i)=>[value,layout?.splitOrder?.[i]]))
  for(const c of cases) {
    assessCase(c)
    if(c.absent || c.issues.some(i=>i.code==='unclassified')) continue
    const parts=c.id.split('/')
    if(splitLevel) {
      const key=parts[splitLevel-1]
      c.split=assigned.get(key) ?? splitAliases.get(key?.toLowerCase())
    }
    if (c.patientKey && !c.identityConflict) {
      if (!samePatient.has(c.patientKey)) samePatient.set(c.patientKey,[])
      samePatient.get(c.patientKey).push(c)
    }
    if (!c.split) continue
    // Same leaf ID in different partitions is a reason to inspect, never to merge.
    const leaf=layout?.caseLevel>0 ? parts[layout.caseLevel-1] : parts.at(-1)
    for(const key of [leaf && 'folder:'+leaf.toLowerCase(),c.patientKey && 'patient:'+c.patientKey]) {
      if(!key)continue
      if (!splitIds.has(key)) splitIds.set(key,[])
      splitIds.get(key).push(c)
    }
  }
  for (const rows of samePatient.values()) if(rows.length>1)
    for(const c of rows)c.repeatedPatient=true
  for (const rows of splitIds.values()) if(new Set(rows.map(c=>c.split)).size>1)
    for(const c of rows) {
      c.splitOverlap=true
      addIssue(c,'split_overlap','相同编号出现在不同数据划分，训练前请排查同一患者跨集合。')
    }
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
  'usableImageGroups','confirmedPairGroups','distinctShapes','distinctSpacings'
]
export const sidecarFields = ['sidecarNifti','sidecarDicom','sidecarFolders']
export function researchCounts(cases) {
  const r=Object.fromEntries(researchFields.map(k=>[k,0]))
  const patients=new Set(), studies=new Set(), dual=new Set(), shapes=new Set(), spacings=new Set()
  for(const c of cases) {
    if (c.absent) continue
    if (c.patientKey && !c.identityConflict) patients.add(c.patientKey)
    if (c.identityConflict) r.identityConflicts++
    if (c.repeatedPatient) r.repeatedPatientGroups++
    if (c.splitOverlap) r.splitOverlapGroups++
    if (c.sidecarCount) r.sidecarGroups++
    if (c.usableImage) r.usableImageGroups++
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
      if(f.maskCandidate && ['binary','both'].includes(f.candidateBasis)) r.candidateBinary++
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
