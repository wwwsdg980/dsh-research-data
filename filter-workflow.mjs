// All actions replay against the session inventory. No filesystem or model calls.
import {sequences} from './layout-plan.mjs'
import {phaseNames,splitNames,knownNiftiImage,imagingTypes,imagingType,seriesName} from './research-checks.mjs'

export class FilterError extends Error {}
function check(ok,message='筛选条件无效，请核对后重试。') {
  if (!ok) throw new FilterError(message)
}

const missing = new Set(['absent_case','missing_modality','missing_mask','missing_label','unmatched_table'])
export const has = (c,code) => c.issues.some(i=>i.code===code)
export const blockedNumberedMask = m => !!m.roiCode && !m.dicomImage && !m.dicomTrial && !(m.image && m.state==='ok')
export const onlyZero = c => has(c,'zero_byte') && !c.images.length && !c.masks.length && !c.fileProblems?.invalidDicom
export const status = c => c.issues.some(i=>missing.has(i.code)) ? 'miss' :
  c.needsPrimary || c.issues.some(i=>i.code!=='dicom_inventory') ? 'review' : 'pass'
export const received = c => !c.absent && !has(c,'unclassified')
export const labeled = c => !!c.tableLabels?.length && c.tableLabels.every(Boolean)
export const covered = (c,required) => required.length>0 && !c.absent && !has(c,'unclassified') &&
  required.every(m=>c.images.some(i=>knownNiftiImage(i) && i.modality===m))
export const inventoryCase = c => !c.absent && !has(c,'unclassified') &&
  (c.images.some(i=>i.format==='NIfTI') || c.masks.length>0)

const maxConditions=24
const statuses={pass:'未见异常',miss:'有缺项',review:'待复核'}
const issues={
  reviewed:'医生已核阅',unreviewed:'医生尚未核阅',needs_primary:'多份标注待选主 ROI',manual_label:'人工修订标签',
  label_conflict:'病例表取值冲突',clinical_changed:'人工判断需要重核',
  mask_candidate:'标注用途待确认',identity_conflict:'患者编号冲突',sidecar:'疑似辅助文件',
  split_overlap:'数据划分编号重叠',usable_image:'有可读底图',verified_pair:'有通过检查的配对',
  repeated_patient:'患者编号跨组重复',pending_study:'双期检查归属待核对',
  missing_modality:'缺必需序列',missing_mask:'缺指定标注',absent_case:'整组未收',extra_case:'名单外资料',
  no_mask:'无标注',empty_mask:'空标注',invalid_mask:'标注异常',invalid_image:'影像异常',
  invalid_dicom:'DICOM 序列头异常',zero_byte:'零字节文件',zero_only:'仅零字节',partial_zero:'部分零字节',volume_limit:'超出读取上限',
  grid_mismatch:'网格不符',unmatched_mask:'标注未配对',ambiguous_mask:'配对待定',
  multiple_images:'多套影像',multiple_masks:'多份标注',unknown_modality:'模态待定',unclassified:'未分组',
  dicom_inventory:'有 DICOM 序列',dicom_overlay:'DICOM 可叠加 Mask',dicom_candidate:'DICOM 可试叠加',dicom_review:'标注试叠加',blocked_roi:'编号标注暂不能叠加',dicom_partial_review:'不完整序列试叠加',dicom_preview:'DICOM 可阅片',dicom_date_conflict:'检查日期冲突',missing_label:'病例表字段未填',
  unmatched_table:'未匹配病例表记录',unknown_role:'文件用途待确认',
  has_label:'病例表标签已填',has_mask:'有标注',complete_modalities:'必需序列齐全',mask_foreground:'标注有前景',
  usable_mask:'可叠加标注',missing_observed:'缺常见序列',duplicate_source_id:'编号重复',crop_candidate:'疑似裁剪',
  has_directory_label:'有目录标签',missing_directory_label:'缺目录标签'
}
const sequenceLabels={
  images:m=>'有 '+m+' 影像', annotated:m=>m+' 有标注', nonempty:m=>m+' 标注非空',
  aligned:m=>m+' 空间一致', paired:m=>m+' 配对'
}
const fieldNames={outcome:'结局',结局:'结局',group:'分组',分组:'分组',组别:'分组',
  label:'标签',标签:'标签',class:'分类',分类:'分类',分型:'分型'}
