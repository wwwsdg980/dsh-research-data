// This module receives the scanner's in-memory list. Only profile can leave
// the host. Keys in dictionary are scoped to this one inventory.
const MAX_LEVELS=10, MAX_PATTERNS=24, MAX_CODES=24, MAX_PATTERN_LENGTH=160
const modalities = new Set('T1 T1C T1CE T2 T2F FLAIR DWI ADC CT PET SWI PD T2STAR MRA DCE MR MRI'.split(' '))
const known = new Map([...modalities].map(m=>[m.toLowerCase(),m]))
for (const [k,v] of [['t1w','T1'],['t2w','T2'],['t1wce','T1CE']]) known.set(k,v)
for (const word of 'mask masks seg segmentation segmentations label labels roi rois dseg labelstr annotation annotations 勾画 标注 分割 掩膜'.split(' ')) known.set(word,'MASK')
for (const word of 'image images img imgs imagestr imagests scans dicom nifti 影像 图像 原图'.split(' ')) known.set(word,'IMAGE')
for (const word of ['hgg','lgg']) known.set(word,word.toUpperCase())

// Only fixed symbols can leave the host. A phase is neither a modality nor a
// study, and a dataset partition must stay distinct from a clinical class.
const phases = new Set(['ARTERIAL','VENOUS','PORTAL','PLAIN','DELAYED'])
export const acquisitionPhases = Object.freeze([...phases].map(v=>v.toLowerCase()))
const splits = new Set(['TRAIN','VALIDATION','TEST'])
const classes = new Set(['HGG','LGG','CLASS','BENIGN','MALIGNANT'])
const timepoints = new Set(['TIME','PREOP','POSTOP'])
for (const [symbol,terms] of [
  ['ARTERIAL','动脉期 动脉 arterial'], ['VENOUS','静脉期 静脉 venous'],
  ['PORTAL','门静脉期 门脉期 门脉 portal'], ['PLAIN','平扫期 平扫 plain noncontrast'],
  ['DELAYED','延迟期 延迟 delayed'],
  ['TRAIN','训练集 训练 train training 训练数据'], ['VALIDATION','验证集 验证 validation valid val'],
  ['TEST','测试集 测试 test testing'], ['BENIGN','良性 benign'], ['MALIGNANT','恶性 malignant'],
  ['PREOP','术前 preop preoperative'], ['POSTOP','术后 postop postoperative']
]) for (const term of terms.split(' ')) known.set(term,symbol)

// Naming evidence is not confirmation. These terms still need a local
// reference for the user's eventual decision about actual segmentation data.
const possibleMasks = new Map([
  ['瘤体','TUMOR'],['肿瘤','TUMOR'],['tumor','TUMOR'],['tumour','TUMOR'],
  ['病灶','LESION'],['lesion','LESION'],['瘤周','PERITUMOR'],
  ['轮廓','ROI'],['靶区','ROI'],['contour','ROI']
])
export const maskConcepts = Object.freeze([...new Set(possibleMasks.values())])
// Match the engine's full role token. Group margins for the anonymous
// concept only. An explicit distance remains selectable as a literal word.
const roleWord = word=>/^瘤周[0-9]+(?:mm|毫米)$/.test(word)?'瘤周':word
export const maskConcept = word=>possibleMasks.get(roleWord(word))||''
export const candidateKinds = Object.freeze([...maskConcepts,'MULTIPLE','UNSPECIFIED'])
// Only classify candidates left in the checked inventory. A probe counts
// filename patterns before the worker has excluded companion files.
export function candidateKind(file) {
  const name=fold(file.path?.split(/[\\/]/).at(-1)||'')
  const concepts=new Set(name.split(/[_\-. ]+/).map(maskConcept).filter(Boolean))
  return concepts.size>1?'MULTIPLE':concepts.values().next().value||'UNSPECIFIED'
}
export const semanticSymbols = Object.freeze([...phases,...splits,...classes,...timepoints,...maskConcepts])

// Unknown names require evidence in two separate cases and a local lookup.
// A fixed concept is safe to report even when examining a single example.
const hints = new Map()
for (const [hint,words] of [
  ['mask','contour contours voi outline groundtruth segm labelled 标记 轮廓 靶区'],
  ['image','scan volume original 原始图像'],
  ['T1CE','t1post t1gd t1gad cet1 t1enhanced'],['T2F','t2flair'],['ADC','adcmap'],['DWI','diffusion']
]) for (const word of words.split(' ')) hints.set(word,hint)
for (const word of possibleMasks.keys()) hints.set(word,'mask')

