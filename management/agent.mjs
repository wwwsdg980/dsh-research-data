import {ensure} from './sources.mjs'
import {acquisitionPhases} from '../layout-profile.mjs'
import {segmentationCounts,segmentationTargets} from './segmentation.mjs'

export const datasetFields=[...segmentationCounts,'datasetVersion','sourceCount','savedCohorts','savedSnapshots','externalResults',
  'approvedResults','secondaryResults','includedExternalGroups','pendingResults','duplicateFiles','conflictFiles','reusedGroups','changedSources','outdatedDataset',
  'addedFiles','modifiedFiles','removedFiles','incomingDuplicates','incomingConflicts','incomingResults',
  'newGroups','lostGroups','projectedShown','pendingChange','changedCohorts','blockedCohorts','resetPairings','resetResults','labelChanges','newlyUsable','joinedGroups','leftGroups']

const names=['save','open','saveCohort','useCohort','freeze','prepareSegmentation']
export const datasetParameters={
  action:{type:'string',enum:[...names,'compare','compareResults','applyChanges','cancelChanges'],
    description:'save 保存当前数据集。open 打开已有数据集。saveCohort 保存当前研究条件。useCohort 按名称重用。freeze 固定当前实验快照。prepareSegmentation 为当前候选准备待分割底图，跳过已有标注、来源不清或多版本，不能启动程序。compare 比较原目录变化或补交。compareResults 只比较外部标注，尚未登记。applyChanges 应用上轮变化。cancelChanges 取消比较。'},
  name:{type:'string',description:'用户明示的名称，不能包含路径。保存和固定快照可以省略。'},
  sequence:{type:'string',enum:segmentationTargets,description:'仅准备分割时指定用户要求的目标序列或 DICOM 模态。不指定则每组只接受唯一可用底图。'},
  phase:{type:'string',enum:acquisitionPhases,description:'仅准备分割时限定用户指定的目标期相。'},
  method:{type:'string',description:'仅 compareResults，用户提供的处理工具名称。'},
  modelVersion:{type:'string',description:'仅 compareResults，用户给出的处理版本。'},
  stripLevels:{type:'integer',minimum:0,maximum:6,description:'仅用户明确要求略过外围批次目录时选择层数。'}
}

