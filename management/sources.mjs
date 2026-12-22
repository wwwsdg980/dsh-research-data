// Absolute paths and file hashes belong to the host. The agent receives counts.
import {randomUUID,createHash} from 'node:crypto'
import path from 'node:path'

export class DatasetError extends Error {}
export function ensure(ok,message) {
  if(!ok)throw new DatasetError(message)
}
export const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const fileKey=f=>f.source+'/'+f.path
export const normalized=s=>s.normalize('NFC').toLowerCase()
export const sameRoot=(a,b)=>path.relative(a,b)===''
export function nameOf(value,fallback) {
  const name=(value??fallback??'').trim()
  ensure(name.length && name.length<=96 && !/[\p{C}\\/]/u.test(name),'请提供简短的名称，不含路径。')
  return name
}
export function source(root,kind,info={}) {
  const stripLevels=info.stripLevels??0
  ensure(Number.isInteger(stripLevels)&&stripLevels>=0&&stripLevels<=6,'请核对要略过的批次目录层数。')
  const s={id:randomUUID(),root,kind,stripLevels,addedAt:new Date().toISOString()}
  if(kind==='result') {
    s.method=nameOf(info.method,'外部处理')
    s.modelVersion=nameOf(info.modelVersion,'版本未提供')
  }
  return s
}
function resultName(rel,ref,ids) {
  // Preserve the entire patient/visit stem. The injected role is only for
  // the local viewer, never evidence that this is an accepted annotation.
  const parts=rel.split('/')
  const file=parts.pop(), suffix=file.match(/\.nii(?:\.gz)?$/i)[0]
  // Remove an explicit processing suffix only from the synthetic display
  // name. Preserve patient components, phases and visits as matching evidence.
  const raw=file.slice(0,-suffix.length)
  const stem=raw.replace(/[-_. ](?:pred(?:iction|icted)?|output|预测|预测结果)$/i,'')||raw
  if(!parts.length) {
    const matches=ids.filter(id=>!id.includes('/') && (id===stem ||
      stem.startsWith(id) && /[-_. ]/.test(stem[id.length])))
    if(matches.length===1)parts.push(matches[0])
  }
  const code=hash(ref).slice(0,18).replace(/[0-9a-f]/g,v=>String.fromCharCode(97+parseInt(v,16)))
  return [...parts,stem+'_mask_ext'+code+suffix].join('/')
}
function noCollision(entries,logical) {
  ensure(!entries.has(normalized(logical)),'当前目录与外部标注的逻辑路径冲突，请核对来源。')
}
export function resolveIndex(sources,inventory,ids=[],resolutions={}) {
  const bySource=new Map(sources.map(s=>[s.id,s])), active=new Map(), seen=new Map()
  const files=[], outputs=[]
  for(const item of inventory.files) {
    const source=bySource.get(item.source), ref=fileKey(item)
    const parts=item.path.split('/')
    const f={...item,logical:item.path,status:'active'}
    if(item.format==='table') { f.status='table';files.push(f);continue }
    ensure(parts.length>source.stripLevels,'略过的目录层级超出实际文件位置，未应用更新。')
    f.logical=parts.slice(source.stripLevels).join('/')
    if(source.kind==='result'){
      f.logical=resultName(f.logical,ref,ids)
      f.status='result'
      outputs.push(f)
      continue
    }
    const slot=normalized(f.logical)
    const prior=active.get(slot)
    if(!prior)active.set(slot,f)
    else {
      f.original=fileKey(prior)
      // Use the authoritative slot spelling to attach conflicts to the
      // original case. Keep the incoming physical path for audit.
      f.logical=prior.logical
      // Only repeated material at the same logical slot is deduplicated.
      // Matching content across subjects or visits is evidence, not identity.
      if(f.sha256===prior.sha256)f.status='duplicate'
      else {
        f.conflictId=hash([fileKey(prior),prior.sha256,ref,f.sha256])
        f.status=resolutions[f.conflictId]==='keep'?'retained':'conflict'
      }
    }
    if(!item.sidecar && item.stamp[0]!=='0') {
      const other=seen.get(item.sha256)
      if(other && other!==f.original)f.match=other
      else if(!other)seen.set(item.sha256,ref)
    }
    files.push(f)
  }
  for(const f of outputs) {
    noCollision(active,f.logical)
    active.set(normalized(f.logical),f)
    files.push(f)
  }
  return {sources,...inventory,files}
}
export const baseFiles=index=>index.files.filter(f=>f.status==='active')
export function stableFiles(before,after) {
  const identity=index=>new Map(baseFiles(index).map(f=>[f.logical,fileKey(f)+':'+f.sha256]))
  const old=identity(before), next=identity(after)
  return path=>old.has(path)&&old.get(path)===next.get(path)
}
export const engineIndex=index=>({treeHash:index.treeHash,sources:index.sources,
  files:index.files.filter(f=>['active','result','table'].includes(f.status))})
export function changes(before,after) {
  const old=new Map((before?.files??[]).map(f=>[fileKey(f),f]))
  const entries=[]
  for(const f of after.files){
    const key=fileKey(f)
    const prev=old.get(key)
    old.delete(key)
    const kind=!prev?'added':prev.sha256!==f.sha256?'modified':
      prev.status!==f.status?'reclassified':JSON.stringify(prev.stamp)!==JSON.stringify(f.stamp)?'touched':null
    if(kind)entries.push({kind,key,logical:f.logical,path:f.path,source:f.source,status:f.status,
      ...(prev?{before:prev.sha256}:{}),after:f.sha256})
  }
  for(const [key,f] of old)entries.push({kind:'removed',key,logical:f.logical,path:f.path,source:f.source,before:f.sha256})
  const count=k=>entries.filter(r=>r.kind===k).length
  const status=v=>entries.filter(r=>r.status===v).length
  return {entries,added:count('added'),modified:count('modified'),removed:count('removed'),
    touched:count('touched'),reclassified:count('reclassified'),duplicates:status('duplicate'),
    conflicts:status('conflict'),results:status('result'),tables:status('table')}
}

export function annotateSources(data,index,caseByFile) {
  const rows=new Map(data.cases.map(c=>[c.id,c]))
  const byPath=new Map(baseFiles(index).map(f=>[f.logical,f]))
  const binding=f=>({source:f.source,path:f.path})
  for(const c of data.cases){
    for(const row of [...c.images,...c.masks]) {
      const f=byPath.get(row.path)
      if(f)row.origin=binding(f)
      if(row.slices){
        const sources=new Set(row.slices.map(p=>byPath.get(p)?.source).filter(Boolean))
        if(sources.size>1)row.sliceSources=[...sources]
      }
    }
  }
  for(const f of index.files) {
    if(f.status==='result'||f.format==='table')continue
    const id=caseByFile[f.logical]
    if(!id)continue
    f.caseId=id
    const c=rows.get(id)
    if(!c)continue
    if(f.status==='conflict' && !c.sourceConflict) {
      c.sourceConflict=true
      c.issues.push({code:'source_conflict',message:'同一位置有内容不同的补交文件。已保留原件，请先核对版本。'})
    }
    if(f.status==='duplicate')c.repeatedFiles=(c.repeatedFiles??0)+1
    if(f.match && f.status==='active')c.sameContent=(c.sameContent??0)+1
  }
}
