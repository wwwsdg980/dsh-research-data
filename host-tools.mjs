import {lstat, realpath} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {dicomModalities,maskCategories} from './catalog.mjs'
import {DatasetError} from './management/sources.mjs'
import {datasetParameters,datasetAction,datasetFields} from './management/agent.mjs'
import {FilterError,fieldLabels,sanitizeSteps,sanitizeInvalidations} from './filter-workflow.mjs'
import {LayoutError,publicProfile,profileSchema,sequences as modalities,publicCorrections,correctionsSchema} from './layout-plan.mjs'
import {acquisitionPhases,maskConcepts,candidateKinds} from './layout-profile.mjs'
import {centerFields,clinicalFields} from './management/overview.mjs'
import {phaseNames,splitNames,researchFields,sidecarFields,imagingTypes} from './research-checks.mjs'

export const toolInject = ['tools', 'workingDirectory', 'workspaceRegistry']
const demo = fileURLToPath(new URL('./demo-data', import.meta.url))
const issues = ['reviewed','unreviewed','needs_primary','manual_label','clinical_changed','label_conflict','missing_modality', 'missing_mask', 'absent_case', 'extra_case', 'no_mask',
  'empty_mask', 'invalid_mask', 'invalid_image', 'invalid_dicom', 'zero_byte', 'zero_only', 'partial_zero', 'volume_limit', 'grid_mismatch',
  'unmatched_mask', 'ambiguous_mask', 'multiple_images', 'multiple_masks',
  'unknown_modality', 'unclassified', 'dicom_inventory', 'dicom_overlay', 'dicom_candidate', 'dicom_review', 'blocked_roi', 'dicom_partial_review', 'dicom_preview', 'dicom_date_conflict', 'missing_label', 'has_label', 'has_mask',
  'complete_modalities','mask_foreground','usable_mask','missing_observed','duplicate_source_id','crop_candidate',
  'has_directory_label','missing_directory_label','mask_candidate','unknown_role','identity_conflict','sidecar','split_overlap','unmatched_table',
  'usable_image','verified_pair','repeated_patient','pending_study']
const folderGroups = ['HGG', 'LGG']
const statuses = ['all', 'pass', 'miss', 'review']
const unsafeText = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/
const device = /^(?:con|aux|nul|prn|com[1-9]|lpt[1-9])(?:\.|$)/i
const windows = process.platform === 'win32'

class RequestError extends Error {}
class AccessDenied extends RequestError {}
function check(ok, message) {
  if (!ok) throw new RequestError(message)
}
export function publicError(err, fallback) {
  // Only these validation errors are authored using fixed local messages.
  return err instanceof RequestError || err instanceof LayoutError || err instanceof FilterError || err instanceof DatasetError
    ? err.message : fallback
}
export function localSession(ctx, agent, signal) {
  signal.throwIfAborted()
  const session = agent?.session
  check(typeof session?.id === 'string' && session.id && session.header?.origin !== 'subagent',
    '请在当前 DSH 主会话使用「影像数据集盘点」。')
  check(!ctx.workingDirectory.host?.(session), '「影像数据集盘点」只支持本机工作区。')
  return session
}
function inside(base, target) {
  if (!base || !path.isAbsolute(base) || path.resolve(base) === path.parse(base).root) return false
  const rel = path.relative(base, target)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}
function validatePath(input) {
  check(typeof input === 'string' && input.trim() && input.trim() === input &&
    input.length <= 4096 && !unsafeText.test(input), '请提供一个明确的本机目录。')
  const drive = windows && /^[a-z]:[\\/]/i.test(input)
  const parts = (drive ? input.slice(2) : input).split(/[\\/]/)
  check(!/^[\\/]{2}/.test(input) && (!windows || !path.isAbsolute(input) || drive) &&
    !parts.some(p => p.includes(':') || p === '..' || (windows && (device.test(p) || (p !== '.' && /[. ]$/.test(p))))),
    '请使用本机目录，不能包含上级目录、网络路径或设备路径。')
}
async function verifyDirectory(target, signal) {
  // Check every component before realpath so a link never silently widens a grant.
  const root = path.parse(target).root
  let current = root
  for (const part of target.slice(root.length).split(path.sep)) {
    signal.throwIfAborted()
    current = path.join(current, part)
    const entry = await lstat(current)
    check(entry.isDirectory() && !entry.isSymbolicLink(), '仅支持真实目录，请勿使用文件、链接或联接点。')
  }
  const actual = await realpath(target)
  check(path.relative(target, actual) === '', '目录指向发生变化，请重新选择。')
  signal.throwIfAborted()
  return actual
}

// Only DSH can confer an existing full-access grant. "never" on its own is
// a refusal to prompt, and an explicit rejection is always final.
function fullLocalAccess(ctx,session) {
  try {
    const policy=ctx.get('permissionPresets')
    const name=policy?.current(session)
    if (name !== 'danger-full-access') return false
    const preset=policy.resolve(name)
    return preset.sandbox === name && preset.approval === 'never' &&
      ctx.get('sandboxPolicy')?.resolve({session})?.mode === name &&
      ctx.get('approval')?.effectivePolicy(session) === 'never'
  } catch {
    return false
  }
}

// Outside the workspace, only an explicit local absolute path can use the
// active session's full grant. Other tool calls still require a one-time grant.
export async function resolveRoot(ctx, agent, input, signal, exec) {
  const session = localSession(ctx, agent, signal)
  validatePath(input)
  const cwd = ctx.workingDirectory.get(session)
  const absolute = path.isAbsolute(input)
  check(absolute || input === 'demo' || (cwd && path.isAbsolute(cwd)), '当前会话没有可用的本机目录。')
  const target = input === 'demo' ? demo : absolute ? path.resolve(input) : path.resolve(cwd, input)
  validatePath(target)
  check(target !== path.parse(target).root, '请选择具体的数据目录，不能扫描磁盘根目录。')
  const granted = path.relative(demo, target) === '' || inside(cwd, target) ||
    ctx.workspaceRegistry.list().some(w => w.sessionIds?.includes(session.id) && inside(w.path, target))
  if (!granted && !(absolute && fullLocalAccess(ctx,session))) {
    const denied = '未获该目录的单次只读授权，未生成新清单。请立即停止，告知用户可在目标目录的工作区中重新发起。'
    check(absolute && exec?.agent === agent && ['inspect_imaging_data','probe_imaging_layout','manage_imaging_dataset'].includes(exec.name) &&
      typeof exec.callId === 'string' && exec.callId, denied)
    let answer
    try {
      const approval = ctx.get('approval')
      answer = await approval?.request({
        agent, toolName: exec.name, callId: exec.callId, signal,
        reason: '允许本次只读检查以下工作区外目录及其子目录的影像、标注和指定的名单吗？\n' +
          target + '\n不修改原件。' + (exec.name==='probe_imaging_layout'?
            '授权包含本次结构探查和一次同目录整理。工具只返回匿名结构模板和汇总。':'工具只向模型返回汇总数量。')
      })
    } catch {
      signal.throwIfAborted()
    }
    if(answer!=='allowed-once')throw new AccessDenied(denied)
  }
  try {
    return await verifyDirectory(target, signal)
  } catch (err) {
    signal.throwIfAborted()
    if (err instanceof RequestError) throw err
    throw new RequestError('无法访问指定目录，请确认目录存在且有读取权限。')
  }
}