export async function datasetAction(manager,args,sessionId,turn,resolveRoot,signal) {
  const {action,name,method,modelVersion,stripLevels}=args
  const text=turn?.text?.replace(turn.target??'','')??''
  const comparison=['compare','compareResults'].includes(action)
  ensure(action==='prepareSegmentation' || args.sequence===undefined && args.phase===undefined,
    '目标序列和期相只用于准备分割任务。')
  const negative=/(?:(?<!类|分|区|识|个|级|特)别|暂缓|不(?:要|用|必|能|想|需要)?|禁止|取消|放弃|拒绝)[^。！？，,；;]{0,10}(?:保存|写入|建库|建档|创建|另存|存为|采纳|固定|冻结|锁定|导入|接收|登记|提交|合入|合并|打开|切换|重开|载入|加载|应用|变更|更新|执行|接受|改动|确认|比较|检查|追加|补交)/
  const passive=/只(?:是|想|问|需要|要)?(?:想|先)?(?:了解|问|知道|说明|看看|查询)|怎么(?:样)?(?:做|保存|操作|应用|更新|打开)|如何|是否|能否|假设|假如|如果|会不会|[吗么][?？。]?$/
  // A request to apply a trial and then save is fulfilled in order. A
  // prediction or the word "apply" alone cannot authorize saving stale rows.
  const pendingTrial=/试算/.test(text) && !turn?.appliedSimulation
  if(turn?.kind==='library')ensure(action==='open','本轮只允许按名称打开已保存的数据集。')
  ensure(text && !turn.readOnly && !turn.simulation &&
    (comparison || action==='cancelChanges' || !(negative.test(text) || passive.test(text) || pendingTrial)),
    '请根据用户本轮明确要求管理数据集，不要在查询或试算时写入。')
  for(const word of [name,method,modelVersion])if(word!==undefined)
    ensure(word.trim()===word && !!word && text.toLowerCase().includes(word.toLowerCase()),
      '只能使用本轮用户写明的名称、工具及版本。')
  ensure(!stripLevels || /略过|去掉|跳过|忽略/.test(text),'请保留来源的原始目录层级。')
  if(['open','saveCohort','useCohort'].includes(action))ensure(name,'请使用用户指定的数据集或队列名。')
  if(!comparison)ensure(!turn.managed?.has(action),'已完成此次数据集变更，请先汇报结果。')
  const req={sessionId,signal,action,name}
  if(comparison) {
    ensure(!/(?:不(?:要|用)?|别|禁止|取消|放弃)(?:再|直接|继续)?(?:比较|读取|检查|探查|扫描|查看)/.test(text),'本轮未要求读取来源。')
    ensure(!turn.staged,'本轮已比较，请先说明变化。')
    ensure(/补交|新增|追加|更新|新一批|变化|比较|登记|外部|导入|接收|结果|批次|刷新|重扫/.test(text),
      '请先明确要比较的来源。')
    if(action==='compare')ensure(!/外部(?:处理|分割)?结果|预测结果|分割结果|自动标注结果/.test(text),
      '明确为外部处理的结果请使用 compareResults，保留处理来源。')
    if(action==='compareResults') {
      ensure(turn.target && /外部|分割|预测|算法|模型|处理结果|自动标注/i.test(text),'请给出外部处理结果的来源目录。')
      req.kind='result'
      req.method=method
      req.modelVersion=modelVersion
    }
    if(turn.target)req.root=await resolveRoot(turn.target)
    req.stripLevels=stripLevels
    req.action='stage'
    const summary=await manager.manage(req)
    turn.staged=true
    return summary
  }
  ensure(!turn.target || turn.published,'本轮有新来源，请先比较或整理，不能直接写入。')
  if(action==='prepareSegmentation') {
    const target=/分割|自动勾画|自动标注/
    const request=/准备|安排|生成|交给|启动|运行|跑|做|发起|创建|建个|建一/
    const decline=/(?:不(?:用|必|要|想|需|需要)?|别|禁止|取消|暂缓|无需|放弃)[^，,。；;！？\n]{0,18}(?:准备|安排|生成|创建|发起|分割|自动勾画|自动标注)/
    ensure(target.test(text) && request.test(text) && !decline.test(text) &&
      !/做过|做了|跑过|跑了|准备好了|准备过|准备了|已(?:经)?(?:准备|生成|创建|运行)|(?:说明|查看|查询|检查|汇报).{0,10}分割任务/.test(text),
      '请先明确要准备分割任务。')
    const stated=new Set(text.toUpperCase().match(/[A-Z][A-Z0-9]*/g)??[])
    ensure(args.sequence===undefined || stated.has(args.sequence),'请只指定用户明确要求的目标序列。')
    const phaseWords={arterial:/动脉|arterial/i,venous:/(?<!门)静脉|venous/i,portal:/门静脉|portal/i,plain:/平扫|plain/i,delayed:/延迟|delayed/i}
    ensure(args.phase===undefined || phaseWords[args.phase]?.test(text),'请只指定用户明确要求的目标期相。')
    req.sequence=args.sequence
    req.phase=args.phase
  } else if(action==='open'){
    ensure(/打开|载入|加载|切换|重开|继续|恢复|接着/.test(text),'请先明确要打开的数据集。')
    req.permission=resolveRoot
  } else if(action==='applyChanges'||action==='cancelChanges'){
    ensure(!turn.staged,'先向用户汇报比较结果，等待后续确认。')
    const apply=action==='applyChanges'
    const cancel=/取消|放弃|丢弃|不应用/.test(text) && !/(?:不(?:要|用)?|别)(?:再|先)?(?:取消|放弃|丢弃)/.test(text)
    ensure(apply?!cancel && /确认|应用|接受|采纳|执行|合入|正式导入|同意更新/.test(text):cancel,
      '需要明确应用或取消上一次比较。')
    req.action=apply?'apply':'discard'
    req.changeId=manager.changeId(sessionId)
  } else if(action==='useCohort') {
    ensure(/切换|使用|打开|载入|加载|套用|应用|恢复|换到/.test(text),'请先明确要使用的研究队列。')
  } else if(action==='freeze'){
    ensure(/固定|冻结|快照|锁定/.test(text),'只有用户明确要求时才固定实验快照。')
  } else {
    ensure(/保存|记住|留作|存为|存成|建库|建档|创建|存下|留存/.test(text),'用户尚未要求保存。')
    if(action==='saveCohort')ensure(/队列|条件|筛选|入组/.test(text),'请明确要保存研究条件。')
    if(action==='save' && /队列|研究条件|筛选条件/.test(text))
      ensure(/数据集|建库|建档/.test(text),'保存研究条件请使用 saveCohort，先确认是否需要保存整个数据集。')
  }
  const result=await manager.manage(req)
  ;(turn.managed??=new Set()).add(action)
  return result
}