export const fieldLabels=[...new Set(Object.values(fieldNames))]
export const knownField = field => Object.hasOwn(fieldNames,field.toLowerCase()) ? fieldNames[field.toLowerCase()] : undefined
const validText = (s,max) => typeof s==='string' && s.trim().length>0 && s.length<=max &&
  !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(s)
const plain = value => value && typeof value==='object' && [null,Object.prototype].includes(Object.getPrototypeOf(value))

// A missing prerequisite is different from an available check matching zero
// groups. Only these fixed reasons can cross the local / model boundary.
const unavailable={
  center:'没有找到这个中心，请先核对中心层及名称。',
  series:'没有找到该序列名，请先在右栏核对本地序列。',
  split:'尚未识别训练、验证或测试划分，请先核对目录用途。',
  phase:'尚未识别采集期相，请先确认期相来源。',
  required:'尚未设置必需序列，无法判断。请先指定必需序列。',
  maskFor:'尚未设置标注目标，无法判断。请先指定需要标注的序列。',
  roster:'未提供应收名单，无法判断。请先指定应收名单。',
  fields:'尚未核对病例表字段，请先指定名单和所需列。',
  field:'未找到唯一匹配的病例表字段，请核对已检查的列名。',
  labels:'尚未核对病例表标签，请先指定名单及标签列。',
  directory:'未识别到独立的目录标签，请先核对标签层。',
  directoryValue:'未找到该目录标签，请核对标签层和类别。',
  folder:'本批没有该目录分组，请核对分组来源。',
  observed:'本批未识别出常见序列，请明确指定需要检查的序列。',
  nifti:'本批没有可核对的 NIfTI 资料，无法按指定序列筛选。'
}

function unavailableReason(b,f) {
  const {issue}=f
  if(f.center && !b.data.cases.some(c=>c.center===f.center))return unavailable.center
  if(f.series && !b.data.cases.some(c=>c.images.some(i=>seriesName(i)===f.series)))return unavailable.series
  if(f.labelEquals && !b.data.labelFields?.includes(f.labelEquals.field))return unavailable.field
  if ((f.split||issue==='split_overlap') && !b.data.cases.some(c=>c.split)) return unavailable.split
  if ((f.phase||issue==='pending_study') && !b.data.cases.some(c=>
      [...c.images,...c.masks].some(i=>['arterial','venous'].includes(i.phase)))) return unavailable.phase
  const fields=b.data.labelFields??[]
  if (['missing_modality','complete_modalities'].includes(issue) && !b.config.required?.length)
    return unavailable.required
  if (issue==='missing_mask' && !b.config.maskFor) return unavailable.maskFor
  if (['absent_case','extra_case'].includes(issue) && !b.data.isRoster) return unavailable.roster
  if (['missing_label','has_label','unmatched_table'].includes(issue) && !fields.length) return unavailable.labels
  if (f.fields) {
    if (!fields.length) return unavailable.fields
    if (fields.filter(name=>name===f.fields[0]).length!==1) return unavailable.field
  }
  if (f.directoryLabel || ['missing_directory_label','has_directory_label'].includes(issue)) {
    if (!b.config.useDirectoryLabels || !b.directories?.size) return unavailable.directory
    if (f.directoryLabel && !b.directories.has(f.directoryLabel)) return unavailable.directoryValue
  }
  if (f.folderGroup && !b.totals.folderCounts?.[f.folderGroup]) return unavailable.folder
  if (issue==='missing_observed' && !b.observed?.length) return unavailable.observed
  // A supported, explicitly named NIfTI series can be absent from every
  // group. Such a query is still meaningful without project requirements.
  if (f.modality || Object.hasOwn(sequenceLabels,Object.keys(f)[0])) {
    const nifti=b.data.cases.some(c=>inventoryCase(c) && (c.images.some(i=>i.format==='NIfTI') ||
      c.masks.some(m=>!m.dicomImage && !m.dicomFolderHint)))
    if (!nifti) return unavailable.nifti
  }
}

