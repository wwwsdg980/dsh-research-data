import {randomUUID} from 'node:crypto'

const skillName='imaging-curation'
const blocked='本轮只允许影像插件处理数据。禁止使用终端、电脑操作、其他技能或文件工具。若无法继续，请停下并向用户说明。'
// Gate access to the plugin, never translate prose to filter parameters here.
// In an active session terse references and corrections have the same tools
// as a full request. Unrelated conversations keep DSH's normal tool view.
const domain=/影像|病例|模态|标注|患者|序列|分割|底图|病灶|期相|双期|动脉期|静脉期|瘤体|瘤周|二值|组学|深度学习|训练集|验证集|测试集|同次检查|随访|数据划分|辅助文件|间距|imaging-curation|dicom|dcm|nifti|mask|\.nii\b|\b(?:MRI|CT|T1C?|T2F?|FLAIR|HGG|LGG|ROI|ADC|DWI|T1CE|cases?)\b/i
const context=/中心|院区|医院|核阅|审核|label|xlsx|主标注|检查更新|刷新来源|重扫|确认更新|确认应用|确认登记|取消变化|更新来源|导入结果|队列|快照|补交|新一批|登记|比较更新|应用更新|取消更新|应用变化|取消比较|保存|这批|这组|这份|数据集|清单|当前目录|课题|右栏|右侧|配对|标签|条件|字段|结局|分组|筛选|缺项|零字节|0\s*(?:字节|KB)|空文件|空目录|复核|底图|网格|叠加|候选|试算|排除|入组|导出|下载|导成|[一二三四五六七八九十\d]层|K\d+|CSV|outcome|第几组|几组|多少组|几例|多少例|几份|多少份|还剩|剩下|刚才|上次|上一条|按这|照这|沿用|恢复全部|^全部[。！]?$/i
const requestToInspect=/整理|梳理|盘点|清点|归组|归档|核对|检查|清查|汇总|统计|看看|看下|看一下|分析|展示|导入|打开|加载|列出|读取|查查|过一遍|有什么|有哪些|有多少|什么情况|inventory|organize/i
const unrelated=/照片|发票|账单|财务|邮件|天气|笑话|问候|聊天记录|文档|源码|代码|脚本|音乐|视频|PDF|Word/i
const skip=/(?:先别|不要|不用|不需要|暂不|禁止)(?:真的|帮我|实际|直接)?(?:整理|扫描|检查|读取|盘点|调用|打开)|只是想问怎么|如何使用/i

