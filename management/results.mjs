import {hash,ensure,engineIndex} from './sources.mjs'
import {engineLayout} from '../research-checks.mjs'
import {generationMatches} from './segmentation.mjs'

function binding(files,layer,image) {
  const key=rel=>{
    const entry=files.get(rel)
    return entry && [entry.source,entry.path,entry.sha256]
  }
  return hash([layer.caseId,key(layer.path),image.path,(image.slices??[image.path]).map(key),image.phase])
}

export async function inspectResults(engine,record,data,signal) {
  const index=record.index
  if(!index.files.some(f=>f.status==='result'))return []
  const layers=await engine.run({op:'results',sourceIndex:engineIndex(index),layout:engineLayout(record.layout),
    cases:data.cases.map(({id,absent,identityConflict,sourceConflict,images,patientId})=>({id,absent,identityConflict,sourceConflict,images,patientId}))},signal)
  const cases=new Map(data.cases.map(c=>[c.id,c]))
  const files=new Map(index.files.filter(f=>['active','result'].includes(f.status)).map(f=>[f.logical,f]))
  const sources=new Map(index.sources.map(s=>[s.id,s]))
  for(const layer of layers) {
    const c=cases.get(layer.caseId)
    const source=sources.get(layer.source)
    layer.method=source.method
    layer.modelVersion=source.modelVersion
    layer.createdAt=source.addedAt
    layer.id=hash([layer.source,layer.originalPath])
    if(source.generation) {
      layer.taskId=source.generation.id
      layer.taskVersion=source.generation.datasetVersion
      layer.candidates=layer.candidates.filter(item=>{
        const image=c?.images.find(i=>i.path===item.image)
        return image && generationMatches(source,layer,c,image,files)
      })
      if(!layer.candidates.length && layer.state==='pending'){
        layer.state='unmatched'
        layer.reason='输入底图或输出文件与当次分割任务不一致，请重新处理。'
      }
    }
    const choice=record.decisions[layer.id]
    const links=layer.candidates.map(candidate=>{
      const im=c.images.find(i=>i.path===candidate.image)
      return {...candidate,binding:binding(files,layer,im)}
    })
    if(choice?.action==='reject' && choice.content===files.get(layer.path).sha256) {
      layer.state='rejected'
      layer.reviewedAt=choice.at
    }
    else if(choice?.action==='approve') {
      const selected=links.find(l=>l.binding===choice.binding && l.image===choice.image)
      if(selected) {
        layer.state='approved'
        layer.image=selected.image
        layer.reviewedAt=choice.at
      } else layer.needsRecheck=true
    }
    if(choice && !layer.reviewedAt)layer.needsRecheck=true
    layer.candidates=links
    if(!c)continue
    ;(c.results??=[]).push(layer)
    if(layer.state==='approved') {
      // A human label always remains primary. Multiple approved derivatives
      // of one image remain distinct versions and do not replace each other.
      const im=c.images.find(i=>i.path===layer.image)
      const native=c.masks.some(m=>!m.external && (m.image===im.path || m.dicomImage===im.path ||
        m.eligible?.includes(im.path) || ((!m.modality || m.modality===im.modality)
          && (!m.phase || m.phase===im.phase))))
      layer.secondary=native
      if(native)continue
      const mask={path:layer.path,originalPath:layer.originalPath,labels:layer.labels,nonzero:layer.nonzero,shape:layer.shape,spacing:layer.spacing,
        annotationName:layer.annotationName,nameSource:layer.nameSource,labelNames:layer.labelNames,
        modality:im.modality,phase:im.phase,studyKey:im.studyKey,eligible:[],external:layer.id,
        state:im.format==='DICOM'?'dicom':'ok',
        ...(im.format==='DICOM'?{image:'',dicomImage:im.path,dicomKey:links.find(l=>l.image===im.path).dicomKey}:{image:im.path})}
      c.masks.push(mask)
      c.issues=c.issues.filter(i=>!(i.code==='missing_mask' && im.modality===record.rules.maskFor))
    }
  }
  for(const c of data.cases) if(c.results?.some(l=>!['approved','rejected'].includes(l.state)))
    c.issues.push({code:'pending_result',message:'外部处理结果待复核。确认来源和叠加位置后，再决定是否用于研究。'})
  return layers
}

export function publicLayer(layer) {
  return {...layer,candidates:layer.candidates.map(({image})=>({image}))}
}
export function setDecision(record,p) {
  const layer=record.layers.find(l=>l.id===p.resultId)
  ensure(layer && ['approve','reject','undo'].includes(p.decision),'请选择当前数据集的处理结果。')
  const decisions={...record.decisions}
  if(p.decision==='undo') {
    ensure(Object.hasOwn(decisions,layer.id),'此结果还没有人工决定。')
    delete decisions[layer.id]
  } else {
    const candidate=layer.candidates.find(l=>l.image===p.image)
    if(p.decision==='approve')
      ensure(candidate && layer.nonzero && layer.labels.length,'该结果没有可验证的对应影像，不能确认。')
    const content=record.index.files.find(f=>f.logical===layer.path && f.status==='result').sha256
    decisions[layer.id]={action:p.decision,at:new Date().toISOString(),content,
      ...(p.decision==='approve'?{image:candidate.image,binding:candidate.binding}:{})}
  }
  return {...record,decisions}
}
