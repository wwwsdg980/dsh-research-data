// This module receives the scanner's in-memory list. Only profile can leave
// the host. Keys in dictionary are scoped to this one inventory.
const MAX_LEVELS=10, MAX_PATTERNS=24, MAX_CODES=24, MAX_PATTERN_LENGTH=160
const modalities = new Set('T1 T1C T1CE T2 T2F FLAIR DWI ADC CT PET SWI PD T2STAR MRA DCE MR MRI'.split(' '))
const known = new Map([...modalities].map(m=>[m.toLowerCase(),m]))
for (const [k,v] of [['t1w','T1'],['t2w','T2'],['t1wce','T1CE']]) known.set(k,v)
for (const word of 'mask masks seg segmentation segmentations label labels roi rois dseg labelstr annotation annotations 勾画 标注 分割 掩膜'.split(' ')) known.set(word,'MASK')
for (const word of 'image images img imgs imagestr imagests scans dicom nifti 影像 图像 原图'.split(' ')) known.set(word,'IMAGE')
for (const word of ['hgg','lgg']) known.set(word,word.toUpperCase())

// Hints are possible roles, not confirmed aliases. Unlike the engine's known
// terms these still require evidence in two separate cases and a local lookup.
const hints = new Map()
for (const [hint,words] of [
  ['mask','contour contours voi outline groundtruth segm labelled 标记 轮廓 靶区'],
  ['image','scan volume original 原始图像'],
  ['T1CE','t1post t1gd t1gad cet1 t1enhanced'],['T2F','t2flair'],['ADC','adcmap'],['DWI','diffusion']
]) for (const word of words.split(' ')) hints.set(word,hint)

const site = /^(?:center|centre|site|hospital|institution|中心|医院|院区)/
const time = /^(?:ses|session|visit|tp|timepoint)[-_]?[a-z0-9]+$/
const caseId = /^(?:case|patient|subject|sub)[-_]?[a-z0-9]+(?=$|[_\-. ])|^[a-z]{0,5}\d+(?=$|[_\-. ])/
const fold = s=>s.toLowerCase().replaceAll('ß','ss').replaceAll('ς','σ')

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
  if (directory && time.test(text)) return {words:['TIME']}
  const prefix = text.match(caseId)?.[0]
  const id = prefix && !known.has(prefix) && !hints.has(prefix) && !time.test(prefix) ? prefix : ''
  const words = text.slice(id.length).split(/[_\-. ]+/).filter(Boolean).map(wordOf)
  if (id) words.unshift('CASE')
  return {id,words:words.length ? words : ['UNK']}
}

function parse(file) {
  const path = fold(file.path).split(/[\\/]/)
  const stem = path.pop().replace(/\.(?:nii(?:\.gz)?|dcm|dicom|ima)$/,'')
  const dirs = path.map(text=>part(text,true))
  const name = part(stem,false)
  const dicom = file.format==='DICOM'
  if (/^\d$/.test(path[0]) && (dirs[1]?.id || (!dicom && name.id))) dirs[0]={words:['CLASS']}

  // Count a candidate at most once per case, even across visits and multiple
  // slices. A DICOM instance number is never evidence of a different case.
  let id = dirs.find(d=>d.id)?.id || (!dicom && name.id)
  if (!id) {
    const i = dirs.findIndex(d=>d.words.every(w=>typeof w==='object' && !hints.has(w.word)))
    if (i>=0) {
      id=path[i]
      dirs[i]={words:['CASE']}
    }
  }
  return {path,dirs,name,id,dicom}
}

function levelStats(level) {
  return {level,distinct:new Set(),groups:new Set(),files:0,directFiles:0,caseHints:0,uidHints:0,
    siteHints:0,timeHints:0,classHints:0,sequenceHints:0,maskHints:0,imageHints:0}
}

function collect(row,levels,candidates) {
  const {path,dirs,name,id,dicom}=row
  const seen = new Map()
  function observe(words,location) {
    if (!id) return
    for (const token of words) if (typeof token==='object') {
      seen.set(token.word,(seen.get(token.word)||0)|location)
    }
  }
  let prefix=''
  for (let i=0;i<dirs.length;i++) {
    const {words}=dirs[i]
    observe(words,1)
    if (i>=MAX_LEVELS) continue
    const r=levels[i]??=levelStats(i+1)
    prefix+='/'+path[i]
    r.distinct.add(path[i])
    r.groups.add(prefix)
    r.files++
    if (i===dirs.length-1) r.directFiles++
    if (words.includes('CASE')) r.caseHints++
    if (words.includes('UID')) r.uidHints++
    if (words.includes('SITE')) r.siteHints++
    if (words.includes('TIME')) r.timeHints++
    if (words.some(w=>w==='HGG'||w==='LGG'||w==='CLASS')) r.classHints++
    if (words.some(w=>modalities.has(w))) r.sequenceHints++
    if (words.includes('MASK')) r.maskHints++
    if (words.includes('IMAGE')) r.imageHints++
  }
  if (!dicom) observe(name.words,2)
  for (const [word,location] of seen) {
    let c=candidates.get(word)
    if (!c) {
      c={count:0,cases:new Set(),directoryFiles:0,nameFiles:0}
      candidates.set(word,c)
    }
    c.count++
    c.cases.add(id)
    if (location&1) c.directoryFiles++
    if (location&2) c.nameFiles++
  }
}

function template({dirs,name,dicom},codes) {
  function render({words}) {
    const result=[]
    for (const w of words) {
      const value=typeof w==='string' ? w : codes.get(w.word)||'UNK'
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
  let dicom=0
  for (const file of files) {
    if (file.format==='DICOM') dicom++
    collect(parse(file),levels,candidates)
  }
  const ranked=[...candidates].filter(([,c])=>c.cases.size>=2)
    .sort((a,b)=>b[1].cases.size-a[1].cases.size || b[1].count-a[1].count)
  const tokens=ranked.slice(0,MAX_CODES).map(([word,c],i)=>{
    const code='K'+(i+1)
    dictionary.set(code,word)
    codes.set(word,code)
    return {code,count:c.count,cases:c.cases.size,directoryFiles:c.directoryFiles,
      nameFiles:c.nameFiles,hint:hints.get(word)||'unknown'}
  })
  // A second pass avoids retaining complete parsed paths or a template per
  // slice in memory. No raw paths or word keys are copied into profile.
  const counts=new Map()
  for (const file of files) {
    const pattern=template(parse(file),codes)
    counts.set(pattern,(counts.get(pattern)||0)+1)
  }
  const patterns=[...counts].map(([pattern,count])=>({pattern,count}))
    .sort((a,b)=>b.count-a.count).slice(0,MAX_PATTERNS)
  const profile={files:files.length,nifti:files.length-dicom,dicom,
    levels:levels.map(r=>({...r,distinct:r.distinct.size,groups:r.groups.size})),patterns,tokens}
  return {profile,dictionary}
}
