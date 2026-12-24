// The model can prepare a filtered handoff. Only the local UI may start the
// single Python adapter configured by the operator. No prompt supplies code,
// a working directory, model arguments, output paths or an executable.
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {lstat,mkdir,mkdtemp,readFile,readdir,realpath,writeFile} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {ensure,hash,DatasetError} from './sources.mjs'
import {sequences} from '../layout-plan.mjs'
import {acquisitionPhases} from '../layout-profile.mjs'
import {validImage,imagingTypes,seriesName} from '../research-checks.mjs'

export const segmentationTargets=[...new Set([...sequences,...imagingTypes])]

export const segmentationCounts=['segmentationReady','segmentationSkipped','segmentationExisting',
  'segmentationAmbiguous','segmentationUnavailable','segmentationPending']
const reasons={existing:'已有标注或疑似标注',ambiguous:'有多个底图版本，请限定序列或期相',
  unavailable:'无所选可用底图，或归属有冲突',pending:'已有待确认的外部结果'}
const imageKey=(c,i,files)=>hash([c.id,c.center,i.path,i.format,i.modality,i.phase,
  (i.slices??[i.path]).map(p=>{
    const f=files.get(p)
    ensure(f,'底图引用已失效，请先比较更新。')
    return [f.source,f.path,f.sha256]
  })])

function near(i,m) {
  const linked=m.image||m.dicomImage||m.dicomTrial||m.dicomFolderHint
  if(linked)return linked===i.path
  if(m.eligible?.length)return m.eligible.includes(i.path)
  return (!m.phase||!i.phase||m.phase===i.phase) && (!m.modality||!i.modality||m.modality===i.modality)
}
function decide(c,sequence,phase) {
  if(!c.usableImage||c.issues.some(r=>r.code==='pending_directory'))return 'unavailable'
  const matches=c.images.filter(i=>validImage(i)&&(!phase||i.phase===phase)&&
    (!sequence||i.modality===sequence||seriesName(i)?.toUpperCase()===sequence))
  if(!matches.length)return 'unavailable'
  if(matches.length!==1)return 'ambiguous'
  const i=matches[0]
  if(c.masks.some(m=>near(i,m))||c.images.some(m=>m.maskCandidate && near(i,m)))return 'existing'
  if(c.results?.some(m=>m.state!=='rejected' && (m.candidates.some(a=>a.image===i.path)||
    !m.candidates.length && near(i,m))))return 'pending'
  return i
}

function outputPath(image) {
  const dir=path.posix.dirname(image.path)
  const stem=image.format==='DICOM'?image.modality:path.posix.basename(image.path).replace(/\.nii(?:\.gz)?$/i,'')
  const output=(dir==='.'?'':dir+'/')+stem+'_pred.nii.gz'
  ensure(output.split('/').every(p=>p && !/[:\\\0]/.test(p) && !['.','..'].includes(p)),'无法生成安全的分割输出位置。')
  return output
}
function inside(root,filename) {
  const rel=path.relative(root,filename)
  return !(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))
}

async function adapterIdentity(adapter,index) {
  if(!adapter)return null
  try {
    if(!path.isAbsolute(adapter) || path.extname(adapter).toLowerCase()!=='.py' ||
      !(await lstat(adapter)).isFile() || path.relative(await realpath(adapter),adapter)!=='' ||
      index.sources.some(s=>inside(s.root,adapter)))return null
    return createHash('sha256').update(await readFile(adapter)).digest('hex')
  } catch {return null}
}

export async function prepareSegmentation(b,{sequence='',phase=''},adapter) {
  ensure(b.rows.length && !b.pending?.next,'请先完成来源比较，并保留要处理的候选组。')
  ensure(sequence===''||segmentationTargets.includes(sequence),'请使用支持的目标序列。')
  ensure(phase===''||acquisitionPhases.includes(phase),'请核对目标期相。')
  const d=b.dataset
  const files=new Map(d.index.files.filter(f=>f.status==='active').map(f=>[f.logical,f]))
  const tasks=[],skipped=[],outputs=new Set()
  for(const c of b.rows) {
    const i=decide(c,sequence,phase)
    if(typeof i==='string'){
      skipped.push({caseId:c.id,reason:reasons[i],code:i})
      continue
    }
    const output=outputPath(i)
    if(outputs.has(output.toLowerCase())){
      skipped.push({caseId:c.id,reason:reasons.ambiguous,code:'ambiguous'})
      continue
    }
    outputs.add(output.toLowerCase())
    tasks.push({caseId:c.id,center:c.center,image:i.path,format:i.format,sequence:i.modality,phase:i.phase,
      shape:i.shape,spacing:i.spacing,output,binding:imageKey(c,i,files)})
  }
  return {id:randomUUID(),createdAt:new Date().toISOString(),version:d.version,sequence,phase,tasks,skipped,
    adapterKey:await adapterIdentity(adapter,d.index)}
}