function validateDependencies(b,items) {
  for (const f of items) {
    const reason=unavailableReason(b,f)
    check(!reason,reason)
  }
  return items
}

function fieldFor(b,input) {
  const fields=b.data.labelFields??[]
  check(fields.length,unavailable.fields)
  const name=input.trim().toLowerCase()
  const exact=fields.filter(f=>f.toLowerCase()===name)
  // Prefer an actual header. An alias must resolve to exactly one checked column.
  const alias=knownField(name)
  const matches=exact.length || !alias ? exact : fields.filter(f=>knownField(f)===alias)
  check(matches.length===1,unavailable.field)
  return matches[0]
}

function issueFor(b,code,replaying) {
  check(typeof code==='string' && Object.hasOwn(issues,code),'请选择支持的筛选问题。')
  // Resolve a generic label request once. An existing table-label filter
  // must never silently become a directory-label filter after a rescan.
  if (!replaying && ['missing_label','has_label'].includes(code) && !b.data.labelFields?.length) {
    check(b.config.useDirectoryLabels,'未识别目录标签，也未核对病例表标签。请指定名单及标签列后重新检查。')
    return code==='has_label'?'has_directory_label':'missing_directory_label'
  }
  return code
}

function sequence(value) {
  const name=typeof value==='string' && value.toUpperCase()
  check(sequences.includes(name),'请选择已识别序列。')
  return name
}

// Split multi-select requests into independently removable chips. The legacy
// missing_modality + modality pair is a single missing-sequence condition.
function conditions(b,filter,replaying=false) {
  check(plain(filter))
  const result=[]
  for(const [key,value] of Object.entries(filter)) {
    if (Object.hasOwn(sequenceLabels,key) || key==='fields') {
      check(Array.isArray(value) && value.length>0 && value.length<=maxConditions,
        key==='fields'?'请选择病例表字段。':'请选择已识别序列。')
      for (const v of value) {
        if (key==='fields') {
          check(validText(v,128),'请指定有效的病例表字段。')
          // Stored columns are exact headers, never aliases for a new column.
          result.push({fields:[replaying?v:fieldFor(b,v)]})
        } else result.push({[key]:[sequence(v)]})
      }
    } else if(key==='center'||key==='series') {
      check(validText(value,128) && (key!=='center'||!/[\\/]/.test(value)),'请从右栏选择中心或序列。')
      result.push({[key]:value.trim()})
    } else if(key==='imagingType') {
      check(imagingTypes.includes(value),'请选择支持的影像模态。')
      result.push({imagingType:value})
    } else if(key==='labelEquals') {
      check(plain(value)&&Object.keys(value).length===2 && validText(value.field,128) &&
        (validText(value.value,128)||Number.isFinite(value.value)),'请给出标签列和准确取值。')
      result.push({labelEquals:{field:replaying?value.field:fieldFor(b,value.field),value:String(value.value).trim()}})
    } else if (key==='phase'||key==='split') {
      check(typeof value==='string' && Object.hasOwn(key==='phase'?phaseNames:splitNames,value),
        '请选择支持的期相条件或数据划分。')
      result.push({[key]:value})
    } else if (key==='status') {
      if (value==='all') continue
      check(typeof value==='string' && Object.hasOwn(statuses,value),'请选择有效的整组状态。')
      result.push({status:value})
    } else if (key==='issue') {
      if (value==='missing_modality' && Object.hasOwn(filter,'modality')) continue
      result.push({issue:issueFor(b,value,replaying)})
    } else if (key==='modality') {
      check(!Object.hasOwn(filter,'issue') || filter.issue==='missing_modality','序列筛选仅用于查找缺少该序列的病例。')
      result.push({modality:sequence(value)})
    } else if (key==='query') {
      check(validText(value,128),'请提供有效的研究编号。')
      result.push({query:value.trim()})
    } else if (key==='directoryLabel') {
      check(validText(value,255) && !/[\\/]/.test(value),'请提供有效的目录标签。')
      result.push({directoryLabel:value})
    } else if (key==='folderGroup') {
      check(['HGG','LGG'].includes(value),'请选择支持的来源分组。')
      // A legacy HGG/LGG shortcut and a directory-label chip can refer to
      // different levels. Merge only when they identify the very same rows.
      const sameLabel=!replaying && b.config.useDirectoryLabels && b.directories.has(value) &&
        b.data.cases.every(c=>(c.folderGroup===value)===(b.byCase.get(c.id)===value))
      result.push(sameLabel ? {directoryLabel:value} : {folderGroup:value})
    } else throw new FilterError('包含不支持的筛选条件。')
  }
  return result
}

