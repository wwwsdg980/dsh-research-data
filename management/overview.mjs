import {imagingType,seriesName} from '../research-checks.mjs'
import {received,labeled,status} from '../filter-workflow.mjs'

export const clinicalFields=['attentionGroups','centerCount','centerUnknownGroups','manualLabelGroups','reviewedGroups','needsPrimaryGroups',
  'primaryGroups','staleClinicalGroups','effectiveLabelGroups','clinicalTables','unmatchedTableRows']
export const centerFields=['position','groups','images','masks','completeLabels','paired','reviewed','ct','mr']

// Stable order for the same inventory. Tool output uses positions and counts;
// names (including free-text DICOM descriptions) are strictly pane-local.
function aggregate(rows) {
  const centers=new Map(), modalities=new Map(), series=new Map()
  const counts={attentionGroups:0,centerUnknownGroups:0,manualLabelGroups:0,reviewedGroups:0,needsPrimaryGroups:0,
    primaryGroups:0,staleClinicalGroups:0,effectiveLabelGroups:0}
  for(const c of rows) {
    if(status(c)!=='pass'||c.needsPrimary)counts.attentionGroups++
    if(!received(c))continue
    const images=c.images.filter(i=>imagingType(i))
    const types=new Set(images.map(imagingType))
    const inSeries=new Set()
    for(const i of images) {
      const type=imagingType(i), name=seriesName(i)
      const group=modalities.get(type)??{name:type,images:0,dicom:0,nifti:0,groups:0}
      group.images++
      if(i.format==='DICOM')group.dicom++
      else group.nifti++
      modalities.set(type,group)
      if(!name)continue
      const item=series.get(name)??{name,groups:0,images:0}
      item.images++
      if(!inSeries.has(name))item.groups++
      inSeries.add(name)
      series.set(name,item)
    }
    for(const type of types)modalities.get(type).groups++
    if(c.manualFields?.length)counts.manualLabelGroups++
    if(c.reviewedAt)counts.reviewedGroups++
    if(c.needsPrimary)counts.needsPrimaryGroups++
    if(c.masks.some(m=>m.primary))counts.primaryGroups++
    if(c.clinicalStale)counts.staleClinicalGroups++
    if(labeled(c))counts.effectiveLabelGroups++
    if(!c.center){counts.centerUnknownGroups++;continue}
    const bin=centers.get(c.center)??{name:c.center,groups:0,images:0,masks:0,completeLabels:0,
      paired:0,reviewed:0,ct:0,mr:0}
    bin.groups++
    bin.images+=images.length
    bin.masks+=c.masks.length
    if(labeled(c))bin.completeLabels++
    if(c.verifiedPair)bin.paired++
    if(c.reviewedAt)bin.reviewed++
    if(types.has('CT'))bin.ct++
    if(types.has('MR'))bin.mr++
    centers.set(c.center,bin)
  }
  const top=map=>[...map.values()].sort((a,b)=>b.groups-a.groups || a.name.localeCompare(b.name,'zh-Hans-CN'))
  return {...counts,centerCount:centers.size,
    centers:[...centers.values()].sort((a,b)=>a.name.localeCompare(b.name,'zh-Hans-CN')),
    modalities:top(modalities),series:top(series)}
}

export function paneOverview(b) {
  return {...aggregate(b.data.cases),clinicalTables:b.data.tableCount??0,
    unmatchedTableRows:b.data.unmatchedTableRows??0,centerLevel:b.data.centerLevel}
}
export function clinicalSummary(b) {
  const {centers,modalities,series,...counts}=aggregate(b.rows)
  const catalog=[...new Set(b.data.cases.filter(received).map(c=>c.center).filter(Boolean))]
    .sort((a,b)=>a.localeCompare(b,'zh-Hans-CN'))
  return {...counts,clinicalTables:b.data.tableCount??0,unmatchedTableRows:b.data.unmatchedTableRows??0,
    centerCounts:centers.slice(0,50).map(({name,...bin})=>({position:catalog.indexOf(name)+1,...bin})),
    imagingTypeCounts:Object.fromEntries(modalities.map(t=>[t.name,t.groups]))}
}