// Require a clear prose boundary. Don't split on a comma in a folder name,
// a space in a study name or "的" in "我的数据". Quotes take precedence.
const boundaries=[
  /[。！？]/,
  /[，,；;](?=\s*(?:请|帮|我|分析|整理|盘点|梳理|看|在|并|展示|检查|按|只|不|然后|把|统计|右|判断|第|查|过|核对|读取|导入|比较|先别|先不|(?:处理)?工具(?:为|是|叫|名称|[：: ])|(?:模型)?版本(?:为|是|号|[：: \d])|由.+?生成))/,
  /\s+(?=这个|该目录|这批|里面|里的|下的|内的|中的|的(?:影像|病例|数据|文件|目录|发票|账单|照片|源码|代码|文档)|帮我|请|整理|梳理|盘点|检查|在右|并在|看看|中有|右侧|右栏|显示|展示|保留|按默认|作为补交|作为外部|比较变化|由.+?生成|生成的|(?:处理)?工具(?:为|是|叫|名称|[：: ])|(?:模型)?版本(?:为|是|号|[：: \d]))/,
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

// These are safety boundaries, not a parser for the requested operation.
// Leave the model free to compare alternatives without ever publishing one.
function scopeForReport(text) {
  const current={kind:'current'}
  const hypothetical=/如果|假如|假设|(?<!主)要是|倘若|若是|会剩|会有多少|能剩|先算|模拟|预估|what if/i
  // Protect an instruction to leave the list untouched. Preserving the
  // remainder of a dataset is compatible with a scoped correction.
  const freeze=/(?:不改|别改|先不动|先别动)(?:变|动)?(?:当前|现有|右侧|右栏|实际|原有)?(?:清单|筛选|结果|数据集)|^(?:请|先)?(?:不改|别改|先不动|先别动)(?:[。，,！]|$)/
  const apply=/应用|采用|照办|按.{0,8}(?:来|执行|更新|筛)|落实|生效|确认执行|执行刚才/
  const noCommit=/(?:不(?:用|必|要|想|需要)?|别|禁止|暂缓|是否|能否|怎么|如何|有没有)[^。！？，,；;]{0,12}(?:应用|采用|执行|生效|落实)|应用过|应用了|[吗么][?？。]?$/
  if(hypothetical.test(text) || freeze.test(text) || /试算/.test(text)&&(!apply.test(text)||noCommit.test(text)) ||
      /(?:不要求|不算|拿掉|去掉|少了|不考虑|放宽|去除|不限制|不看|取消).*(?:呢|多少|几组|几例|[?？])/.test(text))
    return {...current,readOnly:true,simulation:true}
  if(/只(?:查询|读|问)|保持(?:现有|当前)(?:清单|筛选)/.test(text))return {...current,readOnly:true}
  // Keep a bare question read-only but let the model calculate an alternative.
  // An instruction followed by a request for the count is still an instruction.
  const change=/(?:准备|安排|生成|发起|创建|交给|帮.{0,4}跑).{0,16}(?:分割|自动勾画|自动标注)|导出|下载|导成|另存|再加|增加|筛出|筛一下|选出|保留|只看|只留|只显示|再要求|改为|改成|重新|纠正|更正|清除|移除|恢复全部|算作|认作|指定为/
  // A named save may be followed by a separate question. Keep passive
  // references to a saved list and negative/conditional requests read-only.
  const manage=text.split(/[，,。；;！!\n]/).some(part=>
    !/是否|怎么|如何|能否|不(?:必|用|要|需要)?|别|禁止|勿|无需|已经|刚才|之前|[吗么][?？]?$/.test(part) &&
    /(?:保存(?:为|成|下|这批|当前|数据集|队列|条件)|另存为|存为|存成|帮我保存|请保存|建库|建档|创建|固定|冻结|套用|切换到|使用队列)(?!过|了|的)/.test(part))
  if(!change.test(text) && !apply.test(text) && !manage) {
    if(/用了哪些筛选|什么原因|为什么|是否已|已[经]?纳入/.test(text))return {...current,readOnly:true}
    if(/多少|几个|几组|几例|几份|有哪些|哪些|是什么|纳入|入选|入围|算上|算进|是否|用了什么|还剩|剩下几|[?？]/.test(text))
      return {...current,readOnly:true,simulation:true}
  }
  return current
}

export function imagingIntent(message,stage) {
  if(message?.source?.kind!=='user')return
  const text=message.content.filter(b=>b.type==='text').map(b=>b.text).join('\n').trim()
  if(!text || /^(?:\/imaging\s|\x60{3})|:\/\//i.test(text))return
  const target=folderIn(text)
  const request=target?text.replace(target,' ').trim():text
  // A bare path can start the first inventory. A passive reference must
  // never silently switch the source of an existing research dataset.
  if(target && !stage && !request.replace(/["'“”‘’「」]/g,'').trim())return {kind:'open',target}
  if(!request || skip.test(request) || unrelated.test(request))return
  if(target!==undefined){
    if(stage==='report' && /补交|追加|新一批|新数据|新增|比较|登记|外部结果|处理结果|预测结果|分割结果|更新到|导入到|加入当前/.test(request))
      return target?{kind:'delivery',target}:{kind:'clarify'}
    // A dataset reference alone is not a request to open a new directory.
    if(!requestToInspect.test(request))return
    if(!target)return {kind:'clarify'}
    return {kind:/默认(?:命名)?规则/.test(request)?'default':'open',target}
  }
  const example=/(?:内置|合成).{0,8}(?:示例|样例|数据集)/.test(text)
  if(example && (!stage || /(?:打开|载入|加载|重置|重新|默认规则|切换到)/.test(text)))return {kind:'default',target:'demo'}
  const explicit=/imaging-curation|影像整理技能|影像插件/i.test(text)
  const library=/数据集|影像库|病例库/.test(text) && /打开|载入|加载|重开|继续|恢复|接着/.test(text)
  if(library && (!stage || stage==='report' && /(?:打开|载入|加载|重开|切换到).{0,8}(?:已保存的?|之前的?|本机的?)?(?:数据集|影像库|病例库)/.test(text)))
    return {kind:'library'}
  if(!stage)return explicit?{kind:'current'}:undefined
  if(!example && !domain.test(text) && !context.test(text) &&
     !/平扫|动脉|静脉|门脉|延迟期|用途|撤销|纠正|保留|代表|分别是|算作|未匹配/.test(text) &&
     !/^(?:就|那|好[的，, ]*)?(?:按|照|应用|采纳|采用|确认执行|继续|对[，,。]|不对|算上|还有几|没错|是的|不是|结果呢|假如|假设|如果)/.test(text))return
  return stage==='draft'?{kind:'draft'}:scopeForReport(text)
}

function instructions(content,kind) {
  const next={
    open:'本轮用户的目录已由插件绑定。现在调用 probe_imaging_layout({})，无需重复路径。用户要求整理且病例归组明确时，本轮继续调用 organize_imaging_data，未确认的文件用途保留为候选，依据核对结果主动追问。无法确定病例归属时先询问。不要向用户显示内部代号。',
    delivery:'用户提供了补交或外部结果目录，路径已经绑定。仅用 manage_imaging_dataset 比较变化，不能将其另作新数据集打开。说明实际数量与预期变化，待后续明确应用。',
    library:'仅按用户指定的名称用 manage_imaging_dataset 打开已保存的数据集，不要重新探查或猜路径。',
    default:'用户要求内置示例或默认规则。直接调用 inspect_imaging_data。',
    draft:'本会话已有待整理的目录结构。先调用 probe_imaging_layout({})，结合刚才的回答继续；仅在关键歧义已解决后调用 organize_imaging_data。',
    current:'已有会话清单，右栏可能刚修改过。按用户语义选择查询、试算、实际筛选或导出。用户纠正目录、命名或课题要求时，从 probe_imaging_layout({}) 重新解释当前目录。只依据最新工具结果。',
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
  const definitions=new Map(), active=new Map(), scopes=new WeakMap()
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
      (!['delivery','library'].includes(intent.kind)||name==='manage_imaging_dataset') &&
      (name!=='manage_imaging_dataset'||['current','library','delivery','fallback'].includes(intent.kind)
        || /保存|建库|建档/.test(intent.text??'')) &&
      (!intent.readOnly || name==='describe_imaging_data' || intent.simulation&&name==='simulate_imaging_data') &&
      (name!=='simulate_imaging_data'||['current','fallback'].includes(intent.kind)) &&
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
    scopes.delete(agent.session)
    const stage=catalog.stage(agent.session.id)
    const intent=imagingIntent(message,stage)
    // If DSH discovers the imaging tool itself on an unrecognised follow-up,
    // still bind its permissions to this report and the user's read-only scope.
    if(!intent && stage==='report' && message.source?.kind==='user'){
      const text=message.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')
      if(folderIn(text)===undefined)scopes.set(agent.session,{turn,intent:{...scopeForReport(text),text}})
    }
    if(intent)arm(agent,turn,{...intent,text:message.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')})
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
    // DSH retains skill invocations in the transcript. Repeating the entire
    // onboarding guide can force compaction between a probe and organization.
    const guidance=['current','library','delivery'].includes(state.kind) ? skill.content.split('<!-- full-guide -->',1)[0] : skill.content
    const content=guidance+(state.simulation?
      '\n本轮只读。假设改变条件时必须用 simulate_imaging_data 试算，查询当前或上次试算用 describe_imaging_data。不能应用或导出。':
      state.readOnly?'\n本轮仅查询已有清单，调用 describe_imaging_data。禁止改变条件、重新盘点或请求导出。':'')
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
      const scope=scopes.get(agent.session)
      const state=arm(agent,scope?.turn,scope?.intent??{kind:'fallback'})
      if(name==='skill')state.skillCall=exec
    }
    const denied=denial(exec)
    return denied ? {kind:'deny',...denied} : next()
  },{prepend:true})
  ctx.tools.guard(denial)
  ctx.on('session/event',(session,event)=>{
    if(event.type==='turn/end'){
      if(scopes.get(session)?.turn===event.data.turn)scopes.delete(session)
      release(session,event.data.turn)
    }
  })
  ctx.on('agent/disposed',({agent})=>{scopes.delete(agent.session);release(agent.session)},{global:true})
  ctx.effect(()=>()=>{for(const session of active.keys())release(session)})
  return {definitions,current:session=>active.get(session)}
}