function same(a,b) {
  const key=Object.keys(a)[0]
  if (!Object.hasOwn(b,key)) return false
  if (key==='labelEquals') return a[key].field===b[key].field && a[key].value===b[key].value
  if (key==='query') return a.query.toLowerCase()===b.query.toLowerCase()
  return Array.isArray(a[key]) ? a[key][0]===b[key][0] : a[key]===b[key]
}

const opposite=[
  ['zero_only','partial_zero','zero_byte'],['zero_only','usable_image'],['zero_only','dicom_preview'],['zero_only','dicom_review'],['zero_only','blocked_roi'],['zero_only','dicom_partial_review'],
  ['reviewed','unreviewed'],['missing_label','has_label'],['missing_label','unmatched_table'],['has_directory_label','missing_directory_label'],
  ['missing_modality','complete_modalities'],['absent_case','extra_case'],['has_mask','no_mask']
]
function conflicts(a,b) {
  if (a.center && b.center || a.labelEquals && a.labelEquals.field===b.labelEquals?.field ||
      a.phase && b.phase || a.split && b.split ||
      a.status && b.status || a.query && b.query || a.folderGroup && b.folderGroup ||
      a.directoryLabel && b.directoryLabel) return true
  if (a.issue && b.issue && opposite.some(pair=>pair.includes(a.issue) && pair.includes(b.issue))) return true
  if (a.issue==='missing_directory_label' && b.directoryLabel || b.issue==='missing_directory_label' && a.directoryLabel) return true
  if (a.issue==='no_mask' && (b.annotated||b.nonempty||b.aligned||b.paired) ||
      b.issue==='no_mask' && (a.annotated||a.nonempty||a.aligned||a.paired)) return true
  return !!(a.modality && (b.images?.[0]===a.modality || b.paired?.[0]===a.modality || b.aligned?.[0]===a.modality) ||
            b.modality && (a.images?.[0]===b.modality || a.paired?.[0]===b.modality || a.aligned?.[0]===b.modality))
}

function combine(current,added) {
  const next=[]
  for (const f of added) {
    if (next.some(g=>same(f,g))) continue
    check(!next.some(g=>conflicts(f,g)),'同一请求包含互斥条件，请分别指定。')
    next.push(f)
  }
  const filters=current.filter(f=>!next.some(g=>!same(f,g)&&conflicts(f,g)))
  for (const f of next) if (!filters.some(g=>same(f,g))) filters.push(f)
  check(filters.length<=maxConditions,'筛选条件过多，请先显示全部。')
  return filters
}

