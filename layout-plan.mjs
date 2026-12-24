// The host retains the original token dictionary. Only this bounded projection
// may reach DSH's agent, including for programmatic (non-rendered) tool calls.
import {randomUUID} from 'node:crypto'
import {acquisitionPhases,buildLayoutProfile,fold,maskConcept,maskConcepts,
  reservedPhaseFolder,semanticSymbols} from './layout-profile.mjs'

export const sequences = ['T1','T1C','T1CE','T2','T2F','FLAIR','DWI','ADC','CT','PET','SWI','PD','T2STAR','MRA','DCE','MR','MRI']
const sequenceHints = new Set(['unknown','image','mask',...sequences])
const words = new Set(['SITE','CASE','UID','IMAGE','MASK','UNK','MORE',...semanticSymbols,...sequences])
const codePattern = /^K(?:[1-9]|1[0-9]|2[0-4])$/
export class LayoutError extends Error {}
function check(condition, message='结构摘要不可用，请重新读取目录。') {
  if (!condition) throw new LayoutError(message)
}
const positive = v=>Number.isSafeInteger(v)&&v>=0
const levelKeys = ['level','distinct','groups','files','directFiles','caseHints','uidHints','siteHints','timeHints',
  'classHints','sequenceHints','maskHints','imageHints','phaseHints','splitHints',
  'mixedGroups','niftiOnlyGroups','dicomOnlyGroups','dualPhaseGroups']
const relationKeys=['imageAndMaskHints','stemMatches','branchedGroups','repeatedBranches','zeroOnlyGroups','partialZeroGroups']
const projectLevel=row=>{
  const levels=numeric(row,levelKeys)
  for(const key of relationKeys){
    const value=row[key]??0
    check(positive(value)&&value<=levels.groups)
    levels[key]=value
  }
  check(levels.repeatedBranches<=levels.branchedGroups && levels.zeroOnlyGroups+levels.partialZeroGroups<=levels.groups)
  return levels
}
const sidecarKeys = ['nifti','dicom','folders','other']
const extras = {emptyDicom:0,emptyNifti:0,candidateMasks:0,candidateMaskSidecars:0}
const tokenKeys = ['count','cases','directoryFiles','nameFiles']
const numeric = (row,keys)=>Object.fromEntries(keys.map(k=>{check(positive(row[k]));return [k,row[k]]}))
const ints = keys=>Object.fromEntries(keys.map(k=>[k,{type:'integer'}]))
const object = properties=>({type:'object',properties,additionalProperties:false,required:Object.keys(properties)})
const list = properties=>({type:'array',items:object(properties)})
const codeField={type:'string'}, conceptField={type:'string',enum:['',...maskConcepts]}
export const correctionsSchema=object({
  phaseRules:list({...ints(['level']),phase:{type:'string',enum:acquisitionPhases},code:codeField}),
  roleRules:list({role:{type:'string',enum:['mask','image','roi_code']},code:codeField,concept:conceptField,
    phase:{type:'string',enum:['',...acquisitionPhases]},...ints(['level']),folderCode:codeField})
})
export const profileSchema = object({
  layoutId:{type:'string'},...ints(['files','nifti','dicom','blocked',...Object.keys(extras)]),
  corrections:correctionsSchema,correctionsChanged:{type:'boolean'},
  sidecars:object(ints(sidecarKeys)),tables:object(ints(['csv','xlsx','nested'])),
  levels:list(ints([...levelKeys,...relationKeys])),patterns:list({pattern:{type:'string'},count:{type:'integer'}}),
  tokens:list({code:codeField,hint:{type:'string'},concept:conceptField,...ints(tokenKeys),
    phaseFiles:list({phase:{type:'string',enum:acquisitionPhases},count:{type:'integer'}})})
})

