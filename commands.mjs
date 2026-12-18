import {resolveRoot,localSession} from './host-tools.mjs'

const presets = {
  '全部':{status:'all'}, '未见异常':{status:'pass'}, '缺项':{status:'miss'}, '复核':{status:'review'},
  '缺标注':{issue:'no_mask'}, '空标注':{issue:'empty_mask'}, '缺标签':{issue:'missing_label'}, '有标签':{issue:'has_label'},
  '整例未收':{issue:'absent_case'}, '网格不符':{issue:'grid_mismatch'},
  '缺常见序列':{issue:'missing_observed'}, '编号重复':{issue:'duplicate_source_id'},
  '疑似裁剪':{issue:'crop_candidate'},
  '可叠加':{issue:'usable_mask'}, '未配对':{issue:'unmatched_mask'}, '影像异常':{issue:'invalid_image'},
  HGG:{folderGroup:'HGG'}, LGG:{folderGroup:'LGG'}
}

// An explicit, model-free path for testing the same catalog and panel in DSH.
export function registerCommands(ctx, manager) {
  ctx.commands.register({
    name:'imaging', description:'本地盘点影像，或筛选当前会话清单。输入「示例」可直接体验。',
    input:{hint:'目录路径 | 结构 目录路径 | 示例 | 标签 HGG | 配对 T2F | 全部'}, recordInput:false,
    async handler({agent,rawInput='',signal=new AbortController().signal}) {
      const input=rawInput.trim().replace(/^"(.+)"$/, '$1')
      const sessionId=agent?.session?.id
      if (!input || !sessionId) return {kind:'error',text:'请输入 /imaging 示例 或 /imaging 工作区内的目录路径。'}
      try {
        localSession(ctx,agent,signal)
        let result
        if (/^结构(?:\s|$)/.test(input)) {
          const target=input.slice(2).trim().replace(/^"(.+)"$/, '$1')
          const root=await resolveRoot(ctx,agent,target,signal)
          const p=await manager.probe({sessionId,root,signal})
          return {kind:'success',text:'已在本机读取 '+p.files+' 份影像和标注的目录结构。请在同一会话告诉 DSH「用影像整理技能分析刚才的结构并整理到右栏」。'}
        } else if (/^标签\s+/.test(input)) {
          result=await manager.filter({sessionId,filter:{directoryLabel:input.slice(2).trim()},signal})
        } else if (/^配对\s+/.test(input)) {
          const paired=input.slice(2).trim().toUpperCase().split(/[\s、,+，]+/)
          result=await manager.filter({sessionId,filter:{paired},signal})
        } else if (Object.hasOwn(presets,input)) {
          result=await manager.filter({sessionId,filter:presets[input],signal})
        } else {
          const demo=input==='示例' || input==='demo'
          const root=await resolveRoot(ctx,agent,demo?'demo':input,signal)
          const options=demo ? {required:['T1','T2'],maskFor:'T2',manifest:'expected.csv'} : {}
          result=await manager.scan({sessionId,root,signal,...options})
        }
        return {kind:'success',text:'右侧影像清单显示 '+result.shown+' / '+result.total+' 组。'+
          (result.hasDirectoryLabels?'当前有 '+result.directoryLabels+' 组带目录标签，共 '+result.directoryClasses+' 类。':'')+
          (result.hasRequirements ? '按本次要求核对。' : '仅盘点，尚未指定必需序列。')}
      } catch(e) {
        return {kind:'error',text:e.code?'无法访问该目录，请核对工作区和权限。':e.message}
      }
    }
  })
}
