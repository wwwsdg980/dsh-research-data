import {resolveRoot,localSession,filterRules,publicError} from './host-tools.mjs'
import {FilterError,sanitizeSteps} from './filter-workflow.mjs'

const presets = {
  '未见异常':{status:'pass'}, '缺项':{status:'miss'}, '有缺项':{status:'miss'}, '复核':{status:'review'}, '待复核':{status:'review'},
  '缺标注':{issue:'no_mask'}, '空标注':{issue:'empty_mask'}, '缺标签':{issue:'missing_label'}, '有标签':{issue:'has_label'},
  '缺指定标注':{issue:'missing_mask'}, '缺必需序列':{issue:'missing_modality'}, '必需序列齐全':{issue:'complete_modalities'},
  '整例未收':{issue:'absent_case'}, '网格不符':{issue:'grid_mismatch'},
  '缺常见序列':{issue:'missing_observed'}, '编号重复':{issue:'duplicate_source_id'},
  '疑似裁剪':{issue:'crop_candidate'},
  '可叠加':{issue:'usable_mask'}, '未配对':{issue:'unmatched_mask'}, '影像异常':{issue:'invalid_image'},
  '结局已填写':{fields:['结局']},
  HGG:{folderGroup:'HGG'}, LGG:{folderGroup:'LGG'}
}

const criteria={影像:'images',标注:'annotated',非空:'nonempty',空间一致:'aligned',配对:'paired',字段:'fields',标签:'directoryLabel'}
function filterInput(input) {
  if (/^(全部|恢复全部|清空|清除全部)$/.test(input)) return filterRules({action:'clear'})
  const prefix=input.match(/^(追加|增加|替换|移除|删除|去掉)(?:\s+|$)/)
  const action=prefix?.[1]==='替换'?'replace':/^(移除|删除|去掉)$/.test(prefix?.[1])?'remove':'add'
  const body=input.slice(prefix?.[0].length??0).trim()
  if (action==='remove' && /^\d+$/.test(body)) {
    const index=Number(body)-1
    if (index<0||index>=24) throw new FilterError('请先查看「条件」，再按从 1 开始的序号移除。')
    return filterRules({action,index})
  }
  if (Object.hasOwn(presets,body)) return filterRules({action,...presets[body]})
  const [key]=body.split(/\s+/,1)
  if (!Object.hasOwn(criteria,key)) {
    if (prefix) throw new FilterError('请指定筛选条件，例如「替换 缺项」或「移除 配对 T2」。')
    return
  }
  const text=body.slice(key.length).trim()
  if (!text) throw new FilterError('请在条件后指定序列、字段或标签。')
  const field=criteria[key]
  const value=field==='directoryLabel'?text:field==='fields'
    ? text.split(/[、,+，]/).map(s=>s.trim()) : text.toUpperCase().split(/[\s、,+，]+/)
  return filterRules({action,[field]:value})
}

// An explicit, model-free path for testing the same catalog and panel in DSH.
export function registerCommands(ctx, manager) {
  ctx.commands.register({
    name:'imaging', description:'本地盘点影像，或筛选当前会话清单。输入「示例」可直接体验。',
    input:{hint:'目录路径 | 结构 目录路径 | 示例 | 影像 T1+T2 | 配对 T2 | 字段 结局 | 条件 | 移除 1 | 全部 | 导出'}, recordInput:false,
    async handler({agent,rawInput='',signal=new AbortController().signal}) {
      const input=rawInput.trim()
      const sessionId=agent?.session?.id
      if (!input || !sessionId) return {kind:'error',text:'请输入 /imaging 示例 或 /imaging 工作区内的目录路径。'}
      try {
        localSession(ctx,agent,signal)
        let result,change
        if (/^结构(?:\s|$)/.test(input)) {
          const target=input.slice(2).trim().replace(/^"(.+)"$/, '$1')
          const root=await resolveRoot(ctx,agent,target,signal)
          const p=await manager.probe({sessionId,root,signal})
          return {kind:'success',text:'已在本机读取 '+p.files+' 份影像和标注的目录结构。可以继续说「把这批数据整理到右栏」。'}
        } else if (/^(条件|当前条件|当前筛选|筛选过程)$/.test(input)) {
          result=await manager.describe({sessionId,signal})
          const steps=sanitizeSteps(result.steps,result)
          const detail=steps.map((s,i)=>(i+1)+'. '+s.label+'　'+s.before+' → '+s.remaining+' 组，排除 '+s.excluded+' 组')
          return {kind:'success',text:'当前 '+result.shown+' / '+result.total+' 组。'+
            (steps.length?'\n'+detail.join('\n'):'未设置筛选条件。')}
        } else if (/^(导出|导出当前|导出清单)$/.test(input)) {
          result=await manager.requestExport({sessionId,signal})
          return result.exportRequested
            ? {kind:'success',text:'已请求本机右栏下载 CSV，共 '+result.shown+' 组。请查看下载提示，若未下载可点「导出当前」。'}
            : {kind:'error',text:'当前没有可导出的清单。'}
        } else if ((change=filterInput(input))) {
          result=await manager.filter({sessionId,...change,signal})
        } else {
          // Quoted relative paths can start with a command word such as 影像.
          const target=input.replace(/^"(.+)"$/, '$1')
          const demo=target==='示例' || target==='demo'
          const root=await resolveRoot(ctx,agent,demo?'demo':target,signal)
          const options=demo ? {required:['T1','T2'],maskFor:'T2',manifest:'expected.csv'} : {}
          result=await manager.scan({sessionId,root,signal,...options})
        }
        const feedback=change?{add:'已合并筛选条件。',replace:'已从整批重新筛选。',remove:'已移除指定条件。',clear:'已恢复全部。'}[change.action]:''
        return {kind:'success',text:feedback+'右侧影像清单显示 '+result.shown+' / '+result.total+' 组。'+
          (result.hasDirectoryLabels?'当前有 '+result.directoryLabels+' 组带目录标签，共 '+result.directoryClasses+' 类。':'')+
          (result.hasRequirements ? '按本次要求核对。' : '仅盘点，尚未指定必需序列。')}
      } catch(e) {
        return {kind:'error',text:publicError(e,input.startsWith('导出')
          ? '未能准备导出，请核对当前清单中有无候选组。'
          : '操作未完成，请核对当前会话清单、目录权限和本机检查环境。')}
      }
    }
  })
}