function labelFor(f,redact=false,headers=[]) {
  if(f.center)return redact?'指定中心':'中心「'+f.center+'」'
  if(f.series)return redact?'指定序列':'序列「'+f.series+'」'
  if(f.imagingType)return '模态 '+f.imagingType
  if(f.labelEquals)return redact?'指定标签值':'标签「'+f.labelEquals.field+'」等于「'+f.labelEquals.value+'」'
  if (f.phase) return phaseNames[f.phase]
  if (f.split) return splitNames[f.split]
  if (f.status) return statuses[f.status]
  if (f.issue) return issues[f.issue]
  if (f.modality) return '缺 '+f.modality+' 影像'
  if (f.folderGroup) return '来源 '+f.folderGroup
  if (f.directoryLabel) return redact && !['HGG','LGG'].includes(f.directoryLabel)
    ? '指定目录标签' : '目录标签 '+f.directoryLabel
  if (f.query) return redact ? '按编号筛选' : '编号含「'+f.query+'」'
  if (f.fields) {
    const name=knownField(f.fields[0])
    // Keep exact local headers if two real columns have the same translation.
    if (redact) return (name||'指定字段')+'已填写'
    if (name && headers.filter(h=>knownField(h)===name).length===1) return name+'已填写'
    return '「'+f.fields[0]+'」已填写'
  }
  const key=Object.keys(f)[0]
  return sequenceLabels[key](f[key][0])
}

function issueMatches(c,code,b) {
  switch (code) {
    case 'no_mask': return c.images.some(knownNiftiImage) && !c.masks.length && !c.images.some(i=>i.maskCandidate || i.roleUnknown)
    case 'mask_candidate': return c.images.some(i=>i.maskCandidate)
    case 'reviewed':return !!c.reviewedAt
    case 'unreviewed':return received(c) && !c.reviewedAt
    case 'needs_primary':return !!c.needsPrimary
    case 'manual_label':return !!c.manualFields?.length
    case 'unknown_role': return c.images.some(i=>i.roleUnknown&&!i.maskCandidate)
    case 'dicom_inventory': return c.images.some(i=>i.format==='DICOM')
    case 'sidecar': return !!c.sidecarCount
    case 'identity_conflict': return !!c.identityConflict
    case 'split_overlap': return !!c.splitOverlap
    case 'repeated_patient': return !!c.repeatedPatient
    case 'usable_image': return !!c.usableImage
    case 'verified_pair': return !!c.verifiedPair
    case 'pending_study': return !!c.phaseChecks?.pendingStudy
    case 'has_mask': return c.masks.length>0
    case 'zero_only': return onlyZero(c)
    case 'partial_zero': return has(c,'zero_byte') && !onlyZero(c)
    case 'has_directory_label': return !!b.byCase.get(c.id)
    case 'missing_directory_label': return !b.byCase.get(c.id)
    // Explicit rosters can include expected cases that have not arrived.
    // Preserve that table view separately from received-only coverage.
    case 'has_label': return labeled(c)
    case 'missing_label': return received(c) && !has(c,'unmatched_table') && !!c.tableLabels?.length && !labeled(c) &&
      (!c.labelConflicts?.length || has(c,'missing_label'))
    case 'unmatched_table': return received(c) && (has(c,'unmatched_table') || !c.tableLabels?.length)
    case 'complete_modalities': return covered(c,b.config.required)
    case 'missing_observed': return inventoryCase(c) && !covered(c,b.observed)
    case 'mask_foreground': return c.masks.some(m=>m.labels?.length)
    case 'usable_mask': return c.masks.some(m=>m.state==='ok')
    case 'dicom_preview': return c.images.some(i=>i.format==='DICOM' && i.previewable)
    case 'dicom_date_conflict': return c.images.some(i=>i.studyDateConflict)
    case 'dicom_review': return c.masks.some(m=>m.dicomTrial)
    case 'blocked_roi': return c.masks.some(blockedNumberedMask)
    case 'dicom_partial_review': return c.masks.some(m=>m.dicomTrial&&m.partialReview)
    case 'dicom_overlay': return c.masks.some(m=>m.dicomImage)
    case 'dicom_candidate': return c.images.some(i=>i.maskCandidate && i.dicomImage)
    case 'crop_candidate': return c.masks.some(m=>m.cropOffset)
    default: return has(c,code)
  }
}