function projectCorrections({phaseRules=[],roleRules=[]}={},codes) {
  const codeOk=v=>v==='' || codes.has(v)
  const levelOk=n=>positive(n) && n<=10
  check([phaseRules,roleRules].every(a=>Array.isArray(a) && a.length<=24))
  return {
    phaseRules:phaseRules.map(({level,phase,code})=>{
      check(levelOk(level) && level>0 && acquisitionPhases.includes(phase) && codeOk(code))
      return {level,phase,code}
    }),
    roleRules:roleRules.map(({role,code,concept,phase,level,folderCode})=>{
      check(['mask','image','roi_code'].includes(role) && codeOk(code) && conceptField.enum.includes(concept) &&
        (phase==='' || acquisitionPhases.includes(phase)) && levelOk(level) && codeOk(folderCode))
      return {role,code,concept,phase,level,folderCode}
    })
  }
}

// Rebind by the saved local word, never by the old probe's code. The model
// sees only allowlisted concepts and references to this probe's dictionary.
export function publicCorrections(draft,layout) {
  const codes=new Map()
  for (const [code,word] of draft?.dictionary??[]) if (codePattern.test(code)) codes.set(word,code)
  const lookup=word=>word && codes.get(fold(word)) || ''
  return projectCorrections({
    phaseRules:layout?.phaseRules?.map(({level,phase,folder})=>({level,phase,code:lookup(folder)})),
    roleRules:layout?.roleRules?.map(({word,concept='',role,phase='',level=0,folder})=>({
      role,code:lookup(word),concept:word===undefined ? concept : maskConcept(word),phase,level,folderCode:lookup(folder)
    }))
  },new Set(codes.values()))
}

