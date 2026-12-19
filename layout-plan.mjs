// The host retains the original token dictionary. Only this bounded projection
// may reach DSH's agent, including for programmatic (non-rendered) tool calls.
import {randomUUID} from 'node:crypto'
import {buildLayoutProfile,maskConcepts,semanticSymbols} from './layout-profile.mjs'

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
const sidecarKeys = ['nifti','dicom','folders','other']
const extras = {emptyDicom:0,emptyNifti:0,candidateMasks:0,candidateMaskSidecars:0}
const tokenKeys = ['count','cases','directoryFiles','nameFiles']
const numeric = (row,keys)=>Object.fromEntries(keys.map(k=>{check(positive(row[k]));return [k,row[k]]}))
const ints = keys=>Object.fromEntries(keys.map(k=>[k,{type:'integer'}]))
const object = properties=>({type:'object',properties,additionalProperties:false,required:Object.keys(properties)})
const list = properties=>({type:'array',items:object(properties)})
export const profileSchema = object({
  layoutId:{type:'string'},...ints(['files','nifti','dicom','blocked',...Object.keys(extras)]),
  sidecars:object(ints(sidecarKeys)),
  levels:list(ints(levelKeys)),patterns:list({pattern:{type:'string'},count:{type:'integer'}}),
  tokens:list({code:{type:'string'},hint:{type:'string'},concept:{type:'string',enum:['',...maskConcepts]},...ints(tokenKeys)})
})

export function publicProfile(p) {
  check(typeof p?.layoutId==='string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(p.layoutId))
  check(Array.isArray(p.levels)&&p.levels.length<=12&&Array.isArray(p.patterns)&&p.patterns.length<=24&&
    Array.isArray(p.tokens)&&p.tokens.length<=24)
  const tokens=p.tokens.map(t=>{
    check(typeof t.code==='string'&&codePattern.test(t.code)&&sequenceHints.has(t.hint))
    const concept=t.concept??''
    check(concept==='' || (t.hint==='mask' && maskConcepts.includes(concept)))
    return {code:t.code,hint:t.hint,concept,...numeric(t,tokenKeys)}
  })
  const codes=new Set(tokens.map(t=>t.code))
  return {
    layoutId:p.layoutId,...numeric(p,['files','nifti','dicom','blocked']),tokens,
    ...numeric({...extras,...p},Object.keys(extras)),
    sidecars:numeric({nifti:0,dicom:0,folders:0,other:0,...p.sidecars},sidecarKeys),
    levels:p.levels.map(row=>numeric(row,levelKeys)),
    patterns:p.patterns.map(({pattern,count})=>{
      check(typeof pattern==='string'&&pattern.length<=160&&/\.(nii|dcm)$/.test(pattern)&&positive(count))
      check(pattern.slice(0,-4).split(/[_/]/).every(term=>words.has(term)||codes.has(term)))
      return {pattern,count}
    })
  }
}

export function createDraft(root, snapshot) {
  const {profile,dictionary,groups}=buildLayoutProfile(snapshot.files)
  check(profile.files,'目录中没有支持的影像。请核对目录或影像格式。')
  check(/^[0-9a-f]{64}$/.test(snapshot.layoutHash))
  const emptyDicom=snapshot.files.filter(f=>f.zeroByte&&f.format==='DICOM').length
  const emptyNifti=snapshot.files.filter(f=>f.zeroByte&&f.format==='NIfTI').length
  const data=publicProfile({...profile,emptyDicom,emptyNifti,sidecars:snapshot.sidecars,
    layoutId:randomUUID(),blocked:snapshot.blocked||0})
  return {data,root,dictionary,groups,hash:snapshot.layoutHash,expires:Date.now()+15*60*1000}
}

export function compileLayout(draft, args, previousLayout) {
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
      between.every(l=>l.phaseHints+l.timeHints+l.uidHints===l.files),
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
  return {caseLevel,labelLevel,sequenceLevel,...(splitLevel?{splitLevel}:{}),
    ...(splitOrder.length?{splitOrder:[...splitOrder]}:{}),
    aliases:Object.fromEntries(mappings),maskTokens:maskCodes.map(c=>word(c,'mask'))}
}
