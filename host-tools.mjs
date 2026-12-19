import {lstat, realpath} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {dicomModalities} from './catalog.mjs'
import {LayoutError,publicProfile,profileSchema,sequences as modalities} from './layout-plan.mjs'

export const toolInject = ['tools', 'workingDirectory', 'workspaceRegistry']
const demo = fileURLToPath(new URL('./demo-data', import.meta.url))
const issues = ['missing_modality', 'missing_mask', 'absent_case', 'extra_case', 'no_mask',
  'empty_mask', 'invalid_mask', 'invalid_image', 'invalid_dicom', 'zero_byte', 'zero_only', 'volume_limit', 'grid_mismatch',
  'unmatched_mask', 'ambiguous_mask', 'multiple_images', 'multiple_masks',
  'unknown_modality', 'unclassified', 'dicom_inventory', 'dicom_overlay', 'missing_label', 'has_label', 'has_mask',
  'complete_modalities','mask_foreground','usable_mask','missing_observed','duplicate_source_id','crop_candidate',
  'has_directory_label','missing_directory_label']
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
    check(absolute && exec?.agent === agent && ['inspect_imaging_data','probe_imaging_layout'].includes(exec.name) &&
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
const filterParams = {
  directoryLabel:{type:'string',description:'按本批的病例目录标签精确筛选，可与 paired 组合。仅传用户提到的标签，例如 HGG，不猜测编码。'},
  paired:{type:'array',items:{type:'string',enum:modalities},description:'每个指定序列都要有唯一影像和唯一对应的非空、网格一致的 Mask。可传多个序列取交集。仅表示配对候选。'},
  status: {type:'string', enum:statuses, description:'全部、未见异常、有缺项、待复核对应 all、pass、miss、review。'},
  folderGroup: {type:'string', enum:folderGroups, description:'按上级目录来源筛选，可叠加其他条件。不能据此判定病理分级。'},
  issue: {type:'string', enum:issues, description:'zero_byte 含零字节文件，empty_mask 标注无前景，invalid_dicom 序列头异常，dicom_inventory 有可清点的 DICOM 序列，dicom_overlay 有几何匹配的 DICOM 和 Mask。has_mask 有标注，no_mask 有影像但无任何标注，missing_mask 缺指定标注，absent_case 名单中整例未收。has_label 和 missing_label 优先查病例表，未指定表格列时查目录标签。has_directory_label、missing_directory_label 专查目录标签。'},
  modality: {type:'string', enum:modalities, description:'筛选缺少该必需序列的病例，仅与 missing_modality 搭配。'},
  query: {type:'string', description:'用户已明确给出的研究编号或编号片段。'},
  refine: {type:'boolean', description:'仅在用户要求在当前筛选结果中进一步筛选时设为 true，默认为 false。'}
}
function validateArgs(args, params) {
  check(args && typeof args === 'object' && !Array.isArray(args) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(args)), '参数应为 JSON 对象。')
  for (const [key, value] of Object.entries(args)) {
    check(Object.hasOwn(params, key), '包含不支持的参数。')
    const spec = params[key]
    if (key==='aliases'||key==='maskCodes') {
      check(Array.isArray(value)&&value.length<=24,'词码列表无效。')
      continue
    }
    const valid = spec.type === 'array'
      ? Array.isArray(value) && value.length <= modalities.length && value.every(v => modalities.includes(v)) &&
        new Set(value).size === value.length
      : spec.type==='integer' ? Number.isInteger(value)&&value>=spec.minimum&&value<=spec.maximum
      : typeof value === spec.type && (!spec.enum || spec.enum.includes(value))
    check(valid, '请核对 ' + key + ' 的类型或可选值。')
  }
}
function scanRules(args) {
  if (args.path === 'demo' && Object.keys(args).length === 1) {
    return {required:['T1','T2'], maskFor:'T2', manifest:'expected.csv', labelColumn:''}
  }
  const {required = [], maskFor = '', manifest = '', labelColumn = ''} = args
  check(!maskFor || required.includes(maskFor), '请在必需序列中包含指定的标注目标。')
  check(!manifest || (manifest.length < 170 && !unsafeText.test(manifest) && !(windows && device.test(manifest)) &&
    /^[^/\\:<>|"?*]+\.(csv|xlsx)$/i.test(manifest) && manifest.trim() === manifest),
    '名单应为数据目录第一层的 CSV 或 XLSX 文件名。')
  check(!labelColumn || (manifest && labelColumn.trim() === labelColumn &&
    labelColumn.length <= 128 && !unsafeText.test(labelColumn)),
    '检查标签列时，请同时指定名单文件和有效的列名。')
  return {required, maskFor, manifest, labelColumn}
}
function filterRules(args) {
  const {refine = false, ...filter} = args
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
  return {refine, filter}
}

const counts = ['total', 'shown', 'pass', 'miss', 'review']
const optionalCounts = ['files', 'received', 'completeModalities', 'unclassified', 'images','directoryLabels','directoryClasses',
  'dicomSeries','dicomFiles','dicomCases','emptyDicom','emptyNifti','zeroByteCases','zeroOnlyCases','invalidDicom','invalidDicomCases',
  'dicomPreviewableSeries','dicomOverlayMasks','dicomOverlayCases','overLimitMasks','overLimitImages','overLimitCases',
  'masks', 'maskCases', 'usableMaskCases', 'labelCases', 'inventoryGroups', 'imageErrors',
  'maskErrors', 'emptyMasks', 'gridMismatch', 'unmatchedMask', 'unknownSeries', 'completeObserved',
  'duplicateGroups', 'usableMasks', 'gridFailures', 'unmatchedFiles','shapeFailures','coordinateFailures','cropCandidates','cropGroups']
const countFields = keys => Object.fromEntries(keys.map(k => [k, {type:'integer'}]))
const countMapSchema = keys => ({type:'object', additionalProperties:false, properties:countFields(keys)})
const schema = {
  type:'object', additionalProperties:false, required:counts,
  properties:{
    ...countFields([...counts, ...optionalCounts]),
    tableLabels:{oneOf:[{type:'integer'}, {type:'null'}]},
    dicomModalities:countMapSchema(dicomModalities),
    modalityCounts:countMapSchema(modalities),
    pairedCounts:countMapSchema(modalities),
    folderCounts:countMapSchema(folderGroups),
    sequenceByFolder:{type:'object', additionalProperties:false, properties:
      Object.fromEntries(folderGroups.map(group => [group, countMapSchema(modalities)]))},
    hasManifest:{type:'boolean'}, hasRequirements:{type:'boolean'}, hasDirectoryLabels:{type:'boolean'}
  }
}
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
function summary(result) {
  const output = Object.fromEntries(counts.map(k => [k, count(result[k])]))
  for (const key of optionalCounts) {
    if (Object.hasOwn(result, key)) output[key] = count(result[key])
  }
  for (const key of ['hasManifest', 'hasRequirements', 'hasDirectoryLabels']) {
    if (typeof result[key] === 'boolean') output[key] = result[key]
  }
  if (Object.hasOwn(result, 'tableLabels')) {
    output.tableLabels = result.tableLabels === null ? null : count(result.tableLabels)
  }
  if (Object.hasOwn(result,'dicomModalities')) output.dicomModalities = countMap(result.dicomModalities, dicomModalities)
  if (result.modalityCounts) output.modalityCounts = countMap(result.modalityCounts, modalities)
  if (result.pairedCounts) output.pairedCounts = countMap(result.pairedCounts, modalities)
  if (result.folderCounts) output.folderCounts = countMap(result.folderCounts, folderGroups)
  if (result.sequenceByFolder) {
    output.sequenceByFolder = countMap(result.sequenceByFolder, folderGroups, row => countMap(row, modalities))
  }
  return output
}

const meaning = 'total 和 files 是整批组数和文件数，shown 是当前匹配数。' +
  '当前筛选中，dicomSeries、dicomFiles、dicomCases 分别是读头成功的 DICOM 序列套数、文件数、涉及组数。dicomModalities 按已识别模态统计套数。dicomPreviewableSeries 是可逐层预览的套数，dicomOverlayMasks 和 dicomOverlayCases 是几何核对通过的 Mask 份数和涉及组数（筛选 dicom_overlay）。像素按需解码，不能据此断言完整性或标注正确。' +
  'emptyDicom、emptyNifti 是零字节文件数，zeroByteCases 是涉及组数，zeroOnlyCases 是支持的文件全部为零字节的组数（筛选 zero_only）。received 按目录计，包含这些组。invalidDicom 为非空 DICOM 读头失败数，invalidDicomCases 是序列头异常组数。' +
  'overLimitImages、overLimitMasks 和 overLimitCases 是超过单体积内存上限而未核验的影像数、标注数与涉及组数（筛选 volume_limit），不能视为损坏。' +
  'pairedCounts 按序列统计唯一且可叠加的候选组数，未确认标签语义和身份。shapeFailures 为尺寸不同、coordinateFailures 为同尺寸空间校验失败的 Mask 文件数。' +
  'cropCandidates 为尺寸不同中疑似裁剪的文件数，cropGroups 为涉及组数。仅供人工复核，不能作为通过。' +
  'received 为实收编号组，completeModalities 为所需序列均检出的组数，images 是 NIfTI 影像文件数，modalityCounts 按组计。maskCases 有标注，usableMaskCases 至少有一份可叠加，' +
  'labelCases 含非零标注，tableLabels 是名单标签齐填的组数，null 表示未核对。' +
  'hasDirectoryLabels 为真时，directoryLabels 和 directoryClasses 表示当前有目录病例标签的组数及类别数。表格未核对不代表无病例标签。' +
  'inventoryGroups 和 folderCounts 统计 HGG/LGG 来源目录。目录标签保留原名，不自行编码或推断病理含义。' +
  'usableMasks、gridFailures、unmatchedFiles 分别是可叠加、网格未通过、未配对的 Mask 文件数。gridMismatch、duplicateGroups、imageErrors 等异常按组计。' +
  'completeObserved 按整批至少5组中覆盖率≥80%的常见序列计，仅查有无文件。pass 仅表示当前规则未见异常，未指定必需序列时不能宣称模态齐全，无名单不能判断整例缺失。' +
  '整理和筛选成功后右栏自动更新，不要操作桌面确认。'

const imagingOnly = '仅使用影像插件工具。禁止调用终端、电脑操作、文件搜索或其他工具排查或验证。'
// Never echo engine or filesystem errors, which can contain paths and identifiers.
const failures = {
  probe_imaging_layout:'无法探查目录结构。请停止探查，让用户核对目录、读权限和 Python 环境。',
  organize_imaging_data:'整理未完成。请核对层级、编号冲突和目录变动。需要重新探查时，仅对用户明确给出的目录调用 probe_imaging_layout。',
  describe_imaging_data:'当前会话没有可用的影像清单。请向用户确认要整理的目录，再调用 probe_imaging_layout。',
  filter_imaging_data:'当前会话无法筛选。请通过 describe_imaging_data 核对当前清单和筛选条件。',
  inspect_imaging_data:'影像检查未完成。请停止检查，让用户核对目录、检查要求、名单和 Python 环境。'
}

// Native DSH ToolDefinition uses standard JSON Schema. Keep runtime argument
// validation here so a linked plugin needs no imports from the host's packages.
export function registerTools(ctx, manager, turns) {
  function register(name, description, params, run, {required=params.path?['path']:[],profile=false}={}) {
    const definition={
      name, description:description + (profile?'':meaning) + imagingOnly,
      parameters:{type:'object', properties:params, additionalProperties:false,
        ...(required.length ? {required} : {})},
      output:{schema:profile?profileSchema:schema, render:(_args, value) => [{type:'text', text:JSON.stringify(value)}]},
      async execute(args, exec) {
        let turn
        try {
          const session = localSession(ctx, exec.agent, exec.signal)
          check(!exec.host, '请在本机会话中使用「影像数据集盘点」。')
          validateArgs(args, params)
          check(required.every(k=>Object.hasOwn(args,k)),'请补齐工具的必填参数。')
          turn=turns?.current(session)
          check(!turn?.denied,'本轮未获目录授权。请停止操作。')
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
          const result = await run(args, exec, session.id)
          exec.signal.throwIfAborted()
          if(turn && profile)turn.layoutId=result.layoutId
          if(turn && (name==='organize_imaging_data'||name==='inspect_imaging_data'))turn.published=true
          return profile ? publicProfile(result) : summary(result)
        } catch (err) {
          exec.signal.throwIfAborted()
          if(turn && err instanceof AccessDenied)turn.denied=true
          const reason = err instanceof RequestError || err instanceof LayoutError ? err.message : failures[name]
          throw new Error(reason + '仅在参数错误且能确定正确值时纠正一次。未获授权、信息不足或再次失败时停止并告知用户。' + imagingOnly)
        }
      }
    }
    turns?.definitions.set(name,definition)
    ctx.tools.register(definition)
  }
  register('inspect_imaging_data',
    '用于内置示例或用户明确要求按默认命名规则直接盘点的影像目录。初次整理新目录优先调用 probe_imaging_layout。' +
    '按固定文件名发现唯一病例表。不要猜测用户要求的序列、标注目标或名单。' +
    '若是在 /imaging 后询问现有清单，请调用 describe_imaging_data。' +
    '内置示例仅传 path=demo 时按 T1、T2、T2 标注和 expected.csv 检查。工作区外只用用户明确给出的本机绝对路径。若未授权，告知用户并停止，不要操作电脑或运行其他命令。',
    scanParams, async (args, exec, sessionId) => {
      const rules = scanRules(args)
      const root = await resolveRoot(ctx, exec.agent, args.path, exec.signal, exec)
      return manager.scan({sessionId, root, ...rules, signal:exec.signal})
    })
  register('describe_imaging_data',
    '在 /imaging 或影像检查后，用户询问当前这批数据的情况、分组、问题、建议检查规则时，优先用此工具读取同一会话的汇总。' +
    '无需路径，不重扫，不改变筛选。根据计数提出候选规则，先让用户确认，不能把推断当成课题要求。具体病例请用户在右侧查看。',
    {}, (_args, exec, sessionId) => manager.describe({sessionId, signal:exec.signal}))
  register('filter_imaging_data',
    '用户要求筛选、查找或重置当前右侧影像病例清单时使用，不重新扫描。complete_modalities 为必需序列均有，usable_mask 至少一个可叠加标注，mask_foreground 有非零标注。' +
    'missing_observed 是缺至少一种本批常见序列。默认替换已有筛选，空参数显示全部。多条件取交集。仅在用户要求进一步缩小时传 refine=true。' +
    '若 /imaging 后仅询问统计或解释，请改用 describe_imaging_data。',
    filterParams, (args, exec, sessionId) =>
      manager.filter({sessionId, ...filterRules(args), signal:exec.signal}))
  register('probe_imaging_layout',
    '首次整理新的科研影像目录、理解分类数据、重新解释目录结构时先使用。只读获取脱敏层级、模板和词码，不读像素。' +
    'DICOM 的切片、序列和 UID 目录都不能当作病例。混合目录仅按 NIfTI 结构判断命名规则。' +
    '本轮已绑定目录、已读取结构或明确要重新解释当前清单时传空对象 {}。未绑定的新目录只传用户指定的本机 path。' +
    '请结合 imaging-curation 技能，按层级从 1 计数，比较各层 distinct、groups 和 *Hints（覆盖文件数），不要把中心和访视当成标签。' +
    'UID 表示序列编号样式的目录，uidHints 是涉及文件数。CASE/UID 布局使用 caseLevel=1、sequenceLevel=0。模态需整理时读取 DICOM 头才能统计。零字节不计入有效数据，仍须整理非空部分。' +
    '证据明确就用返回的 layoutId 调用 organize_imaging_data 显示右栏。未知词码可请用户对照右栏说明，禁止通过终端读取真实文件名。',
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
  const {required,maskFor,manifest,labelColumn}=scanParams
  register('organize_imaging_data',
    '依据 probe_imaging_layout 返回的结构和用户要求执行一次只读整理，在右栏显示病例、标签、模态、Mask 和异常。' +
    '示例 SITE/HGG/CASE/T2_MASK.nii 对应 caseLevel=3、labelLevel=2、sequenceLevel=0。' +
    '仅使用本次词码处理用户确认的非标准命名。此工具不接受路径、代码或正则。规则变化请重新探查。',
    {layoutId:{type:'string',description:'本会话探查返回的一次性编号，15 分钟内有效。'},
      caseLevel:level('病例目录序号，从根目录下的 1 开始。0 沿用引擎自动分组，-1 取 NIfTI 文件名首词。',-1),
      labelLevel:level('分组标签所在目录序号。没有可靠分组时填 0。'),
      sequenceLevel:level('模态所在的病例下级目录序号。0 从文件名等线索识别。'),
      aliases:{type:'array',maxItems:24,description:'补充序列词码映射。',items:{type:'object',additionalProperties:false,
        required:['code','modality'],properties:{code,modality:{type:'string',enum:modalities}}}},
      maskCodes:{type:'array',items:code,maxItems:24,description:'补充表示 Mask 的词码。'},
      required,maskFor,manifest,labelColumn},
    (args,exec,sessionId)=>manager.organize({sessionId,plan:args,...scanRules(args),signal:exec.signal}),
    {required:['layoutId','caseLevel','labelLevel']})
}