export function publicProfile(p) {
  check(typeof p?.layoutId==='string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(p.layoutId))
  check(Array.isArray(p.levels)&&p.levels.length<=12&&Array.isArray(p.patterns)&&p.patterns.length<=24&&
    Array.isArray(p.tokens)&&p.tokens.length<=24)
  const tokens=p.tokens.map(t=>{
    check(typeof t.code==='string'&&codePattern.test(t.code)&&sequenceHints.has(t.hint))
    const concept=t.concept??''
    check(concept==='' || (t.hint==='mask' && maskConcepts.includes(concept)))
    const bins=t.phaseFiles??[]
    check(Array.isArray(bins) && bins.length<=acquisitionPhases.length)
    const phaseFiles=bins.map(bin=>{
      check(acquisitionPhases.includes(bin?.phase) && positive(bin.count))
      return {phase:bin.phase,count:bin.count}
    })
    const counts=numeric(t,tokenKeys)
    check(new Set(phaseFiles.map(bin=>bin.phase)).size===bins.length &&
      phaseFiles.reduce((n,bin)=>n+bin.count,0)<=counts.nameFiles)
    return {code:t.code,hint:t.hint,concept,...counts,phaseFiles}
  })
  const codes=new Set(tokens.map(t=>t.code))
  const correctionsChanged=p.correctionsChanged??false
  check(typeof correctionsChanged==='boolean')
  return {
    layoutId:p.layoutId,...numeric(p,['files','nifti','dicom','blocked']),tokens,
    corrections:projectCorrections(p.corrections,codes),correctionsChanged,
    ...numeric({...extras,...p},Object.keys(extras)),
    sidecars:numeric({nifti:0,dicom:0,folders:0,other:0,...p.sidecars},sidecarKeys),
    tables:numeric({csv:0,xlsx:0,nested:0,...p.tables},['csv','xlsx','nested']),
    levels:p.levels.map(projectLevel),
    patterns:p.patterns.map(({pattern,count})=>{
      check(typeof pattern==='string'&&pattern.length<=160&&/\.(nii|dcm)$/.test(pattern)&&positive(count))
      check(pattern.slice(0,-4).split(/[_/]/).every(term=>words.has(term)||codes.has(term)))
      return {pattern,count}
    })
  }
}

export function createDraft(root, snapshot,previousLayout,previousHash) {
  const {profile,dictionary,groups}=buildLayoutProfile(snapshot.files)
  check(profile.files,'目录中没有支持的影像。请核对目录或影像格式。')
  check(/^[0-9a-f]{64}$/.test(snapshot.layoutHash))
  const emptyDicom=snapshot.files.reduce((n,f)=>n+(f.zeroByte&&f.format==='DICOM'?(f.instances??1):0),0)
  const emptyNifti=snapshot.files.filter(f=>f.zeroByte&&f.format==='NIfTI').length
  const correctionsChanged=previousHash!==undefined && previousHash!==snapshot.layoutHash &&
    !!(previousLayout?.phaseRules?.length || previousLayout?.roleRules?.length)
  const corrections=publicCorrections(correctionsChanged ? undefined : {dictionary},previousLayout)
  const data=publicProfile({...profile,emptyDicom,emptyNifti,tables:snapshot.tables,sidecars:snapshot.sidecars,corrections,correctionsChanged,
    layoutId:randomUUID(),blocked:snapshot.blocked||0})
  // Keep a complete private directory vocabulary for scope checks. The
  // model-facing profile deliberately samples only a few common patterns.
  const folders=new Map()
  for(const file of snapshot.files) if(file.format==='NIfTI' && !file.sidecar && !file.zeroByte)
    file.path.split(/[\\/]/).slice(0,-1).forEach((name,i)=>{
      if(!folders.has(i+1))folders.set(i+1,new Set())
      folders.get(i+1).add(name)
    })
  return {data,root,dictionary,groups,folders,hash:snapshot.layoutHash,expires:Date.now()+15*60*1000}
}

// This is a boundary on a model-proposed edit, not intent routing. Scope
// evidence is checked against real names, including levels too large to show.
function mentions(text,name) {
  let at=-1
  while((at=text.indexOf(name,at+1))!==-1) {
    const embedded=(a,b)=>/[a-z0-9]/.test(a??'') && /[a-z0-9]/.test(b??'')
    if(!embedded(text[at-1],name[0]) && !embedded(name.at(-1),text[at+name.length])) return true
  }
  return false
}

export function checkCorrectionScope(draft,plan,request) {
  if(!request || (!plan.roleRules?.length && !plan.maskCodes?.length))return
  const text=fold(request)
  const words=[...(plan.maskCodes??[]).map(k=>draft.dictionary.get(k)),
    ...(plan.roleRules??[]).map(rule=>filenameWord(draft,rule))]
  const distances=text.match(/瘤周[0-9]+(?:mm|毫米)/g)??[]
  if(distances.length && words.some(w=>w?.startsWith('瘤周') && !distances.includes(w)))
    throw new LayoutError('用户指定了瘤周距离，请用完整文件名词限定范围，不能扩大到其他瘤周文件。')
  const clauses=text.split(/[，。；,;！!]/)
  const denied=s=>/不要|不用|暂不|先不|不改|别动|不动|不确认|保持待|不处理|排除/.test(s)
  for(const [level,names] of draft.folders) {
    const named=[]
    for(const name of names) {
      const value=fold(name)
      if(!mentions(text,value) || /^(?:mask|masks|roi|images?|影像|图像|标注|分割|掩膜|原图)$/.test(value))continue
      // A phase has its own independent scope. It does not replace a
      // simultaneously named subject or site.
      if(/^(?:动脉期?|静脉期?|门静脉期|门脉期?|平扫期?|延迟期?|arterial|venous|portal|plain|delayed)$/.test(value))continue
      named.push(name)
    }
    if(!named.length)continue
    const allowed=named.filter(n=>!clauses.some(s=>denied(s) && mentions(s,fold(n))))
    check(!plan.maskCodes?.length && plan.roleRules?.every(rule=>
      rule.level===level && allowed.includes(rule.folder)),
      '用户指定了病例范围或目录范围，请同时传入对应的目录层和目录名，不能扩大到其他数据。')
  }
}

function folderScope(draft,rule) {
  const {level,folder}=rule
  const names=draft.groups.find(g=>g.level===level)?.names
  // Large levels are deliberately absent from the bounded list. The engine
  // checks every concrete path again and refuses rules with no matches.
  check(draft.data.levels.some(l=>l.level===level) && typeof folder==='string' &&
    folder.length>0 && folder.length<=255 && folder.trim()===folder && !/[/\\:\p{C}]/u.test(folder) &&
    folder!=='.' && folder!=='..' && (!names || names.includes(folder)),
    '请指定当前数据中真实存在的目录层和单个目录名，保持原有大小写。')
  return {level,folder}
}

function filenameWord(draft,rule) {
  check(['word','code','concept'].filter(k=>Object.hasOwn(rule,k)).length===1,
    '请用一个明确的文件名词或本次摘要中唯一的候选指定文件用途。')
  if (Object.hasOwn(rule,'word')) {
    check(typeof rule.word==='string' && /^[\p{L}\p{M}\p{N}]{1,64}$/u.test(rule.word),
      '请提供文件名中的单个完整词，不含路径、分隔符或扩展名。')
    return fold(rule.word)
  }
  const tokens=draft.data.tokens.filter(t=>t.nameFiles && (Object.hasOwn(rule,'code')
    ? t.code===rule.code : maskConcepts.includes(rule.concept) && t.concept===rule.concept))
  check(tokens.length===1 && draft.dictionary.has(tokens[0].code),
    '当前文件名中没有唯一匹配的候选，请让用户说明具体的文件名词。')
  return draft.dictionary.get(tokens[0].code)
}

// A correction edits one exact scope. Omission preserves earlier decisions,
// [] resets this type, and "auto" removes only an existing matching scope.
function scopedRules(draft,updates,previous,kind,changed) {
  const byPhase=kind==='phase'
  const key=r=>JSON.stringify([r.level,r.folder,...(byPhase ? [] : [r.word,r.phase])])
  const rules=new Map(previous.map(rule=>[key(rule),rule]))
  if (updates===undefined) updates=[]
  else {
    check(Array.isArray(updates) && updates.length<=24,'请核对目录期相和文件用途规则列表。')
    if (!updates.length) return []
  }
  const allowed=byPhase ? ['level','folder','phase'] : ['word','code','concept','role','phase','level','folder']
  const seen=new Set()
  for (const item of updates) {
    check(item && typeof item==='object' && !Array.isArray(item) &&
      [Object.prototype,null].includes(Object.getPrototypeOf(item)) &&
      Object.keys(item).every(k=>allowed.includes(k)),'期相或用途规则包含不支持的参数。')
    const row=byPhase || Object.hasOwn(item,'level') || Object.hasOwn(item,'folder') ? folderScope(draft,item) : {}
    if (byPhase || Object.hasOwn(item,'phase')) {
      check(acquisitionPhases.includes(item.phase) || (byPhase && item.phase==='auto'),'请核对期相范围。')
      row.phase=item.phase
    }
    if (!byPhase) {
      check(['mask','image','roi_code','auto'].includes(item.role),'请明确指定标注、底图或撤销指定。')
      if(item.role==='roi_code')check(typeof item.word==='string' && /^[a-z]\d{1,2}$/i.test(item.word)
        && !sequences.includes(item.word.toUpperCase()),'请按用户提供的完整标注编号前缀指定，不能用模态、目录编号或匿名词码。')
      row.word=filenameWord(draft,item)
      row.role=item.role
    }
    const id=key(row)
    check(!seen.has(id),'同一范围只能指定一次，请核对重复的期相或用途规则。')
    seen.add(id)
    if (item[kind]==='auto') check(rules.delete(id),'没有该范围的人工指定，请核对原来的期相和目录范围。')
    else rules.set(id,row)
  }
  check(rules.size<=24,'本批次的期相或用途规则过多，请核对范围。')
  const result=[...rules.values()]
  check(!changed || result.every(r=>!previous.includes(r)),
    '本批数据有变动，原先的局部纠正不能自动沿用。请重新核对范围后确认或清除。')
  return result
}

// Repeated child folders under independently identifiable cases can be
// inventoried without naming the branches or joining across them.
function pendingBranch(draft,caseLevel,sequenceLevel,phaseRules) {
  const {files,levels,dicom}=draft.data
  const leaf=levels.at(-1), parent=levels.at(-2)
  if(dicom || sequenceLevel || !parent || caseLevel<0 || (caseLevel && caseLevel!==parent.level) ||
      parent.caseHints!==files || parent.groups<2 || leaf.directFiles!==files ||
      leaf.distinct<2 || leaf.groups!==parent.groups*leaf.distinct ||
      levelKeys.some(k=>k.endsWith('Hints') && leaf[k]))return
  const names=draft.groups.find(g=>g.level===leaf.level)?.names
  if(names?.length===leaf.distinct && names.some(name=>!phaseRules.some(r=>r.level===leaf.level && r.folder===name)))
    return leaf.level
}

export function compileLayout(draft, args, previousLayout,previousHash) {
  check(draft && draft.data.layoutId===args.layoutId && Date.now()<draft.expires,
    '结构摘要已经过期或不属于本会话。请重新探查结构。')
  // Codes are local to one probe. Re-bind prior words to the fresh dictionary
  // and run the same role and conflict checks as explicit mappings below.
  function currentCode(term,role) {
    const token=draft.data.tokens.find(t=>draft.dictionary.get(t.code)===term)
    check(token && (token.hint==='unknown'||token.hint===role),role==='mask'
      ? '原有标注词无法沿用。请核对本次词码并重新指定 maskCodes，确认清除时传空数组。'
      : '原有序列别名无法沿用。请核对本次词码并重新指定 aliases，确认清除时传空数组。')
    return token.code
  }
  const {caseLevel,labelLevel,sequenceLevel=previousLayout?.sequenceLevel??0,
    splitLevel=previousLayout?.splitLevel??0,
    splitOrder=splitLevel===previousLayout?.splitLevel?(previousLayout.splitOrder??[]):[],
    aliases=Object.entries(previousLayout?.aliases??{}).map(([term,modality])=>
      ({code:currentCode(term,modality),modality})),
    maskCodes=(previousLayout?.maskTokens??[]).map(term=>currentCode(term,'mask'))}=args
  const available=n=>Number.isInteger(n)&&n>0&&draft.data.levels.some(l=>l.level===n)
  const siteLayers=draft.data.levels.filter(l=>l.files===draft.data.files && l.siteHints===l.files &&
    (caseLevel>0 ? l.level<caseLevel : !l.directFiles) && l.level!==splitLevel && l.level!==labelLevel)
  const oldCenter=previousLayout?.centerLevel
  const centerLevel=args.centerLevel??(oldCenter && [splitLevel,labelLevel].includes(oldCenter) ? 0 :
    oldCenter??(siteLayers.length===1?siteLayers[0].level:0))
  check((centerLevel===0||available(centerLevel)) && (!centerLevel ||
    (centerLevel!==splitLevel && centerLevel!==labelLevel && (caseLevel<=0 || centerLevel<caseLevel)
      && (!sequenceLevel || centerLevel<sequenceLevel))),'中心层应位于病例层之前，不能同时作为分组、序列或划分。')
  const changed=previousHash!==undefined && previousHash!==draft.hash
  const oldPhases=previousLayout?.phaseRules??[], oldRoles=previousLayout?.roleRules??[]
  const phaseRules=scopedRules(draft,args.phaseRules,oldPhases,'phase',changed)
  const roleRules=scopedRules(draft,args.roleRules,oldRoles,'role',changed)
  for (const rule of phaseRules) {
    check(rule.level>caseLevel && ![centerLevel,labelLevel,splitLevel].includes(rule.level),
      '期相目录应在病例层之下，与标签和划分层分开。')
  }
  // Editing a phase definition must not silently transfer an old decision
  // about all files in that phase to a different set of directories.
  for (const rule of roleRules) if (rule.phase && oldRoles.includes(rule)) {
    const affected=rows=>rows.filter(r=>r.phase===rule.phase && (r.level!==rule.level || r.folder===rule.folder))
      .map(r=>JSON.stringify([r.level,r.folder])).sort()
    check(JSON.stringify(affected(oldPhases))===JSON.stringify(affected(phaseRules)),
      '期相目录变动会改变之前确认的文件用途范围，请同时重新确认或撤销该用途。')
  }
  check(caseLevel===-1||caseLevel===0||available(caseLevel),'病例层级不在当前结构中。')
  const selected=draft.data.levels.find(l=>l.level===caseLevel)
  check(!selected || selected.caseHints || selected.phaseHints!==selected.files,
    '所选层为采集期相。请以其上方的病例目录为病例层，序列层填 0，沿用本次 layoutId。')
  check(!selected || selected.caseHints || selected.timeHints!==selected.files,
    '所选层为访视时间点。请以其上方的病例目录为病例层，沿用本次 layoutId。')
  const uid=draft.data.levels.find(l=>l.uidHints>0&&l.uidHints===l.files&&l.files===l.directFiles)
  // An acquisition phase or timepoint may sit between the case and the
  // sequence. The scanner verifies each concrete path during organization.
  if(uid && caseLevel!==0){
    const between=draft.data.levels.filter(l=>l.level>caseLevel&&l.level<uid.level)
    check(caseLevel>0 && caseLevel<uid.level &&
      between.every(l=>l.phaseHints+l.timeHints+l.uidHints===l.files || phaseRules.some(r=>r.level===l.level)),
      'UID 层是序列目录。请选择其上方的病例层，跳过期相与访视层，序列层填 0，沿用本次 layoutId。')
  }
  check(labelLevel===0||available(labelLevel),'标签层级不在当前结构中。')
  check(sequenceLevel===0||available(sequenceLevel),'序列层级不在当前结构中。')
  check(!labelLevel||caseLevel<=0||labelLevel<caseLevel,'标签层必须在病例层之上。')
  check(!sequenceLevel||caseLevel<=0||sequenceLevel>caseLevel,'序列目录必须位于病例目录内。')
  check(!labelLevel||!sequenceLevel||labelLevel<sequenceLevel,'标签层和序列层冲突。')
  check(splitLevel===0||available(splitLevel),'数据划分层级不在当前结构中。')
  check(!splitLevel || (splitLevel!==labelLevel && (caseLevel<=0 || splitLevel<caseLevel)
    && (!sequenceLevel || splitLevel<sequenceLevel)),'数据划分层应在病例层之上，与疾病标签分开。')
  check(Array.isArray(splitOrder),'数据划分顺序无效。')
  if(splitOrder.length){
    const names=draft.groups.find(g=>g.level===splitLevel)?.names
    check(names && names.length===splitOrder.length && new Set(splitOrder).size===names.length
      && splitOrder.every(v=>['train','validation','test'].includes(v)),
      '请按照右栏本次显示的目录顺序，逐一确认训练、验证或测试划分。')
  }
  check(Array.isArray(aliases)&&Array.isArray(maskCodes)&&aliases.length+maskCodes.length<=24,'映射条目无效。')
  const used=new Set()
  function word(code,role) {
    const t=draft.data.tokens.find(t=>t.code===code)
    check(t && (t.hint==='unknown'||t.hint===role) && draft.dictionary.has(code) && !used.has(code),
      '请核对本次结构摘要的词码和用途，每个词码仅用一次。')
    used.add(code)
    return draft.dictionary.get(code)
  }
  const mappings=aliases.map(a=>{
    check(a && typeof a==='object' && Object.keys(a).length===2 &&
      Object.hasOwn(a,'code') && Object.hasOwn(a,'modality') && sequences.includes(a.modality),'影像词码映射无效。')
    return [word(a.code,a.modality),a.modality]
  })
  const maskTokens=maskCodes.map(c=>word(c,'mask')), mapped=Object.fromEntries(mappings)
  for (const {folder} of phaseRules) {
    const term=fold(folder)
    check(!reservedPhaseFolder(folder) && !maskTokens.includes(term) && !Object.hasOwn(mapped,term),
      '期相目录与已有的序列、标注、访视或期相含义冲突，请核对。')
  }
  const globalWords=new Set(roleRules.filter(r=>!r.phase && !r.level).map(r=>r.word))
  check(roleRules.every(r=>!(r.phase || r.level) || !globalWords.has(r.word)),
    '同一文件名词不能同时指定整批和局部用途，请明确保留的范围。')
  check(roleRules.every(r=>!maskTokens.includes(r.word)),
    '同一文件名词已用于整批标注。请先核对全局标注词，仅保留需要的范围。')
  const pendingLevel=pendingBranch(draft,caseLevel,sequenceLevel,phaseRules)
  return {caseLevel,labelLevel,sequenceLevel,...(splitLevel?{splitLevel}:{}),
    ...(centerLevel || args.centerLevel===0 || previousLayout?.centerLevel===0 ? {centerLevel}:{}),
    ...(pendingLevel?{pendingLevel}:{}),
    ...(splitOrder.length?{splitOrder:[...splitOrder]}:{}),
    ...(phaseRules.length?{phaseRules}:{}),...(roleRules.length?{roleRules}:{}),
    aliases:mapped,maskTokens}
}