// Reasons are fixed strings, including for local exports. A failed row gets
// precisely one reason on the first step that excludes it.
const reasons={
  center:'中心不符',series:'未检出所选序列',imagingType:'未检出所选影像模态',labelValue:'标签值不同',
  split:'数据划分不符',study:'不能确定属于同次检查',separate:'动静脉期分别来自不同检查',
  phase:'缺少可用的指定期相影像',role:'疑似标注，文件用途待确认',conflict:'患者编号冲突',
  issue:'不符合指定检查条件',source:'来源分组不符',directory:'目录标签不符',query:'编号不匹配',
  missing:'整组未收',unknown:'未能确定病例归属',noTable:'未匹配病例表记录',noField:'指定字段未填写',disputed:'指定字段有冲突',
  noNifti:'没有可核对的 NIfTI 资料',hasImage:'已检出该序列影像',image:'未检出该序列影像',
  unreadable:'影像无法读取',noMask:'未检出对应标注',empty:'标注无前景',invalid:'标注无法读取或校验失败',
  limit:'标注超过读取上限',geometry:'影像与标注网格不符',ambiguous:'影像与标注对应关系待确认',
  multiple:'存在多份标注',foreground:'未确认标注有前景',alignment:'未确认空间一致',pair:'未通过配对检查'
}

function seriesExclusion(c,key,m) {
  if (c.absent) return reasons.missing
  if (has(c,'unclassified')) return reasons.unknown
  const s=c.sequences[m]
  if (key==='images') return s?.images>0 ? null : reasons.image
  if (s?.[key]===true) return null
  if ((key==='paired'||key==='aligned') && !s?.images) return reasons.image
  if (!s?.annotated && !s?.masks) return reasons.noMask
  const flags=c.masks.filter(mask=>!mask.dicomImage && (mask.modality===m || c.images.some(i=>
    i.format==='NIfTI' && i.modality===m && i.path===mask.image))).map(mask=>mask.state)
  if (key==='paired' && s.masks>1) return reasons.multiple
  if (s.images===1 && s.readable===false && key!=='nonempty') return reasons.unreadable
  if (flags.includes('limit')) return reasons.limit
  if (flags.includes('invalid')) return reasons.invalid
  if (key!=='aligned' && flags.includes('empty')) return reasons.empty
  if (key==='nonempty') return reasons.foreground
  if (flags.includes('grid')) return reasons.geometry
  if (flags.some(state=>state==='ambiguous'||state==='unmatched') || s.images>1) return reasons.ambiguous
  return key==='aligned'?reasons.alignment:reasons.pair
}