const site = /^(?:center|centre|site|hospital|institution|中心|医院|院区)|(?:医院|院区|中心)$/
// Keep the same ID and visit boundaries as engine/ra_core.py. Visit dates
// are projected as TIME only, never as a literal date or an extra case.
const time = /^(?:(?:session|ses|visit|tp|timepoint)[-_]?[a-z0-9]+|(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$/
const visitPart = /(^|[_\-. ])((?:session|ses|visit|tp|timepoint)[-_][a-z0-9]+|(?:pre|post)[-_]op(?:erative)?|(?:19|20)\d{2}[-_.]?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12]\d|3[01]))(?=$|[_\-. ])/g
const caseId = /^(?:(?:case|patient|subject|sub)[-_]?[a-z0-9]+|(?:[a-z]{1,12}[-_.]?)?\d+)(?=$|[_\-. ])/
export const fold = s=>s.toLowerCase().replaceAll('ß','ss').replaceAll('ς','σ')

// A string in a template is always a constant from this module. Untrusted
// words remain objects until replaced by a generated code or a placeholder.
function wordOf(word) {
  if (known.has(word)) return known.get(word)
  if (time.test(word)) return 'TIME'
  if (site.test(word)) return 'SITE'
  if (hints.has(word)) return {word}
  if (caseId.test(word) || /\d/.test(word)) return 'CASE'
  return /^\p{L}{2,32}$/u.test(word) ? {word} : 'UNK'
}

function part(text, directory) {
  if (directory && text.length<=64 && /^[012](?:\.\d+){3,}$/.test(text)) return {words:['UID']}
  if (directory && site.test(text)) return {words:['SITE']}
  text=text.replace(/(^|[_\-. ])((?:19|20)\d{2})年(0?[1-9]|1[0-2])月(0?[1-9]|[12]\d|3[01])日(?=$|[_\-. ])/g,
    (_,sep,y,m,d)=>sep+y+m.padStart(2,'0')+d.padStart(2,'0'))
  text=text.replace(visitPart,(_,sep,word)=>sep+word.replace(/[_\-.]/g,''))
  if (directory && time.test(text)) return {words:['TIME']}
  // Short, repeated folder names can distinguish branches. Never reveal
  // their spelling or infer a phase from position or alphabetical order.
  if (directory && /^\p{L}$/u.test(text)) return {words:[{word:text}]}
  const prefix = text.match(caseId)?.[0]
  const first = prefix?.split(/[_\-.]/,1)[0]
  const id = prefix && !known.has(first) && !hints.has(first) && !time.test(prefix) ? prefix : ''
  const words = text.slice(id.length).split(/[_\-. ]+/).filter(Boolean).map(w=>wordOf(directory?w:roleWord(w)))
  if (id) words.unshift('CASE')
  return {id,words:words.length ? words : ['UNK']}
}

// Match the engine's reserved acquisition, visit, modality and role folders
// before treating an opaque name as a project-specific phase.
export function reservedPhaseFolder(folder) {
  const text=fold(folder), symbol=known.get(text)
  if (modalities.has(symbol) || phases.has(symbol) || symbol==='MASK' || symbol==='IMAGE') return true
  const {words}=part(text,true)
  return words.length===1 && timepoints.has(words[0])
}

function parse(file) {
  // Keep exact local directory names for ordering and for counting paths.
  // Only the semantic comparisons use a folded spelling.
  const path = file.path.split(/[\\/]/)
  const stem = fold(path.pop()).replace(/\.(?:nii(?:\.gz)?|dcm|dicom|ima)$/,'')
  const dirs = path.map(text=>part(fold(text),true))
  const dicom = file.format==='DICOM'
  // A compact DICOM bucket represents instance paths, not a single stem.
  // Neither UID nor instance name should become a series or patient hint.
  const name = dicom && file.instances ? {words:['UNK']} : part(stem,false)
  if (/^\d$/.test(path[0]) && (dirs[1]?.id || (!dicom && name.id))) dirs[0]={words:['CLASS']}

  // Count a candidate at most once per case, even across visits and multiple
  // slices. A DICOM instance number is never evidence of a different case.
  let id = dirs.find(d=>d.id)?.id || (!dicom && name.id)
  if (!id) {
    // Two anonymous levels cannot tell us which is a cohort and which is an
    // individual. Keep their distinct counts without inventing an ID level.
    const opaque = d=>d.words.every(w=>w==='UNK' || (typeof w==='object' && !hints.has(w.word)))
    const i = dirs.findIndex(opaque)
    if (i>=0 && !dirs.slice(i+1).some(opaque)) {
      id=fold(path[i])
      dirs[i]={words:['CASE']}
    }
  }
  const weight=dicom?file.instances??1:1
  if(!Number.isSafeInteger(weight)||weight<1)throw Error('无效的 DICOM 清点数量。')
  return {path,dirs,name,id,dicom,stem,weight,empty:!!file.zeroByte,usable:!file.sidecar&&!file.zeroByte}
}