const scanParams = {
  path: {type:'string', description:'用户指定的本机目录，绝对路径或当前工作区相对路径。内置合成示例用 demo。'},
  required: {type:'array', items:{type:'string', enum:modalities}, description:'用户明确要求的 NIfTI 序列。仅盘点时省略。'},
  maskFor: {type:'string', enum:modalities, description:'用户明确要求核对标注的目标序列，必须在 required 中。'},
  manifest: {type:'string', description:'用户指定的目录第一层的名单文件名，限 CSV 或 XLSX。'},
  labelColumn: {type:'string', description:'名单中用户指定的标签列名。必须同时给出 manifest，不推测标签含义。'}
}
const sequences = description => ({type:'array',minItems:1,uniqueItems:true,items:{type:'string',enum:modalities},description})
const filterParams = {
  center:{type:'string',description:'只用用户明确提供的中心目录名精确筛选。没有名称时不猜。'},
  series:{type:'string',description:'按用户给出的 DICOM 序列描述或 NIfTI 序列名精确筛选。'},
  imagingType:{type:'string',enum:imagingTypes,description:'跨格式看模态。如 CT 或 MR，含由已知 NIfTI 序列推定的模态，不能替代可用性检查。'},
  labelEquals:{type:'object',additionalProperties:false,required:['field','value'],properties:{
    field:{type:'string',maxLength:128},value:{type:'string',maxLength:128}},
    description:'按用户明确说的病例字段与值精确筛选，如 {"field":"label","value":"0"}。包括本地人工修订，不能推断 0/1 的含义。'},
  phase:{type:'string',enum:Object.keys(phaseNames),description:'采集期相。dual 要求同次检查动静脉期均有底图，dual_paired 还需各自有效配对。arterial 或 venous 单期，可加 _paired。新值替换上个期相条件，保留其他条件。'},
  split:{type:'string',enum:Object.keys(splitNames),description:'选择训练集 train、验证集 validation 或测试集 test。与目录分组 directoryLabel 分开。'},
  action:{type:'string',enum:['add','replace','remove','clear'],description:'默认 add 保留已有条件并追加，互斥项自动替换。replace 从整批重新筛选。remove 指定要移除的条件或 index。clear 恢复全部。'},
  index:{type:'integer',minimum:0,maximum:23,description:'仅用于 remove。按最新 steps 的数组下标删除，第一项为 0。不能同时传条件。'},
  directoryLabel:{type:'string',description:'按本批的病例目录标签精确筛选，可与 paired 组合。仅传用户提到的标签，例如 HGG，不猜测编码。'},
  images:sequences('要求检出指定的每种 NIfTI 序列。无需有标注。'),
  annotated:sequences('要求指定序列有标注。不能据此判断标注非空、空间一致或有效配对。'),
  nonempty:sequences('要求指定序列的标注含非零前景。'),
  aligned:sequences('要求指定序列与标注的空间网格一致。'),
  paired:sequences('每个指定序列均有明确对应、非空且网格一致的配对候选，包含人工指定后通过复查的配对。'),
  fields:{type:'array',minItems:1,maxItems:24,uniqueItems:true,items:{type:'string',minLength:1,maxLength:128},
    description:'要求已核对病例表中的各字段有填写值，例如 ["结局"] 或 ["outcome"]。按值比较用 labelEquals。'},
  status: {type:'string', enum:statuses, description:'全部、未见异常、有缺项、待复核对应 all、pass、miss、review。'},
  folderGroup: {type:'string', enum:folderGroups, description:'按上级目录来源筛选，可叠加其他条件。不能据此判定病理分级。'},
  issue: {type:'string', enum:issues, description:'zero_byte 含零字节文件，zero_only 全为空，partial_zero 只查部分为空的组，usable_image 有核对通过的底图。empty_mask 标注无前景，invalid_dicom 序列头异常，dicom_inventory 有可清点的 DICOM 序列，dicom_overlay 有几何匹配的 DICOM 和 Mask，dicom_preview 可阅片，dicom_date_conflict 检查日期冲突，dicom_review 能试叠加但不计入配对，dicom_partial_review 其中序列不完整、仅可核对可读原层，blocked_roi 存在无法叠加的已识别编号标注。has_mask 有标注，no_mask 有影像但无任何标注，missing_mask 缺指定标注，absent_case 名单中整例未收。has_label 和 missing_label 优先查病例表，未指定表格列时查目录标签。has_directory_label、missing_directory_label 专查目录标签。'},
  modality: {type:'string', enum:modalities, description:'筛选缺少该必需序列的病例，仅与 missing_modality 搭配。'},
  query: {type:'string', description:'用户已明确给出的研究编号或编号片段。'},
  refine: {type:'boolean', description:'兼容旧调用，true 追加，false 从整批替换。优先使用 action。'}
}
const writeFilterParams = {...filterParams,
  applySimulation:{type:'boolean',description:'仅在后续用户明确要求应用最近试算时单独传 true。不能同时传其他参数。'}}