export function planCounts(plan) {
  if(!plan)return {}
  const n=k=>plan.skipped.filter(item=>item.code===k).length
  return {segmentationReady:plan.tasks.length,segmentationSkipped:plan.skipped.length,
    segmentationExisting:n('existing'),segmentationAmbiguous:n('ambiguous'),
    segmentationUnavailable:n('unavailable'),segmentationPending:n('pending')}
}
export function publicPlan(plan) {
  if(!plan)return
  const {adapterKey,tasks,...rest}=plan
  return {...rest,configured:!!adapterKey,tasks:tasks.map(({caseId,format,sequence,phase,image})=>
    ({caseId,format,sequence,phase,image}))}
}
export function segmentationManifest(b,planId) {
  const d=b.dataset, plan=b.segmentation
  ensure(plan && plan.id===planId && d.version===plan.version && plan.tasks.length,'分割任务为空或清单已变化，请重新准备。')
  const rows=new Map(b.rows.map(c=>[c.id,c]))
  const files=new Map(d.index.files.filter(f=>f.status==='active').map(f=>[f.logical,f]))
  const roots=new Map(d.index.sources.map(s=>[s.id,s.root]))
  const tasks=plan.tasks.map(t=>{
    const c=rows.get(t.caseId)
    const i=c && decide(c,plan.sequence,plan.phase)
    ensure(i && typeof i!=='string' && imageKey(c,i,files)===t.binding,'分割底图已发生变化，请重新准备。')
    return {...t,files:(i.slices??[i.path]).map(p=>{
      const f=files.get(p)
      return {absolutePath:path.join(roots.get(f.source),...f.path.split('/')),bytes:Number(f.stamp[0]),sha256:f.sha256}
    })}
  })
  const manifest={schema:'dsh-research-data/segmentation-input/v1',id:plan.id,datasetId:d.id,
    datasetVersion:d.version,createdAt:plan.createdAt,sequence:plan.sequence,phase:plan.phase,tasks}
  return {...manifest,sha256:hash(manifest)}
}

// Check a managed output against the exact ordered input files, not just
// the case name, dimensions, or the fact it was in the same directory.
export function generationMatches(source,layer,row,image,files) {
  const generation=source.generation
  if(!generation)return true
  const task=generation.tasks.find(t=>t.output===layer.originalPath)
  return !!task && task.image===image.path && task.caseId===row.id &&
    task.binding===imageKey(row,image,files) && task.sha256===files.get(layer.path)?.sha256
}

async function checkOutput(dir,expected,prefix='') {
  for(const entry of await readdir(dir,{withFileTypes:true})) {
    const rel=prefix+entry.name
    const full=path.join(dir,entry.name)
    ensure(!entry.isSymbolicLink() && path.relative(full,await realpath(full))==='','分割目录包含链接，未自动登记。')
    if(entry.isDirectory()) {
      ensure([...expected].some(p=>p.startsWith(rel+'/')),'分割结果包含任务之外的目录，未自动登记。')
      await checkOutput(full,expected,rel+'/')
    } else {
      const stat=await lstat(full)
      ensure(entry.isFile() && stat.nlink===1 && stat.size>0 && expected.delete(rel),
        '分割工具写入了空文件、链接或任务之外的输出，未自动登记。')
    }
  }
}
function callAdapter(python,adapter,job,output,signal) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    /^(PATH|PATHEXT|WINDIR|SYSTEMROOT|TEMP|TMP|USERPROFILE|HOME|LANG|LOCALAPPDATA|APPDATA|SYSTEMDRIVE|CUDA_VISIBLE_DEVICES)$/i.test(k)))
  return new Promise((resolve,reject)=>{
    const child=spawn(python,['-I','-B','-X','utf8',adapter,'--input',job,'--output',output],
      {cwd:path.dirname(job),env,shell:false,windowsHide:true,stdio:'ignore',signal})
    child.once('error',()=>reject(new DatasetError('本地分割未启动或已取消，请检查适配器和 Python 环境。')))
    child.once('close',code=>code===0?resolve():reject(new DatasetError('本地分割没有正常完成，未登记任何结果。')))
  })
}

export async function runSegmentation(b,manifest,{directory,python,adapter},signal) {
  const key=await adapterIdentity(adapter,b.dataset.index)
  ensure(key && key===b.segmentation.adapterKey,'未配置本地分割适配器或适配器已变化，请重新准备任务。')
  ensure(path.isAbsolute(directory) && path.relative(await realpath(directory),directory)==='' &&
    b.dataset.index.sources.every(s=>!inside(s.root,directory)),'无法使用独立的分割工作目录。')
  const run=await mkdtemp(path.join(directory,'segmentation-'))
  const job=path.join(run,'input.json'), output=path.join(run,'results')
  await mkdir(output,{mode:0o700})
  await writeFile(job,JSON.stringify(manifest,null,2),{flag:'wx',mode:0o600})
  await callAdapter(python,adapter,job,output,signal)
  signal?.throwIfAborted()
  ensure(path.relative(await realpath(output),output)==='','结果目录已变化，请核对本地分割工具。')
  const expected=new Set(manifest.tasks.map(t=>t.output))
  await checkOutput(output,expected)
  ensure(expected.size===0,'未收到所有预期分割结果，整批未登记。')
  return {root:output,kind:'result',method:'本地分割',modelVersion:'adapter-'+key.slice(0,12),
    generation:{id:manifest.id,sha256:manifest.sha256,datasetVersion:manifest.datasetVersion,adapterSha256:key,
      tasks:manifest.tasks.map(({caseId,image,output,binding})=>({caseId,image,output,binding}))}}
}