function levelStats(level) {
  return {level,distinct:new Set(),groups:new Map(),branches:new Map(),files:0,directFiles:0,caseHints:0,uidHints:0,
    siteHints:0,timeHints:0,classHints:0,sequenceHints:0,maskHints:0,imageHints:0,phaseHints:0,splitHints:0}
}

const DICOM=1, NIFTI=2, ARTERIAL=4, VENOUS=8
const BASE_HINT=16, MASK_HINT=32, STEM_MATCH=64, MULTIPLE_CHILDREN=128, EMPTY=256, NONEMPTY=512
// Prefixes, child names and subject stems stay local. A repeated layout
// helps select a grouping hypothesis. It is never a pairing decision.
function summarizeLevel({branches,...row}) {
  let mixedGroups=0,niftiOnlyGroups=0,dicomOnlyGroups=0,dualPhaseGroups=0
  let imageAndMaskHints=0,stemMatches=0,branchedGroups=0,repeatedBranches=0
  let zeroOnlyGroups=0,partialZeroGroups=0
  const seen=new Map()
  for(const children of branches.values()){
    if(children.size<2)continue
    const shape=JSON.stringify([...children].sort())
    seen.set(shape,(seen.get(shape)||0)+1)
  }
  for(const count of seen.values())if(count>1)repeatedBranches+=count
  for (const flags of row.groups.values()) {
    if ((flags & (BASE_HINT|MASK_HINT))===(BASE_HINT|MASK_HINT)) imageAndMaskHints++
    if(flags & EMPTY) {
      if(flags & NONEMPTY)partialZeroGroups++
      else zeroOnlyGroups++
    }
    if (flags & STEM_MATCH)stemMatches++
    if (flags & MULTIPLE_CHILDREN)branchedGroups++
    if ((flags & (DICOM|NIFTI))===(DICOM|NIFTI)) mixedGroups++
    else if (flags & DICOM) dicomOnlyGroups++
    else niftiOnlyGroups++
    if ((flags & (ARTERIAL|VENOUS))===(ARTERIAL|VENOUS)) dualPhaseGroups++
  }
  return {...row,distinct:new Set([...row.distinct].map(fold)).size,groups:row.groups.size,
    mixedGroups,niftiOnlyGroups,dicomOnlyGroups,dualPhaseGroups,imageAndMaskHints,stemMatches,branchedGroups,repeatedBranches,zeroOnlyGroups,partialZeroGroups}
}

function collect(row,levels,candidates) {
  const {path,dirs,name,id,dicom,weight}=row
  const seen = new Map()
  function observe(words,location) {
    for (const token of words) if (typeof token==='object' && (id || possibleMasks.has(token.word))) {
      seen.set(token.word,(seen.get(token.word)||0)|location)
    }
  }
  const symbols=dirs.flatMap(d=>d.words).concat(name.words)
  const mask=!dicom && symbols.some(w=>w==='MASK'||hints.get(w.word)==='mask')
  const base=dicom || (!mask && symbols.some(w=>w==='IMAGE'||modalities.has(w)))
  let prefix=''
  for (let i=0;i<dirs.length;i++) {
    const {words}=dirs[i]
    observe(words,1)
    if (i>=MAX_LEVELS) continue
    const r=levels[i]??=levelStats(i+1)
    prefix+='/'+path[i]
    r.distinct.add(path[i])
    // Count candidate directories, including those containing only sidecars.
    // Direct children only, so separate visits cannot make up a dual phase.
    let flags=dicom?DICOM:NIFTI
    const child=dirs[i+1]?.words
    if (child?.length===1 && child[0]==='ARTERIAL') flags|=ARTERIAL
    if (child?.length===1 && child[0]==='VENOUS') flags|=VENOUS
    if(row.empty)flags|=EMPTY
    if(row.usable) {
      flags|=NONEMPTY
      if(base)flags|=BASE_HINT
      if(mask)flags|=MASK_HINT
      const directory=fold(path[i])
      if(!dicom && (row.stem===directory || (row.stem.startsWith(directory) && /[-._ ]/.test(row.stem[directory.length]))))
        flags|=STEM_MATCH
      if(child) {
        let values=r.branches.get(prefix)
        if(!values)r.branches.set(prefix,values=new Set())
        values.add(fold(path[i+1]))
        if(values.size>=2)flags|=MULTIPLE_CHILDREN
      }
    }
    r.groups.set(prefix,(r.groups.get(prefix)||0)|flags)
    r.files+=weight
    if (i===dirs.length-1) r.directFiles+=weight
    if (words.includes('CASE')) r.caseHints+=weight
    if (words.includes('UID')) r.uidHints+=weight
    if (words.includes('SITE')) r.siteHints+=weight
    if (words.some(w=>timepoints.has(w))) r.timeHints+=weight
    if (words.some(w=>classes.has(w))) r.classHints+=weight
    if (words.some(w=>phases.has(w))) r.phaseHints+=weight
    if (words.some(w=>splits.has(w))) r.splitHints+=weight
    if (words.some(w=>modalities.has(w))) r.sequenceHints+=weight
    if (words.includes('MASK')) r.maskHints+=weight
    if (words.includes('IMAGE')) r.imageHints+=weight
  }
  if (!dicom) observe(name.words,2)
  // These counts describe naming evidence only. Count each NIfTI filename
  // once, excluding unknown or conflicting phases and directory-only hits.
  let phase=''
  if (!dicom && seen.size) {
    const evidence=new Set([...path.map(p=>known.get(fold(p))),...name.words].filter(w=>phases.has(w)))
    if (evidence.size===1) phase=[...evidence][0].toLowerCase()
  }
  for (const [word,location] of seen) {
    let c=candidates.get(word)
    if (!c) {
      c={count:0,cases:new Set(),directoryFiles:0,nameFiles:0,phaseFiles:new Map()}
      candidates.set(word,c)
    }
    c.count+=weight
    if (id) c.cases.add(id)
    if (location&1) c.directoryFiles+=weight
    if (location&2) c.nameFiles+=weight
    if ((location&2) && phase) c.phaseFiles.set(phase,(c.phaseFiles.get(phase)||0)+1)
  }
}