function validateArgs(args, params) {
  check(args && typeof args === 'object' && !Array.isArray(args) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(args)), '参数应为 JSON 对象。')
  for (const [key, value] of Object.entries(args)) {
    check(Object.hasOwn(params, key), '包含不支持的参数。')
    const spec = params[key]
    if(key==='labelEquals') {
      check(value && typeof value==='object' && !Array.isArray(value) &&
        Object.keys(value).length===2 && Object.hasOwn(value,'field') && Object.hasOwn(value,'value') &&
        [value.field,value.value].every(v=>typeof v==='string' && v.trim() && v.length<=128 && !unsafeText.test(v)),
        '请提供准确的病例标签字段名和取值。')
      continue
    }
    if (key==='splitOrder') {
      check(Array.isArray(value) && value.length>=2 && value.length<=3 && new Set(value).size===value.length &&
        value.every(v=>typeof v==='string' && Object.hasOwn(splitNames,v)),'请按右栏顺序分别指定数据划分。')
      continue
    }
    if (['phaseRules','roleRules','aliases','maskCodes'].includes(key)) {
      check(Array.isArray(value)&&value.length<=24,'词码列表无效。')
      continue
    }
    if (key==='roiCodes') {
      check(Array.isArray(value) && value.length>0 && value.length<=24 &&
        value.every(v=>typeof v==='string' && /^[a-z]\d{1,2}$/i.test(v)) &&
        new Set(value.map(v=>v.toUpperCase())).size===value.length,'请只提供本轮提到的标注编号前缀，不要重复。')
      continue
    }
    if (key==='fields') {
      check(Array.isArray(value) && value.length>0 && value.length<=24 &&
        value.every(v=>typeof v==='string' && v.trim() && v===v.trim() && v.length<=128 && !unsafeText.test(v)) &&
        new Set(value.map(v=>v.toLowerCase())).size===value.length,'请提供不重复的病例表字段名。')
      continue
    }
    const valid = spec.type === 'array'
      ? Array.isArray(value) && value.length >= (spec.minItems??0) && value.length <= modalities.length && value.every(v => modalities.includes(v)) &&
        new Set(value).size === value.length
      : spec.type==='integer' ? Number.isInteger(value)&&value>=spec.minimum&&value<=spec.maximum
      : typeof value === spec.type && (!spec.enum || spec.enum.includes(value))
    check(valid, '请核对 ' + key + ' 的类型或可选值。')
  }
}
function scanRules(args, inherit=false) {
  if (args.path === 'demo' && Object.keys(args).length === 1) {
    return {required:['T1','T2'], maskFor:'T2', manifest:'expected.csv', labelColumn:''}
  }
  const {required = [], maskFor = '', manifest = '', labelColumn = ''} = args
  check(!maskFor || (inherit && !required.length) || required.includes(maskFor), '请在必需序列中包含指定的标注目标。')
  check(!manifest || (manifest.length < 170 && !unsafeText.test(manifest) && !(windows && device.test(manifest)) &&
    /^[^/\\:<>|"?*]+\.(csv|xlsx)$/i.test(manifest) && manifest.trim() === manifest),
    '名单应为数据目录第一层的 CSV 或 XLSX 文件名。')
  check(!labelColumn || ((inherit || manifest) && labelColumn.trim() === labelColumn &&
    labelColumn.length <= 128 && !unsafeText.test(labelColumn)),
    '检查标签列时，请同时指定名单文件和有效的列名。')
  const rules={required,maskFor,manifest,labelColumn}
  if (!inherit) return rules
  // Some providers fill omitted options with empty strings or arrays. Only
  // an explicit clear removes requirements. The catalog validates the merged
  // rules against the dataset that owns the layout handle.
  if (args.clearRequirements) {
    check(!required.length && !maskFor,'清除课题要求时请不要同时设置必需序列或标注目标。')
  }
  check(!args.clearMaskFor || !maskFor,'取消标注目标时请不要同时指定标注目标。')
  return {...Object.fromEntries(Object.entries(rules).filter(([,v])=>v.length)),
    ...(args.clearMaskFor ? {clearMaskFor:true} : {}),
    ...(args.clearRequirements ? {clearRequirements:true} : {})}
}
// Both the native tool and local shortcuts use the same action semantics.
export function filterRules(args,params=filterParams) {
  validateArgs(args,params)
  const {action,refine,index,applySimulation,...filter} = args
  if(applySimulation){
    check(Object.keys(args).length===1,'应用试算时请勿同时指定其他筛选条件。')
    return {applySimulation:true}
  }
  check(action===undefined || refine===undefined || action===(refine?'add':'replace'),
    '筛选操作不一致，请只指定 action。')
  const requestedAll=filter.status==='all'
  if (requestedAll) delete filter.status
  const hasConditions=Object.keys(filter).length>0
  if (action==='clear'||(requestedAll && !hasConditions && !action)) {
    check(!hasConditions && index===undefined,'恢复全部时请不要同时指定条件或序号。')
    return {action:'clear',filter:{}}
  }
  const op=action??(refine===false?'replace':'add')
  if (index!==undefined) {
    check(op==='remove' && !hasConditions && !requestedAll,'仅可用 index 单独指定要删除的条件。')
    return {action:op,index,filter:{}}
  }
  check(hasConditions,'请指定筛选条件。查看当前条件用 describe_imaging_data，恢复全部用 action=clear。')
  if (filter.directoryLabel!==undefined) check(filter.directoryLabel.trim() && filter.directoryLabel.length<=255 &&
    !unsafeText.test(filter.directoryLabel) && !/[\\/]/.test(filter.directoryLabel),'请提供目录标签名。')
  if (filter.modality) {
    check(!filter.issue || filter.issue === 'missing_modality', '序列筛选仅用于查找缺少该序列的病例。')
    filter.issue = 'missing_modality'
  }
  if (filter.query !== undefined) {
    check(filter.query.trim() && filter.query.length <= 128 && !unsafeText.test(filter.query),
      '请提供有效的研究编号。')
    filter.query = filter.query.trim()
  }
  return {action:op,filter,...(refine===undefined?{}:{refine})}
}

// Literal selectors may only refer to user text. Programmatic callers are
// also checked against the one-time, session-local layout by compileLayout.
// Only the user's statement about this prefix may change its meaning.
// A different prefix's explanation or a question elsewhere is not evidence.
function confirmedRoiPrefix(text,word) {
  if(typeof word!=='string'||!/^[a-z]\d{1,2}$/i.test(word))return false
  const code=word.toLowerCase()
  const clauses=text.normalize('NFKC').toLowerCase()
    .replace(/([a-z]\d{1,2})\s*,\s*(?=[a-z]\d{1,2}(?![a-z0-9]))/g,'$1、')
    .split(/(?<=[?。;!\n])|,(?=\s*(?:[a-z]\d|不是\s*[a-z]\d))/)
    .filter(s=>s.match(/[a-z0-9]+/g)?.includes(code))
    .map(s=>s.replace(/(?:不是|并非|非)\s*(?:患者|病人|病例|病历)(?:编?号|id)?/g,''))
  return clauses.some(s=>/标注|病灶|掩膜|分割|勾画|mask|roi/.test(s)&&/编号|编码|序号|前缀|代码|id\b/.test(s)) &&
    !clauses.some(s=>/不确定|是否|可能是|暂不确认|先别|不要把|不是|并非|[?]|(?:患者|病人|病例|病历)\s*(?:编?号|id)/.test(s))
}

function checkScope(args,turn) {
  const text=turn?.text?.replace(turn.target??'','')
  const roles=args.roleRules??[]
  for(const r of roles)if(r?.role==='roi_code')
    check(confirmedRoiPrefix(text??'',r.word),'请先让用户明确说明具体的标注编号前缀，不能根据文件名猜测。')
  if(!text)return
  for(const r of [...roles,...(args.phaseRules??[])]) {
    for (const literal of [r?.word,r?.folder]) if(literal!==undefined)
      check(typeof literal==='string' && text.toLowerCase().includes(literal.toLowerCase()),'请只使用本轮用户明确写出的目录名或文件名词，或用本次摘要中的唯一候选。')
  }
  // An inventory request alone is not consent to resolve pending roles.
  if(!args.maskCodes?.length && !roles.some(r=>r?.role!=='auto'))return
  check(/标注|病灶|掩膜|分割|勾画|底图|原图|影像用途|作[为]?影像|确认|算作|当成|就是|是的|同意|mask|\broi\b/i.test(text),
    '尚未确认文件用途。请先保留候选，核实后再指定。')
  const phaseHints={arterial:/动脉|arterial/i,venous:/(?<!门)静脉|venous/i,plain:/平扫|plain/i,
    portal:/门脉|门静脉|portal/i,delayed:/延迟|delayed/i}
  const mentioned=Object.keys(phaseHints).filter(k=>phaseHints[k].test(text))
  const negative=text.split(/[，。；,;！!]/).filter(s=>/不要|不用|暂不|先不|别动|不确认|保持待/.test(s))
  const allowed=mentioned.filter(k=>!negative.some(s=>phaseHints[k].test(s)))
  if(mentioned.length || /仅|只(?!读)|限于|范围/.test(text))
    check(!args.maskCodes?.length && roles.every(r=>r?.role==='auto' || (mentioned.length ?
      allowed.some(k=>r?.phase===k || (!r?.phase && phaseHints[k].test(r?.folder??''))) : r?.folder || r?.phase)),
      '请用 roleRules 指定用户确认的期相或目录范围，不能扩大到整批。范围不明时请先询问。')
}

const counts = ['total', 'shown', 'pass', 'miss', 'review']
const optionalCounts = [...clinicalFields,...datasetFields,...researchFields,...sidecarFields,'files', 'received', 'completeModalities', 'unclassified', 'images','directoryLabels','directoryClasses','manualCount',
  'dicomSeries','dicomFiles','dicomCases','emptyDicom','emptyNifti','zeroByteCases','zeroOnlyCases','invalidDicom','invalidDicomCases',
  'dicomPreviewableSeries','dicomOverlayMasks','dicomOverlayCases','overLimitMasks','overLimitImages','overLimitCases',
  'dicomCandidateOverlays','dicomCandidateGroups','dicomReviewMasks','dicomReviewGroups','dicomDateReviewMasks',
  'blockedRoiMasks','blockedRoiGroups','partialReviewMasks','partialReviewGroups',
  'partialMarkedLayers','partialVisibleLayers','partialHiddenMasks',
  'dicomPreviewableGroups','dicomDateConflictGroups','roiCodeMasks','streamedMasks',
  'masks', 'maskCases', 'usableMaskCases', 'labelCases', 'inventoryGroups', 'imageErrors',
  'tableMatched','tableUnmatched','tableFilled','tableBlank','tableConflicts','pendingLevel','branchesPerCase',
  'maskErrors', 'emptyMasks', 'gridMismatch', 'unmatchedMask', 'unknownSeries', 'completeObserved',
  'duplicateGroups', 'usableMasks', 'gridFailures', 'unmatchedFiles','shapeFailures','coordinateFailures','cropCandidates','cropGroups']
const countFields = keys => Object.fromEntries(keys.map(k => [k, {type:'integer'}]))
const countMapSchema = keys => ({type:'object', additionalProperties:false, properties:countFields(keys)})
const records = properties => ({type:'array',items:{type:'object',additionalProperties:false,required:Object.keys(properties),properties}})
const checkSchema={type:'object',additionalProperties:false,required:['state','missing'],properties:{
  state:{type:'string',enum:['unset','complete','missing']},missing:{oneOf:[{type:'integer'},{type:'null'}]}}}
const changeStates=['none','unchanged','resultsPreview','filesPreview']
const schema = {
  type:'object', additionalProperties:false, required:counts,
  properties:{
    ...countFields([...counts, ...optionalCounts]),
    centerCounts:records(countFields(centerFields)),imagingTypeCounts:countMapSchema(imagingTypes),
    changeState:{type:'string',enum:changeStates},
    cohortCounts:records({...countFields(['position','shown','projected']),blocked:{type:'boolean'},projectedBlocked:{type:'boolean'}}),
    maskCheckCounts:countMapSchema(maskCategories),fieldCoverage:countMapSchema(fieldLabels),
    receivedFieldCoverage:countMapSchema(fieldLabels),corrections:correctionsSchema,canUndoCorrection:{type:'boolean'},
    phaseFiles:{type:'object',additionalProperties:false,properties:Object.fromEntries(
      acquisitionPhases.map(phase=>[phase,countMapSchema(['images','candidates','masks'])]))},
    tableLabels:{oneOf:[{type:'integer'}, {type:'null'}]},
    dicomModalities:countMapSchema(dicomModalities),candidateKinds:countMapSchema(candidateKinds),
    modalityCounts:countMapSchema(modalities),
    pairedCounts:countMapSchema(modalities),
    batch:{type:'object',additionalProperties:false,required:['pass','miss','review','pairedCounts'],
      properties:{...countFields(['pass','miss','review']),pairedCounts:countMapSchema(modalities)}},
    folderCounts:countMapSchema(folderGroups),
    sequenceByFolder:{type:'object', additionalProperties:false, properties:
      Object.fromEntries(folderGroups.map(group => [group, countMapSchema(modalities)]))},
    steps:records({label:{type:'string'},...countFields(['before','remaining','excluded']),
      reasons:records({reason:{type:'string'},count:{type:'integer'}})}),
    invalidatedFilters:records({label:{type:'string'},reason:{type:'string'}}),
    requirementChecks:{type:'object',additionalProperties:false,required:['required','maskFor'],
      properties:{required:checkSchema,maskFor:checkSchema}},
    lastReview:{type:'object',additionalProperties:false,required:['action','included'],
      properties:{action:{type:'string',enum:['confirm','undo']},included:{type:'boolean'}}},
    hasManifest:{type:'boolean'}, hasRequirements:{type:'boolean'}, hasDirectoryLabels:{type:'boolean'},
    exportRequested:{type:'boolean'},reviewReset:{type:'boolean'}
  }
}
const simulationSchema={...schema,required:[...counts,'steps','simulation','currentShown'],
  properties:{...schema.properties,simulation:{type:'boolean',enum:[true]},currentShown:{type:'integer'}}}
const roiFields=['position','groups','masks','overlay','trial','partial','hidden','blocked']
const describeSchema={...schema,properties:{...schema.properties,
  roiCodeCounts:records({...countFields(roiFields),confirmed:{type:'boolean'}}),
  pendingSimulation:{oneOf:[{type:'null'},
  {type:'object',additionalProperties:false,required:['shown','steps'],
    properties:{shown:{type:'integer'},steps:schema.properties.steps}}]}}}
function count(value) {
  check(Number.isSafeInteger(value) && value >= 0, '检查统计不可用，请在右侧面板重试。')
  return value
}
function countMap(source, allowed, read = count) {
  check(source && typeof source === 'object' && !Array.isArray(source), '检查统计不可用，请在右侧面板重试。')
  return Object.fromEntries(allowed.filter(key => Object.hasOwn(source, key))
    .map(key => [key, read(source[key])]))
}
// The canonical tool value can also reach programmatic callers. Whitelist
// aggregate fields here, before rendering, not just in the chat display.
function summary(result,{simulation=false,includeSimulation=false,prefixCount=0}={}) {
  const output = Object.fromEntries(counts.map(k => [k, count(result[k])]))
  for (const key of optionalCounts) {
    if (Object.hasOwn(result, key)) output[key] = count(result[key])
  }
  for (const key of ['hasManifest', 'hasRequirements', 'hasDirectoryLabels','exportRequested','reviewReset','canUndoCorrection']) {
    if (typeof result[key] === 'boolean') output[key] = result[key]
  }
  if(prefixCount){
    const fail='编号标注统计不可用，请在右栏核对。'
    check(Array.isArray(result.roiCodeCounts) && result.roiCodeCounts.length===prefixCount,fail)
    output.roiCodeCounts=result.roiCodeCounts.map((item,i)=>{
      const r=countMap(item,roiFields)
      check(Object.keys(r).length===roiFields.length && r.position===i+1 && typeof item.confirmed==='boolean' &&
        r.groups<=output.shown && r.groups<=r.masks && !!r.groups===!!r.masks && (item.confirmed||!r.masks) &&
        r.hidden<=r.partial && r.partial<=r.trial && r.overlay+r.trial+r.blocked===r.masks,fail)
      return {...r,confirmed:item.confirmed}
    })
    check(output.roiCodeCounts.reduce((n,r)=>n+r.masks,0)<=output.roiCodeMasks,fail)
  }
  if(result.imagingTypeCounts)output.imagingTypeCounts=countMap(result.imagingTypeCounts,imagingTypes)
  if(result.centerCounts){
    check(Array.isArray(result.centerCounts) && result.centerCounts.length<=50,'中心统计不可用。')
    output.centerCounts=result.centerCounts.map(item=>{
      const row=countMap(item,centerFields)
      check(Object.keys(row).length===centerFields.length && row.position>0 && row.groups<=output.shown,'无法核实中心统计。')
      return row
    })
    check(output.centerCounts.reduce((n,c)=>n+c.groups,0)<=output.shown,'中心统计不可用。')
  }
  if(Object.hasOwn(result,'changeState')){
    check(changeStates.includes(result.changeState),'来源更新状态不可用。')
    output.changeState=result.changeState
  }
  if(result.cohortCounts){
    check(Array.isArray(result.cohortCounts) && result.cohortCounts.length<=50,'请在右栏核对队列。')
    output.cohortCounts=result.cohortCounts.map(({position,shown,projected,blocked,projectedBlocked},i)=>{
      check(position===i+1 && shown<=output.total && typeof blocked==='boolean' && typeof projectedBlocked==='boolean','无法核实队列计数。')
      return {position,shown:count(shown),projected:count(projected),blocked,projectedBlocked}
    })
  }
  if (Object.hasOwn(result,'maskCheckCounts')) {
    output.maskCheckCounts=countMap(result.maskCheckCounts,maskCategories)
    check(Object.values(output.maskCheckCounts).reduce((n,v)=>n+v,0)===output.masks,'标注统计不可用，请核对清单。')
  }
  if (Object.hasOwn(result,'fieldCoverage')) {
    output.fieldCoverage=countMap(result.fieldCoverage,fieldLabels)
    check(Object.values(output.fieldCoverage).every(n=>n<=output.shown),'字段统计不可用，请核对清单。')
  }
  if (Object.hasOwn(result, 'tableLabels')) {
    output.tableLabels = result.tableLabels === null ? null : count(result.tableLabels)
  }
  if(result.corrections)output.corrections=publicCorrections(undefined,result.corrections)
  if(Object.hasOwn(result,'tableMatched')) {
    const incomplete=output.tableMatched-output.tableFilled, conflicts=output.tableConflicts??0
    check(output.tableMatched+output.tableUnmatched===output.received &&
      Math.max(output.tableBlank,conflicts)<=incomplete && incomplete<=output.tableBlank+conflicts,'病例表统计不可用，请核对清单。')
    if(result.receivedFieldCoverage) {
      output.receivedFieldCoverage=countMap(result.receivedFieldCoverage,fieldLabels)
      const limit=Math.min(output.received,output.tableMatched+(output.manualLabelGroups??0))
      check(Object.values(output.receivedFieldCoverage).every(n=>n<=limit),'实收字段统计不可用，请核对清单。')
    }
  }
  if (Object.hasOwn(result,'dicomModalities')) output.dicomModalities = countMap(result.dicomModalities, dicomModalities)
  if (result.candidateKinds) {
    output.candidateKinds=countMap(result.candidateKinds,candidateKinds)
    check(Object.values(output.candidateKinds).reduce((n,v)=>n+v,0)===output.maskCandidates,
      '候选标注分类统计不可用，请在右栏核对。')
  }
  if(result.phaseFiles)output.phaseFiles=countMap(result.phaseFiles,acquisitionPhases,
    row=>countMap(row,['images','candidates','masks']))
  if (result.modalityCounts) output.modalityCounts = countMap(result.modalityCounts, modalities)
  if (Object.hasOwn(result,'batch')) {
    const batch=countMap(result.batch,['pass','miss','review'])
    check(batch.pass+batch.miss+batch.review===output.total,'整批统计不可用，请在右栏核对清单。')
    batch.pairedCounts=countMap(result.batch.pairedCounts,modalities)
    output.batch=batch
  }
  if (result.pairedCounts) output.pairedCounts = countMap(result.pairedCounts, modalities)
  if (result.folderCounts) output.folderCounts = countMap(result.folderCounts, folderGroups)
  if (result.sequenceByFolder) {
    output.sequenceByFolder = countMap(result.sequenceByFolder, folderGroups, row => countMap(row, modalities))
  }
  if (Object.hasOwn(result,'steps')) {
    try {output.steps=sanitizeSteps(result.steps,output)}
    catch {throw new RequestError('筛选统计不可用，请在右侧核对清单。')}
  }
  if (simulation) {
    check(result.simulation===true && count(result.currentShown)<=output.total && output.steps && !output.exportRequested,
      '试算统计不可用，请重新试算。')
    output.simulation=true
    output.currentShown=result.currentShown
  }
  if (includeSimulation) {
    const pending=result.pendingSimulation
    output.pendingSimulation=pending===null ? null : {
      shown:count(pending?.shown),steps:sanitizeSteps(pending.steps,{total:output.total,shown:pending.shown})}
  }
  if (Object.hasOwn(result,'invalidatedFilters')) output.invalidatedFilters=sanitizeInvalidations(result.invalidatedFilters)
  if (Object.hasOwn(result,'requirementChecks')) {
    output.requirementChecks={}
    for(const key of ['required','maskFor']) {
      const {state,missing}=result.requirementChecks?.[key]??{}
      check(state==='unset' && missing===null || state==='complete' && missing===0 ||
        state==='missing' && Number.isSafeInteger(missing) && missing>0 && missing<=output.total,
        '课题检查统计不可用，请在右栏核对。')
      output.requirementChecks[key]={state,missing}
    }
  }
  if (Object.hasOwn(result,'lastReview')) {
    const {action,included}=result.lastReview??{}
    check(['confirm','undo'].includes(action) && typeof included==='boolean','最近复核状态不可用，请在右栏核对。')
    output.lastReview={action,included}
  }
  return output
}

const meaning = 'total 和 files 是整批组数和文件数，shown 是当前匹配数。' +
  '报告底图只用 niftiBaseGroups（有可用 NIfTI 底图）、dicomBaseGroups（有可用 DICOM 底图）、bothBaseGroups（两者都有）。mixedGroups 含只有 DICOM 底图和 NIfTI 标注的组。masks 内也含叠在 DICOM 上的 NIfTI 标注。' +
  'centerDirectoryLevel 是已采用的中心目录层，0 代表未按目录确定。centerEvidenceGroups、centerEvidenceSites 是整批目录归属得到根表中心列与完整编号共同支持的组数、中心数。未报告时不能断言无证据。' +
  'clinicalTables 是读取成功的整批表数。层级按 rootTables、nestedTables，格式按 csvTables、xlsxTables 分别报告，不能推断对应位置。' +
  '表到病例按整批表格行数 sourceRows 计，找到实收病例的行数为 sourceRowsMatchedToReceived，其余为 sourceRowsWithoutReceived。病例到表格按当前实收组数计，tableUnmatched 是没有表记录的病例组数，不能拿来回答行数。' +
  'files 已剔除辅助文件，sidecarNifti、sidecarDicom 是影像扩展名下另行排除的疑似辅助文件，sidecarFolders 按一级目录计。' +
  'dicomPatients 是可区分的患者编号数，dicomStudies 是已核实的检查数，均非目录数。mixedCandidateGroups、niftiOnlyCandidateGroups、dicomOnlyCandidateGroups 按扩展名，mixedGroups、niftiOnlyGroups、dicomOnlyGroups 剔除辅助文件后统计。sidecarOnlyGroups 是只有辅助文件的组数，phaseConflicts 是期相线索冲突组数。' +
  'niftiHeaders 为头可读份数，readableNifti 为读取通过份数，均含标注和疑似标注。maskCandidates 是尚未确认用途的文件，不计入 images 和 masks，candidateNamed 和 candidateBinary 是其中按名称和二值内容提示的重叠计数。' +
  'confirmedRoleMasks 是当前清单已逐份人工确认用途的标注数。已保存的数据集可在右栏选中对应试叠加层，查看位置后由用户点「确认这份是标注」。仍需根据 confirmedPairGroups 判断配对。' +
  'dicomCandidateOverlays 和 dicomCandidateGroups 为可在右栏随对应 DICOM 试叠加的疑似标注份数和组数（筛选 dicom_candidate）。标注文件为 NIfTI，DICOM 是底图格式。dicomReviewMasks 和 dicomReviewGroups 表示空间核对通过、可试叠加但不计入配对的份数和组数（dicom_review），其中 dicomDateReviewMasks 份有跨序列日期冲突，partialReviewMasks 份限可读原层核对（dicom_partial_review），两者可能重合。partialHiddenMasks 是后者中有前景层未显示的份数，partialVisibleLayers / partialMarkedLayers 是按份累计可见和全部标注前景层。blockedRoiMasks 和 blockedRoiGroups 为暂不能叠加的编号标注份数和所涉组数（blocked_roi），可在右栏点原因看明细。roiCodeMasks 是按用户说明识别编号的标注数，streamedMasks 已分块核验，不再计为超限。needsPrimaryGroups 大于零则提示从已有标注选主 ROI。' +
  '候选分类仅按 candidateKinds 报份数，已排除辅助文件，每份只计一次。探查阶段的词数和模板数含辅助文件，不可用作分类结果。' +
  'usableImageGroups 有用途明确并通过检查的底图，DICOM 能预览不代表可入选。unknownRoles 为其他用途未明文件。confirmedPairGroups 至少一份非空且空间核对通过。dualPhaseStudies 是同次检查动静脉期均有底图的检查数，dualPhaseGroups 是涉及组数，pairedPhaseGroups 还需同次分别配对。pendingStudyGroups 不能确认同次，separateStudyGroups 分属不同检查。' +
  'splitOverlapGroups 是训练验证测试间编号重叠风险组数，splitUnknown 表示未定划分，repeatedPatientGroups 是同一患者编号跨组的组数。distinctShapes、distinctSpacings 按可用底图统计不同尺寸、间距数量。不能宣称已能训练或提取组学。' +
  'pendingLevel 表示该层目录含义待定，每例子目录数只看 branchesPerCase，缺少该值时各组结构可能不同，不能由文件组合推算。询问各目录含义。batch 中的 pass、miss、review、pairedCounts 始终按整批统计，外层同名字段按当前筛选统计。查询整批无需清空筛选。' +
  'requirementChecks 的 required 和 maskFor 是整批必需序列与指定标注检查。unset 未设置无法判断，complete 已检查无缺失，missing 有缺失。若 invalidatedFilters 非空，说明因规则变化移除的条件及原因。' +
  'lastReview.action 为最近一次人工确认 confirm 或撤销 undo，included 是那组当前是否在候选清单中。编号仅在右栏和本机 CSV 核对。' +
  'steps 为当前生效的条件，按步报告 before、remaining、excluded、reasons。只用工具计算的组数，不推算入组人数。' +
  'manualCount 是整批人工指定的对应关系数，仍需通过非空和空间检查。reviewReset=true 表示原人工指定无法可靠沿用，提醒用户在右栏重新确认。' +
  '当前筛选中，dicomSeries、dicomFiles、dicomCases 分别是读头成功的 DICOM 序列套数、文件数、涉及组数。dicomModalities 按已识别模态统计套数。dicomPreviewableSeries 和 dicomPreviewableGroups 为可阅片的套数、组数。先报告可阅片再报实验底图。dicomDateConflictGroups 为检查号下不同序列日期不一致的组数，不作为同次检查，不能因此说无法阅片。dicomOverlayMasks 和 dicomOverlayCases 是几何核对通过的 Mask 份数和涉及组数（筛选 dicom_overlay）。像素按需解码，不能据此断言完整性或标注正确。' +
  'emptyDicom、emptyNifti 是零字节文件数，zeroByteCases 是涉及组数，zeroOnlyCases 是支持的文件全部为零字节的组数（筛选 zero_only）。部分零字节用 partial_zero。报告时优先说明全空、部分为空、usableImageGroups 可用底图组数，提醒核对来源，不推断损坏原因。received 按目录计，包含这些组。invalidDicom 为非空 DICOM 读头失败数，invalidDicomCases 是序列头异常组数。' +
  'overLimitImages、overLimitMasks 和 overLimitCases 是超过单体积内存上限而未核验的影像数、标注数与涉及组数（筛选 volume_limit），不能视为损坏。' +
  '逐份标注只按 maskCheckCounts 报告，每份只归一类。gridFailures 为网格异常总份数，已经包含尺寸不同和同尺寸空间不一致，gridMismatch 是涉及组数，不可叠加。fieldCoverage 是当前清单各已识别字段的填写组数，不是字段值。' +
  'pairedCounts 按序列统计当前范围内明确对应且可叠加的候选组数，未确认标签语义和身份。shapeFailures 为尺寸不同、coordinateFailures 为同尺寸空间校验失败的 Mask 文件数。' +
  'cropCandidates 为尺寸不同中疑似裁剪的文件数，cropGroups 为涉及组数。仅供人工复核，不能作为通过。' +
  'received 为实收编号组，completeModalities 为所需序列均检出的组数，images 是 NIfTI 影像文件数，modalityCounts 按组计。maskCases 有标注，usableMaskCases 至少有一份可叠加，' +
  'labelCases 含非零标注。tableLabels 和 fieldCoverage 含名单未收，null 表示未核对。报告实收请按 received，tableMatched 匹配，tableUnmatched 未匹配，tableFilled 全填，tableBlank 匹配但有空项，tableConflicts 多表取值冲突（同组可能同时有空项），receivedFieldCoverage 各列当前已填（含人工补填，仍可没有原表记录）。未匹配用 unmatched_table，已匹配有空项用 missing_label。' +
  'hasDirectoryLabels 为真时，directoryLabels 和 directoryClasses 表示当前有目录病例标签的组数及类别数。表格未核对不代表无病例标签。' +
  'inventoryGroups 和 folderCounts 统计 HGG/LGG 来源目录。目录标签保留原名，不自行编码或推断病理含义。' +
  'usableMasks、gridFailures、unmatchedFiles 分别是可叠加、网格未通过、未配对的 Mask 文件数。gridMismatch、duplicateGroups、imageErrors 等异常按组计。' +
  'completeObserved 按整批至少5组中覆盖率≥80%的常见序列计，仅查有无文件。pass 仅表示当前规则未见异常，未指定必需序列时不能宣称模态齐全，无名单不能判断整例缺失。' +
  '整理和筛选成功后右栏自动更新，不要操作桌面确认。'

const imagingOnly = '仅使用影像插件工具。禁止调用终端、电脑操作、文件搜索或其他工具排查或验证。'
// Never echo engine or filesystem errors, which can contain paths and identifiers.
const failures = {
  manage_imaging_dataset:'数据集操作未完成。请在右栏核对名称、当前版本和来源是否有变化，必要时重新打开。',
  probe_imaging_layout:'无法探查目录结构。请停止探查，让用户核对目录、读权限和 Python 环境。',
  organize_imaging_data:'整理未完成。请核对层级、编号冲突和目录变动。需要重新探查时，仅对用户明确给出的目录调用 probe_imaging_layout。',
  describe_imaging_data:'当前会话没有可用的影像清单。请向用户确认要整理的目录，再调用 probe_imaging_layout。',
  filter_imaging_data:'当前会话无法筛选。请通过 describe_imaging_data 核对当前清单和筛选条件。',
  simulate_imaging_data:'当前会话无法试算。请通过 describe_imaging_data 核对当前清单和筛选条件。',
  inspect_imaging_data:'影像检查未完成。请停止检查，让用户核对目录、检查要求、名单和 Python 环境。'
}

// Native DSH ToolDefinition uses standard JSON Schema. Keep runtime argument
// validation here so a linked plugin needs no imports from the host's packages.
// Render semantic hints as categories, never filename-like tokens. The
// programmatic schema retains its fixed vocabulary for existing callers.
const meanings={TUMOR:'肿瘤相关',LESION:'病灶相关',PERITUMOR:'瘤周相关',ROI:'轮廓或靶区相关',
  MULTIPLE:'多种命名线索',UNSPECIFIED:'无明确命名线索'}
function renderSummary(value) {
  if(value.dicomPreviewableGroups && (value.dicomDateConflictGroups || value.zeroByteCases)) {
    value={当前阅片与实验核对:{可逐层阅片组数:value.dicomPreviewableGroups,可逐层阅片套数:value.dicomPreviewableSeries,
      检查号相同但不同序列日期不一致的组数:value.dicomDateConflictGroups,通过实验底图检查的组数:value.usableImageGroups},...value}
  }
  if(value.centerEvidenceGroups) {
    value={整批中心目录核对:{与根表中心列和完整编号吻合的组数:value.centerEvidenceGroups,
      涉及中心数:value.centerEvidenceSites},...value}
  }
  if(value.needsPrimaryGroups || value.dicomCandidateOverlays || value.dicomOverlayMasks || value.dicomReviewMasks || value.blockedRoiMasks) {
    value={当前标注核对:{待选主ROI组数:value.needsPrimaryGroups,已知NIfTI标注份数:value.masks,
      叠在DICOM底图的NIfTI标注份数:value.dicomOverlayMasks,DICOM底图上用途待确认的NIfTI试叠加份数:value.dicomCandidateOverlays,
      可在原序列试叠加但未计配对的份数:value.dicomReviewMasks,其中检查日期冲突份数:value.dicomDateReviewMasks,
      其中序列不完整份数:value.partialReviewMasks,其中仍有前景层不可见份数:value.partialHiddenMasks,
      暂不能叠加的编号标注份数:value.blockedRoiMasks,
      用户已明确编号含义的标注份数:value.roiCodeMasks,已有明确配对组数:value.confirmedPairGroups},...value}
  }
  if(value.clinicalTables && Number.isSafeInteger(value.sourceRows)) {
    // Show direction and units together. Only counts from the sanitized tool
    // response may be rendered here, never raw headers or individual values.
    value={整批病例表到实收病例_行数:{数据行:value.sourceRows,已匹配:value.sourceRowsMatchedToReceived,
      未匹配:value.sourceRowsWithoutReceived},
      ...(value.tableMatched!==undefined?{当前实收病例到表格_组数:{实收:value.received,已匹配:value.tableMatched,
        无表记录:value.tableUnmatched,已匹配但有字段未填写:value.tableBlank}}:{}),...value}
  }
  return JSON.stringify(value,(key,v)=>{
    if(key==='candidateKinds')return Object.fromEntries(Object.entries(v).map(([k,n])=>[meanings[k],n]))
    if(key==='pattern')return v.replace(/PERITUMOR|TUMOR|LESION|ROI/g,m=>'['+meanings[m]+'线索]')
    if(key==='concept' && v)return meanings[v]+'线索，非原名，指定用途请传 code'
    return v
  })
}

export function registerTools(ctx, manager, turns) {
  function register(name, description, params, run, {required=params.path?['path']:[],profile=false,output=schema}={}) {
    const simulation=name==='simulate_imaging_data'
    const definition={
      name, description:description + (profile||simulation?'':meaning) + imagingOnly,
      parameters:{type:'object', properties:params, additionalProperties:false,
        ...(required.length ? {required} : {})},
      output:{schema:profile?profileSchema:output, render:(_args, value) => [{type:'text', text:renderSummary(value)}]},
      async execute(args, exec) {
        let turn
        try {
          const session = localSession(ctx, exec.agent, exec.signal)
          check(!exec.host, '请在本机会话中使用「影像数据集盘点」。')
          turn=turns?.current(session)
          check(!turn?.denied,'本轮未获目录授权。请停止操作。')
          if(turn?.readOnly) {
            const query=name==='describe_imaging_data' && !args?.exportCurrent
            check(query || (simulation && turn.simulation),
              turn.simulation?'本轮只读试算，不能修改、导出或重新整理清单。':'本轮仅查询当前清单，请调用 describe_imaging_data({})。')
          }
          // Even if the model recognized a hypothetical in an unrestricted
          // conversation, applying its result requires a later user turn.
          if(turn && simulation) {
            turn.readOnly=true
            turn.simulation=true
          }
          if (params===filterParams || params===writeFilterParams) {
            args=filterRules(args,params)
            if(turn?.text)for(const literal of [args.filter?.center,args.filter?.series,args.filter?.labelEquals?.value]) {
              if(literal!==undefined)check(turn.text.includes(literal),'请仅使用本轮用户明确提供的中心、序列描述或标签值。')
            }
          }
          else validateArgs(args, params)
          check(required.every(k=>Object.hasOwn(args,k)),'请补齐工具的必填参数。')
          if(name==='organize_imaging_data')checkScope(args,turn)
          if(turn && ['current','draft'].includes(turn.kind) && params.path)
            check(!args.path?.trim(),'请传空对象 {} 继续处理当前目录，不能切换到用户未提供的路径。')
          if(turn?.target && params.path){
            // A bound path is user input, not an access grant. resolveRoot
            // still enforces the workspace, symlink and approval checks.
            const input=args.path??''
            check(input.length<=4096 && (!input.trim() || input===turn.target ||
              (windows && input.replaceAll('/','\\').toLowerCase()===turn.target.replaceAll('/','\\').toLowerCase())),
              '只能读取本轮用户指定的目录。请使用 probe_imaging_layout({}) 获取已绑定目录的结构。')
            args={...args,path:turn.target}
          }
          if(turn?.kind==='open'&&!turn.published && !profile){
            check(turn.layoutId,'请先调用 probe_imaging_layout({}) 获取本轮新目录的结构。')
            check(name==='organize_imaging_data' && args.layoutId===turn.layoutId,
              '请用本轮探查返回的 layoutId 调用 organize_imaging_data 整理新目录。')
          }
          if(turn?.kind==='default'&&!turn.published)
            check(name==='inspect_imaging_data','请先使用 inspect_imaging_data 执行本次默认盘点。')
          const result = await run(args, exec, session.id, turn)
          exec.signal.throwIfAborted()
          if(turn && profile)turn.layoutId=result.layoutId
          if(turn && (name==='organize_imaging_data'||name==='inspect_imaging_data'))turn.published=true
          const response=profile ? publicProfile(result) : summary(result,{simulation,includeSimulation:args.includeSimulation,
            prefixCount:name==='describe_imaging_data'?args.roiCodes?.length:0})
          if(turn && name==='filter_imaging_data')turn.appliedSimulation=args.applySimulation===true
          return response
        } catch (err) {
          exec.signal.throwIfAborted()
          if(turn && err instanceof AccessDenied)turn.denied=true
          const reason = publicError(err,name==='describe_imaging_data' && args?.exportCurrent===true
            ? '未能准备导出。请在右栏核对当前会话是否有可导出的结果。' : failures[name])
          throw new Error(reason + '仅在参数错误且能确定正确值时纠正一次。未获授权、信息不足或再次失败时停止并告知用户。' + imagingOnly)
        }
      }
    }
    turns?.definitions.set(name,definition)
    ctx.tools.register(definition)
  }
  if(manager.manage)register('manage_imaging_dataset',
    '在本机保存或按名称重开科研数据集、比较补交与外部结果、保存或切换研究队列、固定实验快照。' +
    '用户要求应用上次试算并保存或准备任务时，必须先单独调用 filter_imaging_data({applySimulation:true})，成功后按顺序管理，逐步核对。' +
    '本轮新来源由用户路径绑定，不传路径。比较不改清单，另一次用户确认才能应用。禁止自行确认标注。' +
    'prepareSegmentation 仅准备输入。segmentationReady 和 segmentationSkipped 是可处理和跳过的组数。由用户在队列页下载任务或启动本机已配置的适配器，不能声称已完成分割。' +
    'changeState 为 resultsPreview 时只发现了 incomingResults 份新结果，尚未登记。请用户点击「登记结果」，再在「结果」复核。filesPreview 表示尚未应用补交。' +
    'cohortCounts 按右栏队列顺序给出现有 shown 和预计 projected 组数，blocked 表示条件缺少依据，不能当作零组。' +
    '返回总数和当前条件下的数。名称与路径仅在本机右栏可见。独立于对话记录保存，不能用于首次扫描目录。',
    datasetParameters,(args,exec,sessionId,turn)=>datasetAction(manager,args,sessionId,turn,
      input=>resolveRoot(ctx,exec.agent,input,exec.signal,exec),exec.signal),{required:['action']})
  register('inspect_imaging_data',
    '用于内置示例或用户明确要求按默认命名规则直接盘点的影像目录。初次整理新目录优先调用 probe_imaging_layout。' +
    '自动核对常用表名，或按编号精确关联根目录 CSV 标签表。用户只要求盘点时仅传 path。仅用户明确提出检查标准时才设置必需序列、标注目标、应收名单或核对列。' +
    '若是在 /imaging 后询问现有清单，请调用 describe_imaging_data。' +
    '内置示例仅传 path=demo 时按 T1、T2、T2 标注和 expected.csv 检查。工作区外只用用户明确给出的本机绝对路径。若未授权，告知用户并停止，不要操作电脑或运行其他命令。',
    scanParams, async (args, exec, sessionId) => {
      const rules = scanRules(args)
      const root = await resolveRoot(ctx, exec.agent, args.path, exec.signal, exec)
      return manager.scan({sessionId, root, ...rules, signal:exec.signal})
    })
  register('describe_imaging_data',
    '已登记数量看 externalResults，已确认看 approvedResults。当前候选实际使用确认结果的组数只看 includedExternalGroups，作为副本保留的 secondaryResults 不替代原标注。' +
    'centerCounts 按右栏中心顺序给出组数、影像、标注、配对和标签覆盖。imagingTypeCounts 是跨格式模态组数，包含按序列名推定的类型。effectiveLabelGroups 是含人工修订的标签齐全实收组数。needsPrimaryGroups 为多标注待选主 ROI 的组数。' +
    '盘点后或右栏人工复查后，查询当前条件、各步排除原因、剩余组数、标注配对或整批概况用 {}，不重扫也不改变筛选。' +
    '若追问上次试算，可传 includeSimulation=true。pendingSimulation 为最近未应用的试算，null 表示没有可用试算。外层始终是实际清单。' +
    '仅在用户明确要求导出当前结果时传 exportCurrent=true。exportRequested=true 表示已请求本机右栏下载 CSV，请用户查看下载提示。若未下载可在右栏点「导出当前」。不能宣称文件已保存。明细仅在本机查看。',
    {exportCurrent:{type:'boolean',description:'仅用户明确要求时，在右栏请求下载当前候选清单。无路径参数。'},
      roiCodes:{type:'array',minItems:1,maxItems:24,items:{type:'string'},
        description:'按本轮用户提到的标注编号前缀分别查询当前清单。roiCodeCounts 按参数顺序从 1 编号，confirmed=false 表示尚未确认含义，不能报成零份。groups 是组数，masks 是份数，overlay 可叠加，trial 试叠加，blocked 暂不能叠加。partial 是 trial 中序列不完整的份数，hidden 是 partial 中仍有前景层不可见的份数。'},
      includeSimulation:{type:'boolean',description:'另附本会话最近一次试算数量和步骤，不能和导出同时使用。'}},
    (args,exec,sessionId,turn)=>{
      if(args.roiCodes){
        check(!args.exportCurrent,'按标注编号查询不会筛选或导出，请分开操作。')
        const words=new Set(turn?.text?.replace(turn.target??'',' ').normalize('NFKC').toUpperCase().match(/[A-Z0-9]+/g))
        const roiCodes=args.roiCodes.map(s=>s.toUpperCase())
        check(roiCodes.every(code=>words.has(code)),'请只统计用户本轮明确提到的标注编号前缀。')
        return manager.describe({sessionId,signal:exec.signal,roiCodes,includeSimulation:args.includeSimulation})
      }
      check(!args.exportCurrent||!args.includeSimulation,'试算不能直接导出，请先确认并应用后再导出。')
      return args.exportCurrent
        ? manager.requestExport({sessionId,signal:exec.signal})
        : manager.describe({sessionId,signal:exec.signal,...(args.includeSimulation?{includeSimulation:true}:{})})
    },{output:describeSchema})
  register('filter_imaging_data',
    '用户要求筛出、只留或仅保留并询问数量时，在右栏实际筛选再回答，不重扫。假设性问题调用 simulate_imaging_data。用户明确应用上次试算时单独传 applySimulation=true。' +
    '默认追加取交集。例子是 images=["T1","T2"],paired=["T2"],fields=["结局"]，仅要求 T2 配对。' +
    '保留其他条件去掉 T1 影像用 action=remove,images=["T1"]。从整批改筛用 replace，清空全部用 clear。只查询条件或解释原因用 describe_imaging_data。' +
    'complete_modalities 为必需序列均有，usable_mask 至少一个可叠加标注，mask_foreground 有非零标注，missing_observed 缺本批常见序列。',
    writeFilterParams, (args, exec, sessionId) =>
      manager.filter({sessionId, ...args, signal:exec.signal}))
  register('simulate_imaging_data',
    '只读试算假设条件，不改变右栏、导出范围、检查要求和人工确认。每次从实际清单试算，筛选参数同 filter_imaging_data。' +
    '例如「如果不要求 T1，还剩多少组」用 action=remove,images=["T1"]。不确定原条件时先调用 describe_imaging_data({})。' +
    'simulation=true 时 currentShown 是实际候选数，shown、steps 和各项筛选统计是试算结果，batch 是整批统计。' +
    '回复时明确区分试算与实际数量。仅后续用户明确要求时才调用 filter_imaging_data({applySimulation:true}) 应用最近一次有效试算。',
    filterParams, (args,exec,sessionId)=>manager.simulate({sessionId,...args,signal:exec.signal}),
    {output:simulationSchema})
  register('probe_imaging_layout',
    '首次整理新的科研影像目录、理解分类数据、重新解释目录结构时先使用。只读获取脱敏层级和语义模板，不读像素。' +
    'DICOM 的切片、序列和 UID 目录都不能当作病例。混合目录仅按 NIfTI 结构判断命名规则。' +
    '本轮已绑定目录、已读取结构或明确要重新解释当前清单时传空对象 {}。未绑定的新目录只传用户指定的本机 path。' +
    '请结合 imaging-curation 技能，按层级从 1 计数，比较各层 distinct、groups 和 *Hints（覆盖文件数），不要把中心和访视当成标签。' +
    '各层另按目录组计数。stemMatches 表示与 NIfTI 文件名前缀相符的组数，imageAndMaskHints 表示同时出现影像和标注命名线索的组数，branchedGroups 有多个子目录，repeatedBranches 有相同的一组子目录。仅作组织假设，不能证明配对。' +
    'UID 表示序列编号样式的目录，uidHints 是涉及文件数。CASE/UID 布局使用 caseLevel=1、sequenceLevel=0。模态需整理时读取 DICOM 头才能统计。zeroOnlyGroups 和 partialZeroGroups 是该层仅零字节和部分为空的目录数。零字节不计入有效数据，仍须继续整理非空部分。' +
    '模板只有归一化语义，不含原名。病例下出现重复的陌生子目录，先用 caseLevel=0 自动分组盘点，追问含义；获得用户解释后用 phaseRules 映射各期。未明确用途的文件留作候选，禁止将内部代号显示给用户。',
    {path:scanParams.path},async (args,exec,sessionId)=>{
      // Some models emit an empty string for an optional path. Only retrieve
      // a pending draft then, never resolve it to cwd or rescan an older batch.
      const supplied=Object.hasOwn(args,'path')
      const input=supplied?args.path:manager.activeRoot(sessionId)
      const blank=supplied && input.length<=4096 && !input.trim()
      const root=input===undefined||blank?undefined:await resolveRoot(ctx,exec.agent,input,exec.signal,exec)
      return manager.probe({sessionId,root,signal:exec.signal})
    },{required:[],profile:true})
  const level=(description,minimum=0)=>({type:'integer',minimum,maximum:10,description})
  const code={type:'string',pattern:'^K([1-9]|1[0-9]|2[0-4])$'}
  const scope={level:level('从 1 开始的目录层级，需要同时提供 folder。',1),
    folder:{type:'string',description:'用户明确写出的该层目录原名，大小写一致。'}}
  const {required,maskFor,manifest,labelColumn}=scanParams
  register('organize_imaging_data',
    '依据 probe_imaging_layout 返回的结构和用户要求执行一次只读整理，在右栏显示病例、标签、模态、Mask 和异常。' +
    '新目录默认按实际资料盘点。除非用户明确指定，省略 required、maskFor、manifest、labelColumn，不能把文件中出现的序列或标注当成必需标准。' +
    '示例 SITE/HGG/CASE/T2_MASK.nii 对应 centerLevel=1、caseLevel=3、labelLevel=2、sequenceLevel=0。' +
    '同一目录重新解释时省略的检查要求和名单沿用原设置。仅用户要求取消课题检查时传 clearRequirements=true。临时筛选请用 filter_imaging_data。' +
    '仅在用户明确纠正时传 phaseRules 或 roleRules。未改项省略；撤销最近一次结构或用途纠正传 undoCorrection=true。此工具不接受路径、代码或正则。规则变化请重新探查。',
    {layoutId:{type:'string',description:'本会话探查返回的一次性编号，15 分钟内有效。'},
      caseLevel:level('病例目录序号，从根目录下的 1 开始。下级还有未解释的子目录时必须先填 0 自动分组。-1 取 NIfTI 文件名中的编号前缀。',-1),
      centerLevel:level('医院、中心或院区目录层级，从 1 开始。SITE 是中心线索，中心不是疾病标签。含义不清时询问。显式 0 解除中心划分。'),
      splitLevel:level('训练、验证、测试数据划分所在层级，与病例分组标签分开。0 清除划分。'),
      splitOrder:{type:'array',items:{type:'string',enum:Object.keys(splitNames)},minItems:2,maxItems:3,uniqueItems:true,
        description:'仅用户明确确认非标准划分目录顺序时，按右栏目录顺序填写。标准命名省略。'},
      labelLevel:level('分组标签所在目录序号。没有可靠分组时填 0。'),
      sequenceLevel:level('明确标准模态所在的病例下级目录序号。其余用 0。采集期相自动分开，不能作为模态。'),
      aliases:{type:'array',maxItems:24,description:'补充序列词码映射。',items:{type:'object',additionalProperties:false,
        required:['code','modality'],properties:{code,modality:{type:'string',enum:modalities}}}},
      phaseRules:{type:'array',maxItems:24,description:'由用户解释目录期相，逐个给出目录层、原名和期相。auto 撤销一项。',items:{
        type:'object',additionalProperties:false,required:['level','folder','phase'],
        properties:{...scope,phase:{type:'string',enum:[...acquisitionPhases,'auto']}}}},
      roleRules:{type:'array',maxItems:24,description:'限定文件用途。用户明确说明某前缀是病灶或标注编号而非患者编号时，每个前缀用原词 word 和 role=roi_code。不得自行猜测。word 用户原词、code 文件名候选、concept 唯一概念三选一。phase 或 level+folder 限制范围，组合为交集。auto 撤销该范围。',items:{
        type:'object',additionalProperties:false,required:['role'],properties:{...scope,word:{type:'string'},code,
          concept:{type:'string',enum:maskConcepts},phase:{type:'string',enum:acquisitionPhases},
          role:{type:'string',enum:['mask','image','roi_code','auto']}}}},
      undoCorrection:{type:'boolean',description:'撤销最近一次目录或用途纠正，只附 layoutId、caseLevel、labelLevel，不改变筛选或课题要求。'},
      maskCodes:{type:'array',items:code,maxItems:24,description:'仅用于用户确认全目录的标注词。限定期相或目录必须使用 roleRules。'},
      clearRequirements:{type:'boolean',description:'取消必需序列和标注目标，保留原名单及标签列。与清空临时筛选无关。'},
      clearMaskFor:{type:'boolean',description:'仅取消指定标注要求，保留必需序列、名单和标签列。'},
      required,manifest,
      maskFor:{...maskFor,enum:[...modalities,''],description:'要核对标注的序列，须包含在本次或沿用的必需序列中。'},
      labelColumn:{...labelColumn,description:'要检查的标签列，须有本次或沿用的名单。'}},
    (args,exec,sessionId,turn)=>manager.organize({sessionId,plan:args,...scanRules(args,true),signal:exec.signal,
      ...(turn?.text?{requestText:turn.text.replace(turn.target??'','')}:{})}),
    {required:['layoutId','caseLevel','labelLevel']})
}
