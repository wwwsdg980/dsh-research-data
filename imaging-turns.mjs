import {randomUUID} from 'node:crypto'

const skillName='imaging-curation'
const blocked='本轮只允许影像插件处理数据。禁止使用终端、电脑操作、其他技能或文件工具。若无法继续，请停下并向用户说明。'
const imaging=/影像|病例|模态|标注|病人|患者|序列|分割|imaging-curation|dicom|dcm|nifti|mask|\.nii\b|\b(?:MRI|CT|T1C?|T2F?|FLAIR|HGG|LGG|ROI|ADC|DWI|T1CE|cases?)\b/i
// Only interpret elliptical follow-ups while this session has an active batch.
const cohort=/筛选条件|研究条件|筛选过程|排除.{0,12}(?:原因|哪些|数据|多少)|为什么.{0,12}排除|(?:增加|再加|要求|去掉|删掉|移除|取消|保留|清除|清空|恢复|撤销).{0,18}(?:结局|已填|字段|条件|配对|要求|全部|网格|影像|分组|T[12]|outcome)|(?:导出|下载).{0,16}(?:当前|清单|结果|筛选|数据|候选|确认|复核|csv)|(?:这批|当前|刚才|其中|这些|候选).{0,12}(?:数据|清单|样本|复核|入组|候选|符合|几组|多少)|结局.{0,8}(?:填写|已填|完整|信息)|^(?:恢复全部|取消筛选|显示全部|全部恢复)[。！]?$/i
const organize=/整理|梳理|盘点|归组|归档|检查|清点|汇总|分类|统计|organize|inventory/i
const follow=/只看|只显示|仅保留|筛选|筛出|恢复全部|待复核|缺项|缺标签|有标签|配对|网格|裁剪|叠加|重新分组|缺少|齐全|完整|有多少|多少组|有几个|几例|^全部[。！]?$/i
const unrelated=/照片|发票|文档|账单|账本|财务|报表|代码|脚本|源码|音乐|视频|PDF|Excel|Word|\.xlsx?\b|\.csv\b/i
const skip=/(?:先别|不要|不用|不需要|暂不|禁止)(?:真的|帮我|实际|直接)?(?:整理|扫描|检查|读取|盘点|调用|打开)|(?:写|修改|调试|实现|开发).{0,40}(?:脚本|代码|程序|插件)|只是想问|如何使用/i

// Require a clear prose boundary. Don't split on a comma in a folder name,
// a space in a study name or "的" in "我的数据". Quotes take precedence.
const boundaries=[
  /[。！？]/,
  /[，,；;](?=\s*(?:请|帮|我|分析|整理|盘点|梳理|看|在|并|展示|检查|按|只|不|然后|把|统计|右|判断|第))/,
  /\s+(?=这个|该目录|这批|里面|里的|下的|内的|中的|的(?:影像|病例|数据|文件|目录)|帮我|请|整理|梳理|盘点|检查|在右|并在|看看|中有|右侧|右栏|显示|展示|保留|按默认)/,
  /这个(?:文件夹|目录|路径)|请?帮我(?:整理|检查|盘点|梳理)|(?:里面|下面|[下内里中])的(?:所有)?(?:数据|影像|病例)/
]
function folderIn(text) {
  const starts=[...text.matchAll(/[a-z]:[\\/](?![\\/])|(?<![\w:\/\u3400-\u9fff])\/(?!imaging-curation\b)(?=[\w\u3400-\u9fff])/gi)]
  if(!starts.length)return
  if(starts.length!==1)return null
  const at=starts[0].index, tail=text.slice(at)
  const quote={'"':'"',"'":"'","“":"”","‘":"’","「":"」","\x60":"\x60"}[text[at-1]]
  if(quote) {
    const end=tail.indexOf(quote)
    return end<0 ? null : tail.slice(0,end)
  }
  const line=tail.split(/[\r\n]/,1)[0]
  // A phrase inside a parent folder must never shorten the requested path.
  const offset=Math.max(line.lastIndexOf('\\'),line.lastIndexOf('/'))+1
  const leaf=line.slice(offset)
  const cuts=boundaries.map(pattern=>leaf.search(pattern)).filter(index=>index>0)
  return line.slice(0,offset+Math.min(leaf.length,...cuts)).trimEnd()
}