function template({dirs,name,dicom},codes) {
  function render({words}) {
    const result=[]
    for (const w of words) {
      const value=typeof w==='string' ? w : possibleMasks.get(w.word)||codes.get(w.word)||'UNK'
      if (result.at(-1)===value) continue
      if (result.length===6) {result.push('MORE'); break}
      result.push(value)
    }
    return result.join('_')
  }
  const parts=dirs.slice(0,MAX_LEVELS).map(render)
  if (dirs.length>MAX_LEVELS) parts.push('MORE')
  parts.push(render(name)+(dicom ? '.dcm' : '.nii'))
  // Truncate on a component boundary so even very long templates remain
  // composed exclusively of allowlisted symbols. Preserve the filename.
  while (parts.join('/').length>MAX_PATTERN_LENGTH) parts.splice(-3,2,'MORE')
  return parts.join('/')
}

export function buildLayoutProfile(files) {
  const levels=[], candidates=new Map(), dictionary=new Map(), codes=new Map()
  let dicom=0,nifti=0,candidateMasks=0,candidateMaskSidecars=0
  for (const file of files) {
    const row=parse(file)
    if (row.dicom) dicom+=row.weight
    else {
      nifti++
      if(row.name.words.some(w=>possibleMasks.has(w.word))) {
        candidateMasks++
        if (file.sidecar) candidateMaskSidecars++
      }
    }
    collect(row,levels,candidates)
  }
  const ranked=[...candidates].filter(([word,c])=>possibleMasks.has(word)||c.cases.size>=2)
    .sort((a,b)=>Number(possibleMasks.has(b[0]))-Number(possibleMasks.has(a[0])) ||
      b[1].cases.size-a[1].cases.size || b[1].count-a[1].count)
  const tokens=ranked.slice(0,MAX_CODES).map(([word,c],i)=>{
    const code='K'+(i+1)
    dictionary.set(code,word)
    codes.set(word,code)
    return {code,concept:possibleMasks.get(word)||'',count:c.count,cases:c.cases.size,directoryFiles:c.directoryFiles,
      nameFiles:c.nameFiles,hint:hints.get(word)||'unknown',
      phaseFiles:[...c.phaseFiles].map(([phase,count])=>({phase,count}))}
  })
  // A second pass avoids retaining complete parsed paths or a template per
  // slice in memory. No raw paths or word keys are copied into profile.
  const counts=new Map()
  for (const file of files) {
    const row=parse(file)
    const pattern=template(row,codes)
    counts.set(pattern,(counts.get(pattern)||0)+row.weight)
  }
  const patterns=[...counts].map(([pattern,count])=>({pattern,count}))
    .sort((a,b)=>b.count-a.count).slice(0,MAX_PATTERNS)
  const profile={files:nifti+dicom,nifti,dicom,candidateMasks,candidateMaskSidecars,
    levels:levels.map(summarizeLevel),patterns,tokens}
  // Local only. The UI and a user's explicit split order share this ordering.
  const groups=levels.filter(r=>r.distinct.size<=MAX_CODES)
    .map(r=>({level:r.level,names:[...r.distinct].sort()}))
  return {profile,dictionary,groups}
}