function exclusion(c,f,b) {
  if (f.split) return c.split===f.split ? null : reasons.split
  if (f.phase) {
    if (c.phaseChecks?.[f.phase]) return null
    if (c.absent) return reasons.missing
    if (c.identityConflict) return reasons.conflict
    const name=f.phase.split('_')[0]
    if (name==='dual' && c.phaseChecks?.pendingStudy) return reasons.study
    if (name==='dual' && c.phaseChecks?.separateStudies) return reasons.separate
    if (!c.phaseChecks?.[name]) return reasons.phase
    if (c.images.some(i=>i.maskCandidate && (name==='dual'||i.phase===name))) return reasons.role
    return reasons.pair
  }
  if (f.status) {
    const s=status(c)
    return s===f.status ? null : statuses[s]
  }
  if (f.issue) return issueMatches(c,f.issue,b) ? null : reasons.issue
  if(f.center)return c.center===f.center?null:reasons.center
  if(f.imagingType)return c.images.some(i=>imagingType(i)===f.imagingType)?null:reasons.imagingType
  if(f.series)return c.images.some(i=>seriesName(i)===f.series)?null:reasons.series
  if(f.labelEquals) {
    const {field,value}=f.labelEquals,j=b.data.labelFields.indexOf(field)
    if(c.labelConflicts?.includes(field))return reasons.disputed
    if(!c.tableLabels)return reasons.noTable
    if(!c.tableLabels[j] || c.tableValues?.[j]==null)return reasons.noField
    return String(c.tableValues[j])===value?null:reasons.labelValue
  }
  if (f.query) return [c.id,c.patientId].some(id=>id?.toLowerCase().includes(f.query.toLowerCase())) ? null : reasons.query
  if (f.folderGroup) return c.folderGroup===f.folderGroup ? null : reasons.source
  if (f.directoryLabel) return b.byCase.get(c.id)===f.directoryLabel ? null : reasons.directory
  if (f.fields) {
    if(c.labelConflicts?.includes(f.fields[0]))return reasons.disputed
    const present=c.tableLabels?.[b.data.labelFields.indexOf(f.fields[0])]
    return present===true ? null : present===false ? reasons.noField : reasons.noTable
  }
  if (f.modality) {
    if (c.absent) return reasons.missing
    const images=c.images.filter(knownNiftiImage)
    if (!images.length && !c.masks.length) return reasons.noNifti
    return images.some(i=>i.modality===f.modality) ? reasons.hasImage : null
  }
  const key=Object.keys(f)[0]
  return seriesExclusion(c,key,f[key][0])
}

function evaluate(b,filters) {
  let rows=b.data.cases
  const steps=filters.map(f=>{
    const before=rows.length, removed=[], counts=new Map()
    rows=rows.filter(c=>{
      const reason=exclusion(c,f,b)
      if (reason===null) return true
      counts.set(reason,(counts.get(reason)||0)+1)
      removed.push({id:c.id,reason})
      return false
    })
    const reasons=Array.from(counts,([reason,count])=>({reason,count})).sort((a,b)=>b.count-a.count)
    return {label:labelFor(f,false,b.data.labelFields),before,remaining:rows.length,excluded:removed.length,reasons,removed}
  })
  return {rows,filters,steps}
}

function restoredConditions(b,filters) {
  check(Array.isArray(filters) && filters.length<=maxConditions)
  const items=filters.flatMap(f=>conditions(b,f,true))
  check(items.length<=maxConditions,'筛选条件过多，请先显示全部。')
  return items
}

function restore(b,filters) {
  return combine([],validateDependencies(b,restoredConditions(b,filters)))
}

export function replayFilters(b,filters) {
  return evaluate(b,restore(b,filters))
}

// Use only when checks or layout have changed. A normal, explicit request
// must instead report a missing prerequisite and leave the old view intact.
export function reconcileFilters(b,filters) {
  const kept=[],invalidatedFilters=[]
  for (const f of restoredConditions(b,filters)) {
    const reason=unavailableReason(b,f)
    if (reason) invalidatedFilters.push({label:labelFor(f,false,f.fields),reason})
    else kept.push(f)
  }
  return {...evaluate(b,combine([],kept)),invalidatedFilters}
}

export function applyFilters(b,request={}) {
  check(plain(request) && Object.keys(request).every(k=>['filter','refine','action','index'].includes(k)),
    '不支持该筛选操作。')
  const {filter={},refine=false,action,index}=request
  check(typeof refine==='boolean')
  const operation=action===undefined ? (refine?'add':'replace') : action
  check(['add','replace','clear','remove'].includes(operation),'不支持该筛选操作。')
  const items=validateDependencies(b,conditions(b,filter))
  if (index!==undefined) {
    check(operation==='remove' && !Object.keys(filter).length && Number.isSafeInteger(index) &&
      index>=0 && index<b.filters.length,'请选择要移除的一项现有条件。')
    return replayFilters(b,b.filters.filter((_,i)=>i!==index))
  }
  if (operation==='clear') check(!items.length,'清空筛选时不能同时指定其他条件。')
  if (!items.length) {
    check(operation!=='remove' && action!=='add','请指定要添加或移除的筛选条件。')
    return evaluate(b,[])
  }
  if (operation==='replace') return evaluate(b,combine([],items))
  const current=restore(b,b.filters)
  if (operation==='remove') {
    check(items.every(f=>current.some(g=>same(f,g))),'未找到要移除的筛选条件。')
    return evaluate(b,current.filter(f=>!items.some(g=>same(f,g))))
  }
  return evaluate(b,combine(current,items))
}