export function imagingIntent(message,stage) {
  if(message?.source?.kind!=='user')return
  const text=message.content.filter(b=>b.type==='text').map(b=>b.text).join('\n').trim()
  if(!text || /^(?:\/imaging\s|\x60{3})|:\/\//i.test(text))return
  const target=folderIn(text)
  const request=target?text.replace(target,' '):text
  if(skip.test(request))return
  const domain=imaging.test(text)
  if(target!==undefined){
    const generic=/整理|梳理|盘点|清点/.test(request) && !unrelated.test(text)
    const specific=domain && (organize.test(request)||/看看|查看|打开|展示|分析|有多少|列出/.test(request))
    if(!specific&&!generic)return
    if(!target)return {kind:'clarify'}
    return {kind:/默认(?:命名)?规则/.test(request)?'default':'open',target}
  }
  // A reference to the built-in example in a question about current filters
  // must not re-run inspect, which would discard the current review decisions.
  const demo=/内置.*示例/.test(text)&&(domain||organize.test(text))
  const query=/只(?:查询|读|查看|问)|保持(?:现有|当前)(?:清单|筛选)|(?:当前|现在|用了|有哪些|哪些).{0,16}筛选条件|筛选条件.{0,8}(?:哪些|是什么|有哪些)|排除.{0,12}(?:原因|哪些|数据|多少)|为什么.{0,12}排除|符合.{0,8}(?:研究|筛选)条件.{0,10}(?:多少|几组)|(?:人工|刚才).{0,12}(?:确认|指定|复核).{0,16}(?:纳入|入选|进了|入围)/.test(text)
  const change=/追加|增加|删除|去掉|移除|恢复全部|清除|清空|取消|导出|下载|替换|改为|改成|再筛|筛出|只看|只显示|再要求|重新|重置|加载|切换到|打开|整理|盘点/.test(text)
  const refer=stage==='report' && !/重新|重置|加载|切换到|打开|整理|盘点/.test(text) &&
    (query||cohort.test(text)||follow.test(text)||/当前|刚才|现有|保持|已确认/.test(text))
  if(demo&&!refer)return {kind:'default',target:'demo'}
  const explicit=/imaging-curation|影像整理技能|影像插件/i.test(text) && (organize.test(text)||follow.test(text)||/结构|清单/.test(text))
  const draft=stage==='draft' && (domain||/整理|梳理|第.{1,3}层|标签|结构|右栏|K\d+/i.test(text))
  const report=stage==='report' && (
    demo || cohort.test(text) || /课题检查|缺指定标注|必需序列|标注目标|(?:确认|复核|筛选|这些|清单|候选).{0,12}(?:导出|下载)/.test(text) ||
    domain && /汇总|解释|查看|列出|分析|整理|筛|核对|多少|怎么|情况|信息|有没有|哪些|是否|没有/.test(text) ||
    /零字节|0\s*(?:字节|KB)|空文件|空目录/i.test(text) ||
    follow.test(text) && (domain||/待复核|缺项|缺标签|有标签|配对|网格|这批|清单|标签|之中|其中|缺[少失]|多少组|^(?:恢复)?全部[。！]?$/i.test(text)))
  if(report && query && !change)return {kind:'current',readOnly:true}
  if(explicit||draft||report)return {kind:stage==='draft'?'draft':'current'}
}

function instructions(content,kind) {
  const next={
    open:'本轮用户的目录已由插件绑定。现在调用 probe_imaging_layout({})，无需重复路径。根据结果在本轮调用 organize_imaging_data，除非用户只问结构或有关键歧义。',
    default:'用户要求内置示例或默认规则。直接调用 inspect_imaging_data。',
    draft:'本会话已有待整理的目录结构。先调用 probe_imaging_layout({})，再依据返回的结构调用 organize_imaging_data。',
    current:'本会话已有清单，界面可能已修改。必须调用工具获取最新数字。仅查询数量、条件、排除原因用 describe_imaging_data。修改临时条件用 filter_imaging_data，增减条件保留其余要求。仅在用户明确要求重新解释当前目录或更改课题检查要求时调用 probe_imaging_layout({}) 并整理。不得用旧消息推算结果。',
    clarify:'多个目录或引号不完整。请用户指定一个明确的本机目录，本轮不调用工具。'
  }[kind]
  const text='<skill_content name="imaging-curation">\n<skill_instructions>\n'+content+
    '\n\n本次请求已加载此技能，无需再调用 skill。'+next+
    ' 整理工具成功后右栏由插件自动更新。直接依据工具返回值回复，不要操作或读取桌面验证。\n</skill_instructions>\n</skill_content>'
  // DSH's /skill injection uses an immutable user message with a fresh ID.
  return Object.freeze({role:'user',id:randomUUID(),
    source:Object.freeze({kind:'skill-invocation',name:skillName,form:'instructions'}),
    content:Object.freeze([Object.freeze({type:'text',text})])})
}

export function registerImagingTurns(ctx,catalog) {
  const definitions=new Map(), active=new Map()
  function release(session,turn) {
    const state=active.get(session)
    if(!state || (turn!==undefined && state.turn!==undefined && state.turn!==turn))return
    active.delete(session)
    try{state.unmask?.()}finally{state.dispose?.()}
  }
  function arm(agent,turn,intent) {
    const session=agent.session
    const previous=active.get(session)
    if(previous && previous.turn===turn)return previous
    release(session)
    const allowed=[...definitions.keys()].filter(name=>intent.kind!=='clarify' &&
      (!intent.readOnly || name==='describe_imaging_data') &&
      (name!=='inspect_imaging_data'||['default','fallback'].includes(intent.kind)))
    const state={...intent,turn,allowed}
    active.set(session,state)
    // Capture happens before pre-step. Restrict this agent synchronously,
    // then enforce actual tool identity at execution too (including scoped tools).
    const tools=agent.ctx.tools
    state.dispose=tools.restrict({allow:allowed})
    // restrict() only filters inherited definitions. Desktop CUA can be
    // registered on the agent itself. Intersect the existing local view
    // with our own exact entries, never replacing the agent's root registry.
    if(intent.kind!=='fallback'){
      const visible=tools.getAll(agent)
      const admitted=new Set(visible.filter(d=>allowed.includes(d.name)&&definitions.get(d.name)===d))
      if(visible.length!==admitted.size){
        let root
        state.unmask=tools.setHosts({
          include(view){root=view;return ()=>{root=undefined}},
          get(name,scope){
            const entry=root?.get(name,scope)
            return admitted.has(entry)?entry:undefined
          },
          getAll(scope){return (root?.getAll(scope)??[]).filter(entry=>admitted.has(entry))}
        })
      }
    }
    return state
  }
  function local(agent) {
    return agent?.session && agent.session.header?.origin!=='subagent' && !ctx.workingDirectory.host?.(agent.session)
  }
  ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
    if(!local(agent))return
    const intent=imagingIntent(message,catalog.stage(agent.session.id))
    if(intent)arm(agent,turn,intent)
  })
  ctx.on('agent/pre-step',async ({agent,turn,messages,signal},next)=>{
    const decision=await next()
    if(decision.kind==='reject'||!local(agent))return decision
    const state=active.get(agent.session)
    if(!state||state.turn!==turn||state.injected||!messages.some(m=>m.source.kind==='user'))return decision
    state.injected=true
    if(decision.messages.some(m=>m.source.kind==='skill-invocation'&&m.source.name===skillName))return decision
    const skill=await ctx.skills.get(skillName,{scope:agent,signal,cwd:ctx.workingDirectory.get(agent.session)})
    signal.throwIfAborted()
    if(skill?.provider!=='research-data-imaging')throw new Error('未能加载影像插件的内置技能，请检查同名技能或插件安装。')
    const content=state.readOnly?skill.content+'\n本轮仅查询已有清单，调用 describe_imaging_data({})。禁止改变条件、重新盘点或请求导出。':skill.content
    return {...decision,messages:[...decision.messages,instructions(content,state.kind)]}
  })
  function denial(exec) {
    const state=active.get(exec.agent?.session)
    if(!state)return
    if(state.skillCall===exec && exec.name==='skill')return
    if(!state.allowed.includes(exec.name)||definitions.get(exec.name)!==exec.definition)
      return {reason:blocked}
  }
  ctx.on('tools/pre-execute',async (exec,next)=>{
    const {agent,name}=exec
    // A model may also discover the skill without the language shortcut.
    if(local(agent)&&!active.has(agent.session)&&(definitions.has(name)||
        name==='skill'&&exec.arguments?.name===skillName)) {
      const state=arm(agent,undefined,{kind:'fallback'})
      if(name==='skill')state.skillCall=exec
    }
    const denied=denial(exec)
    return denied ? {kind:'deny',...denied} : next()
  },{prepend:true})
  ctx.tools.guard(denial)
  ctx.on('session/event',(session,event)=>{
    if(event.type==='turn/end')release(session,event.data.turn)
  })
  ctx.on('agent/disposed',({agent})=>release(agent.session),{global:true})
  ctx.effect(()=>()=>{for(const session of active.keys())release(session)})
  return {definitions,current:session=>active.get(session)}
}