const publicLabels=new Set([
  ...Object.values(splitNames),...Object.values(phaseNames),
  '指定中心','指定序列','指定标签值',...imagingTypes.map(name=>'模态 '+name),
  ...Object.values(statuses),...Object.values(issues),'指定目录标签','按编号筛选','指定字段已填写',
  ...Object.values(fieldNames).map(name=>name+'已填写'),
  ...['HGG','LGG'].flatMap(group=>['来源 '+group,'目录标签 '+group]),
  ...sequences.flatMap(m=>['缺 '+m+' 影像',...Object.values(sequenceLabels).map(label=>label(m))])
])
const publicReasons=new Set([...Object.values(statuses),...Object.values(reasons)])
const invalidationReasons=new Set(Object.values(unavailable))
const count=value=>Number.isSafeInteger(value) && value>=0

export function sanitizeInvalidations(items) {
  const valid=ok=>check(ok,'筛选条件变更记录不可用，请在右栏核对。')
  valid(Array.isArray(items) && items.length<=maxConditions)
  const result=[]
  for (const item of items) {
    valid(plain(item))
    const {label,reason}=item
    valid(publicLabels.has(label) && invalidationReasons.has(reason))
    result.push({label,reason})
  }
  return result
}

export function publicInvalidations(b) {
  return sanitizeInvalidations((b.invalidatedFilters??[]).map(({label,reason})=>{
    if(label.startsWith('中心「'))label='指定中心'
    if(label.startsWith('序列「'))label='指定序列'
    if(label.startsWith('标签「'))label='指定标签值'
    if (label.startsWith('目录标签 ') && !publicLabels.has(label)) label='指定目录标签'
    if (label.startsWith('「') && label.endsWith('」已填写')) label='指定字段已填写'
    return {label,reason}
  }))
}

// Validate again at the agent boundary, including programmatic tool callers.
// No pass-through spread of local rows, labels, column names or filters.
export function sanitizeSteps(steps,{total,shown}={}) {
  const valid=ok=>check(ok,'筛选统计不可用，请在右栏重新核对。')
  valid((total===undefined || count(total)) && (shown===undefined || count(shown)))
  valid(Array.isArray(steps) && steps.length<=maxConditions)
  let previous=total
  const result=[]
  for (const step of steps) {
    valid(plain(step))
    const {label,before,remaining,excluded,reasons}=step
    valid(publicLabels.has(label) && count(before) && count(remaining) && count(excluded) &&
      before-remaining===excluded && (previous===undefined || previous===before) &&
      Array.isArray(reasons) && reasons.length<=publicReasons.size)
    const entries=[],seen=new Set()
    let sum=0
    for (const r of reasons) {
      valid(plain(r) && publicReasons.has(r.reason) && !seen.has(r.reason) && count(r.count) && r.count>0)
      seen.add(r.reason)
      entries.push({reason:r.reason,count:r.count})
      sum+=r.count
    }
    valid(sum===excluded)
    result.push({label,before,remaining,excluded,reasons:entries})
    previous=remaining
  }
  if (shown!==undefined && previous!==undefined) valid(previous===shown)
  return result
}

export function publicSteps(b) {
  const steps=b.steps??[]
  check(steps.length===b.filters.length,'筛选记录已改变，请重新筛选。')
  return sanitizeSteps(steps.map((step,i)=>({...step,label:labelFor(b.filters[i],true)})),
    {total:b.data.cases.length,shown:b.rows.length})
}
