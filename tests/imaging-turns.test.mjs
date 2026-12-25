import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {registerImagingSkill} from '../imaging-skill.mjs'
import {registerImagingTurns,imagingIntent} from '../imaging-turns.mjs'
import {registerTools} from '../host-tools.mjs'

const message=(text,kind='user')=>({role:'user',source:{kind},content:[{type:'text',text}]})
const request=text=>imagingIntent(message(text))
const directory='D:\\样本\\资料（2) set √'
const prompt='帮我整理一下 '+directory+' 这个文件夹的数据，在右侧展示。'

test('dataset follow-ups stay scoped to the current session, including elliptical questions',()=>{
  for(const text of ['帮我统计一下这批数据。','再要求有结局信息呢？','保留其他条件，增加结局已填写',
    '去掉刚才的 T2 条件','去掉 T1 的要求。','当前用了哪些筛选条件','刚才主要是因为什么原因排除了这些数据？',
    '导出当前筛选结果。','把已经确认的结果导出来。','现在还有多少组需要复核？','恢复全部']){
    assert.equal(imagingIntent(message(text),'report')?.kind,'current',text)
    assert.equal(request(text),undefined)
  }
})

test('numbered mask counts are read-only follow-ups, never new inventories',()=>{
  for(const prompt of ['H5 和 Q7 各有多少份','Q7还有几份','H5 里有多少份不能叠加？']){
    assert.equal(request(prompt),undefined)
    const intent=imagingIntent(message(prompt),'report')
    assert.equal(intent.kind,'current')
    assert.equal(intent.readOnly,true)
  }
})

test('binds one literal path from the direct request, preserving study names and spaces',()=>{
  for(const text of [prompt,directory+' 帮我整理一下数据',directory+'，帮我整理一下',
    '请把这个文件夹的数据整理一下\n'+directory,'整理 “'+directory+'” 中的影像和 Mask',
    '请整理 '+directory+'。第一层是分组，第二层是病例。','帮我整理一下'+directory+'这个文件夹的数据']){
    assert.deepEqual(request(text),{kind:'open',target:directory},text)
  }
  for(const name of ['我的影像\\病例','这个批次\\一组','科研项目\\我的数据','A，B组','下载\\资料','整理好的数据']){
    const target='D:\\样本\\'+name
    assert.equal(request('帮我整理 '+target+' 这个文件夹的数据').target,target)
  }
  assert.equal(request('整理 D:\\样本 和 E:\\对照 的影像').kind,'clarify')
  assert.equal(request('整理 "D:\\影像').kind,'clarify')
  assert.equal(request('按默认规则整理 '+directory).kind,'default')
})

test('no tool context, passive paths, code requests or unrelated chat can activate the shortcut',()=>{
  for(const kind of ['skill-invocation','runtime-context','tool','system'])
    assert.equal(imagingIntent(message(prompt,kind)),undefined)
  for(const text of [directory,'这批影像在 '+directory,'整理一下聊天记录','请整理 D:\\今年 的发票','请整理 https://example.org/a 的数据',
    '不要真的打开 D:\\数据，只是想问怎么整理影像呢','帮我写一个用于整理影像的 Python 脚本，放在 D:\\临时',
    '这个函数完整的实现是什么','你有多少个工具？','给我一句简短的早安问候。']){
    assert.equal(imagingIntent(message(text),'report'),undefined,text)
  }
  for(const text of ['只看有缺项的。','只显示 HGG','仅保留 T2F','恢复全部。','这批有多少组？','dcm里面没有模态序列信息吗','只看全是0字节的组']){
    assert.equal(imagingIntent(message(text),'report').kind,'current')
  }
  assert.equal(imagingIntent(message('把这批数据整理到右栏'),'draft').kind,'draft')
})

function fixture(management){
  const listeners={},definitions=new Map(),disposers=[]
  let guard,provider,stage,approvals=0
  const root=fileURLToPath(new URL('../demo-data/',import.meta.url))
  const ctx={
    tools:{guard(fn){guard=fn},register(d){definitions.set(d.name,d)}},
    skills:{registerProvider(make){provider=make()},async get(){return provider.get()}},
    workingDirectory:{get:()=>root,host:s=>s.host},
    workspaceRegistry:{list:()=>[]},
    get:name=>name==='approval'?{request(){approvals++;return 'rejected'}}:undefined,
    on(name,fn){listeners[name]=fn},
    effect(fn){disposers.push(fn())}
  }
  function agent(id){
    let allowed,view
    const all=()=>[...definitions.values(),{name:'pwsh'}].filter(d=>!allowed||allowed.includes(d.name)).concat({name:'cua_run_code'})
    const tools={
      restrict(filter){allowed=filter.allow;return ()=>{allowed=undefined}},
      setHosts(registry){
        view=registry
        const undo=registry.include({get:name=>all().find(d=>d.name===name),getAll:all})
        return ()=>{undo();view=undefined}
      },
      getAll:()=>view?view.getAll():all()
    }
    return {session:{id,header:{}},ctx:{tools}}
  }
  const catalog={stage:()=>stage,activeRoot:()=>root,...management}
  registerImagingSkill(ctx)
  const turns=registerImagingTurns(ctx,catalog)
  registerTools(ctx,catalog,turns)
  const signal=new AbortController().signal
  const start=(agent,text,turn=1)=>{
    const input=message(text)
    listeners['agent/inbox/claimed']({agent,turn,message:input})
    return {agent,turn,messages:[input],signal}
  }
  const step=({messages,...rest})=>listeners['agent/pre-step']({...rest,messages},async()=>({kind:'enter',messages}))
  const finish=(agent,turn=1)=>listeners['session/event'](agent.session,{type:'turn/end',data:{turn}})
  const exec=(agent,name,args={})=>({agent,name,arguments:args,definition:definitions.get(name),signal,callId:'fixture'})
  const call=(agent,name,args={})=>definitions.get(name).execute(args,exec(agent,name,args))
  return {agent,step,start,finish,exec,call,guard,turns,listeners,catalog,root,
    setStage:s=>{stage=s},approvals:()=>approvals,dispose:()=>disposers.forEach(fn=>fn())}
}

test('follow-ups keep the skill safety and correction instructions without repeating onboarding',async()=>{
  const f=fixture(),a=f.agent('short')
  const full=(await f.step(f.start(a,prompt))).messages.at(-1).content[0].text
  f.finish(a)
  f.setStage('report')
  const next=(await f.step(f.start(a,'只保留有配对的病例，还有几组？',2))).messages.at(-1).content[0].text
  assert.ok(next.length<full.length/2)
  assert.match(next,/禁止用终端/)
  assert.match(next,/roleRules/)
  assert.match(next,/filter_imaging_data/)
  assert.ok(!f.guard(f.exec(a,'filter_imaging_data')))
  f.finish(a,2)
})

test('questions about current example filters cannot rescan, reconstruct or export the session',async()=>{
  const f=fixture(), a=f.agent('A')
  f.setStage('report')
  for(const question of ['当前内置影像示例用了哪些筛选条件？只查询，保持现有清单。','当前用了哪些筛选条件？',
    '刚才主要是因为什么原因排除了这些数据？','保持当前筛选，整批和当前各有多少组待复核？']){
    const batch=f.start(a,question)
    assert.deepEqual(a.ctx.tools.getAll().map(x=>x.name),['describe_imaging_data'])
    assert.match((await f.step(batch)).messages.at(-1).content[0].text,/本轮仅查询已有清单/)
    await assert.rejects(f.call(a,'inspect_imaging_data',{path:'demo'}),/仅查询/)
    await assert.rejects(f.call(a,'filter_imaging_data',{action:'clear'}),/仅查询/)
    await assert.rejects(f.call(a,'describe_imaging_data',{exportCurrent:true}),/仅查询/)
    f.finish(a)
  }
  assert.equal(imagingIntent(message('请按默认规则整理内置影像合成示例'),'report').kind,'default')
  assert.equal(imagingIntent(message('当前内置影像示例再要求 T1 影像齐全呢？'),'report').kind,'current')
  assert.deepEqual(imagingIntent(message('导出当前筛选条件下的结果'),'report'),{kind:'current'})
})

test('the first tool snapshot is restricted, a single bundled skill is injected, and unrelated turns recover',async()=>{
  const f=fixture(), a=f.agent('A'), b=f.agent('B')
  const names=agent=>agent.ctx.tools.getAll().map(d=>d.name)
  const batch=f.start(a,prompt)
  assert.deepEqual(names(a).sort(),['describe_imaging_data','filter_imaging_data','organize_imaging_data','probe_imaging_layout'])
  assert.ok(names(b).includes('pwsh'))
  const d=await f.step(batch)
  assert.equal(d.messages.length,2)
  const injection=d.messages[1]
  assert.equal(injection.source.name,'imaging-curation')
  assert.match(injection.content[0].text,/probe_imaging_layout\(\{\}\)/)
  assert.ok(!injection.content[0].text.includes(directory))
  assert.equal((await f.step({...batch,messages:[]})).messages.length,0)
  for(const name of ['pwsh','read','glob','skill','run_code','cua_run_code','inspect_imaging_data']){
    const exec=f.exec(a,name)
    assert.equal((await f.listeners['tools/pre-execute'](exec,()=>assert.fail())).kind,'deny')
    assert.match(f.guard(exec).reason,/禁止/)
    assert.equal(f.guard(f.exec(b,name)),undefined)
  }
  const probe=f.exec(a,'probe_imaging_layout')
  assert.equal(f.guard(probe),undefined)
  assert.ok(f.guard({...probe,definition:{name:probe.name}}))
  f.finish(a,0)
  assert.ok(f.guard(f.exec(a,'pwsh')))
  f.finish(a)
  assert.equal(f.guard(f.exec(a,'pwsh')),undefined)
  assert.ok(names(a).includes('cua_run_code')&&names(a).includes('pwsh'))
  f.start(a,prompt,2)
  f.listeners['agent/disposed']({agent:a})
  assert.equal(f.turns.current(a.session),undefined)
  f.start(b,prompt,3)
  f.dispose()
  assert.ok(names(b).includes('pwsh'))
})

test('an unsuccessful new request cannot switch directories, reuse a prior batch or retry rejected access',async()=>{
  const f=fixture(),a=f.agent('A')
  f.setStage('report')
  f.start(a,'整理 "'+path.dirname(f.root)+'" 的影像')
  await assert.rejects(f.call(a,'describe_imaging_data'),/先调用 probe/)
  await assert.rejects(f.call(a,'probe_imaging_layout',{path:f.root}),/只能读取本轮/)
  await assert.rejects(f.call(a,'probe_imaging_layout',{path:''}),/未获.*授权/)
  await assert.rejects(f.call(a,'probe_imaging_layout'),/本轮未获/)
  assert.equal(f.approvals(),1)
  assert.ok(f.guard(f.exec(a,'cua_run_code')))
  f.finish(a)
  for(const stage of ['draft','report']){
    f.setStage(stage)
    f.start(a,'帮我整理这批影像')
    await assert.rejects(f.call(a,'probe_imaging_layout',{path:path.dirname(f.root)}),/不能切换/)
    f.finish(a)
  }
  assert.equal(f.approvals(),1)
})

test('late discovery also blocks attempts to fall back to desktop or shell until the turn ends',async()=>{
  const f=fixture(),a=f.agent('A')
  const skill=f.exec(a,'skill',{name:'imaging-curation'})
  const gate=await f.listeners['tools/pre-execute'](skill,async()=>({kind:'allow'}))
  assert.equal(gate.kind,'allow')
  assert.equal(f.guard(skill),undefined)
  assert.ok(f.guard(f.exec(a,'skill',{name:'computer-use'})))
  assert.ok(f.guard(f.exec(a,'pwsh')))
  f.finish(a)
  assert.equal(f.guard(f.exec(a,'pwsh')),undefined)
})

test('remote and subagent contexts are not routed as local imaging sessions',()=>{
  const f=fixture(),a=f.agent('remote'),b=f.agent('worker')
  a.session.host='remote'
  b.session.header.origin='subagent'
  for(const agent of [a,b]){
    f.start(agent,prompt)
    assert.equal(f.turns.current(agent.session),undefined)
  }
})

test('synonyms, corrections and short replies use the active dataset without preselecting a filter',()=>{
  for(const text of ['第二层其实是分组','K1 是 T2，K2 是 Mask','用这批做个清点','就按刚才的来。','按这个来',
    '那剩下几个？','导出来','刚才确认那例算上了没？','重新整理当前目录，明确清除课题检查要求。',
    '那只留有结局的','查查 T2','把候选清单存成 CSV','少了 T1 的有几例？']){
    assert.equal(imagingIntent(message(text),'report')?.kind,'current',text)
    assert.equal(request(text),undefined)
  }
  for(const text of ['第一层是分类，第二层才是病例','K1 是 T2','对，继续']) {
    assert.equal(imagingIntent(message(text),'draft')?.kind,'draft')
  }
  for(const text of ['帮我看看','帮我梳理','请清点','帮我过一遍']){
    assert.deepEqual(request(text+' "'+directory+'"'),{kind:'open',target:directory})
  }
  for (const text of ['帮我写封邮件','刚才的代码怎么优化','下载视频','把照片整理一下','这个函数的返回值是什么？'])
    assert.equal(imagingIntent(message(text),'report'),undefined,text)
})

test('a hypothetical can only describe and simulate, applying it needs a later user turn',async()=>{
  const f=fixture(), a=f.agent('what-if')
  f.setStage('report')
  for(const text of ['如果不要求 T1，还剩多少组？','假如不再检查结局呢？','要是放宽 T2 配对条件呢？',
    '不要应用刚才的试算','是否已经应用刚才的试算？','试算需要怎么应用？','先不应用试算，把数量告诉我。',
    '去掉 T1 的话会剩多少？','先别改清单，试算仅保留影像的情况','T1 不算呢？','如果拿掉 T1 呢？']){
    const batch=f.start(a,text)
    assert.deepEqual(a.ctx.tools.getAll().map(x=>x.name).sort(),['describe_imaging_data','simulate_imaging_data'],text)
    assert.match((await f.step(batch)).messages.at(-1).content[0].text,/本轮只读/)
    assert.ok(f.guard(f.exec(a,'filter_imaging_data')))
    await assert.rejects(f.call(a,'filter_imaging_data',{applySimulation:true}),/只读试算/)
    await assert.rejects(f.call(a,'describe_imaging_data',{exportCurrent:true}),/只读试算/)
    f.finish(a)
  }
  for(const text of ['就按刚才的来','应用上次试算','把试算结果应用到右侧清单']){
    f.start(a,text,2)
    assert.equal(f.guard(f.exec(a,'filter_imaging_data')),undefined)
    f.finish(a,2)
  }
})

test('a requested save and segmentation plan may follow a successful trial apply only on that turn',async()=>{
  const counts={total:6,shown:1,pass:1,miss:0,review:0}
  let stale=true
  const calls=[]
  const f=fixture({
    async filter(req){assert.ok(req.applySimulation);if(stale)throw Error('stale');return counts},
    async manage(req){calls.push(req.action);return {...counts,datasetVersion:1}}
  })
  const a=f.agent('combined')
  f.setStage('report')
  const save=()=>f.call(a,'manage_imaging_dataset',{action:'save',name:'分割交接练习'})
  const plan=()=>f.call(a,'manage_imaging_dataset',{action:'prepareSegmentation',sequence:'T2'})
  const apply=()=>f.call(a,'filter_imaging_data',{applySimulation:true})
  const request='应用刚才的试算，把这批保存为数据集「分割交接练习」，再为当前候选准备 T2 分割任务。'
  f.start(a,request,1)
  await assert.rejects(save)
  await assert.rejects(apply)
  await assert.rejects(plan)
  assert.deepEqual(calls,[])
  f.finish(a,1)
  stale=false
  f.start(a,request,2)
  await apply()
  await save()
  await plan()
  assert.deepEqual(calls,['save','prepareSegmentation'])
  f.finish(a,2)
  f.start(a,'不要应用试算，能否保存为数据集「分割交接练习」？',3)
  await assert.rejects(apply)
  await assert.rejects(save)
  f.dispose()
})

test('even late model discovery of a what-if keeps other tools out and cannot publish',async()=>{
  const f=fixture(), a=f.agent('late')
  f.setStage('report')
  f.start(a,'倘若少一项会如何？')
  assert.equal(f.turns.current(a.session),undefined)
  const pre=f.listeners['tools/pre-execute']
  const denied=await pre(f.exec(a,'filter_imaging_data',{action:'clear'}),()=>assert.fail())
  assert.equal(denied.kind,'deny')
  assert.ok(f.guard(f.exec(a,'pwsh')))
  assert.equal(f.guard(f.exec(a,'simulate_imaging_data')),undefined)
  f.finish(a)
  assert.equal(f.guard(f.exec(a,'pwsh')),undefined)
})

test('one explicit source and a later user decision are required across management turns',async()=>{
  const calls=[]
  const f=fixture({
    changeId:()=> 'host-issued',
    async manage(req) {
      calls.push(req)
      return {total:4,shown:2,pass:2,miss:0,review:0,datasetVersion:1,
        changeState:'resultsPreview',incomingResults:3,externalResults:0,
        cohortCounts:[{position:1,shown:2,projected:3,blocked:false,projectedBlocked:false,name:'secret'}],
        name:'secret',sources:[{root:f.root}],privateId:'a-private-id'}
    }
  })
  const a=f.agent('library')
  const manage=args=>f.call(a,'manage_imaging_dataset',args)
  const start=(text,n)=>f.start(a,text,n)
  const visible=()=>a.ctx.tools.getAll().map(d=>d.name)
  assert.deepEqual(request(directory),{kind:'open',target:directory})
  start('打开已保存的数据集「实验甲」。',1)
  assert.deepEqual(visible(),['manage_imaging_dataset'])
  await assert.rejects(manage({action:'open',name:'另一个数据集'}),/本轮/)
  const opened=await manage({action:'open',name:'实验甲'})
  assert.doesNotMatch(JSON.stringify(opened),/a-private-id|secret|demo-data/)
  assert.equal(typeof calls[0].permission,'function')
  f.setStage('report')
  const source=path.resolve(f.root,'P001')
  start('登记外部分割结果 “'+source+'”，工具是演示，版本 3。先不要应用。',2)
  assert.deepEqual(visible(),['manage_imaging_dataset'])
  await assert.rejects(manage({action:'compareResults',path:f.root}),/参数/)
  await assert.rejects(manage({action:'compare'}),/compareResults/)
  await assert.rejects(manage({action:'compareResults',method:'未声明'}),/本轮/)
  await assert.rejects(manage({action:'compareResults',stripLevels:1}),/层级/)
  const res=await manage({action:'compareResults',method:'演示',modelVersion:'3'})
  assert.equal(res.changeState,'resultsPreview')
  assert.equal(res.cohortCounts[0].projected,3)
  assert.equal(calls.at(-1).root,source)
  assert.equal(calls.at(-1).kind,'result')
  await assert.rejects(manage({action:'applyChanges'}))
  for(const [i,text] of ['先别应用更新','我不确认应用刚才的补交','只想知道怎么应用更新','取消比较','如果应用刚才变化会剩多少组？'].entries()){
    start(text,i+3)
    await assert.rejects(manage({action:'applyChanges'}),undefined,text)
  }
  assert.equal(calls.length,2)
  start('确认应用这次补交。',9)
  await manage({action:'applyChanges'})
  assert.equal(calls.at(-1).changeId,'host-issued')
  assert.equal(calls.at(-1).action,'apply')
  await assert.rejects(manage({action:'applyChanges'}))
  await assert.rejects(manage({action:'reviewResult'}),/类型|可选值/)
  start('取消比较',10)
  await manage({action:'cancelChanges'})
  assert.equal(calls.at(-1).action,'discard')
  f.dispose()
})

test('a model cannot persist a hypothetical or grant itself access to a different source',async()=>{
  const f=fixture({async manage(){throw Error('unexpected write')}})
  const a=f.agent('permissions')
  const submit=(text,args,n)=>{f.start(a,text,n);return f.call(a,'manage_imaging_dataset',args)}
  f.setStage('report')
  await assert.rejects(submit('如果只有T2，会有多少组？',{action:'freeze'},1),/试算/)
  await assert.rejects(submit('先别保存当前数据集。',{action:'save'},2),/明确/)
  await assert.rejects(submit('固定当前队列',{action:'saveCohort',name:'任意名称'},3),/本轮/)
  await assert.rejects(submit('请比较补交 "'+path.dirname(path.resolve(f.root))+'"',{action:'compare'},4))
  assert.equal(f.approvals(),1)
  f.dispose()
})

test('metadata after an unquoted delivery directory is not part of the path',()=>{
  const bind=text=>imagingIntent(message(text),'report')
  for(const end of ['，工具为演示算法，版本 2.1',' 处理工具是模型甲','，模型版本 3','，请先比较变化。','，先别更新。']){
    assert.deepEqual(bind('登记外部分割结果 '+directory+end),{kind:'delivery',target:directory},end)
  }
  for(const name of ['算法，工具箱','B 版本资料','比较，版本归档']){
    const target=directory+'\\'+name
    assert.deepEqual(bind('登记外部分割结果 '+target),{kind:'delivery',target})
  }
})

test('switching saved datasets never creates a new one and a study request cannot save a directory',async()=>{
  const calls=[]
  const f=fixture({async manage(req){calls.push(req);return {total:4,shown:2,pass:2,miss:0,review:0,datasetVersion:1}}})
  const a=f.agent('reopen')
  const manage=args=>f.call(a,'manage_imaging_dataset',args)
  f.setStage('report')
  f.start(a,'打开已保存的数据集「随访」，看当前还剩多少组。',1)
  await assert.rejects(manage({action:'save',name:'随访'}),/只允许/)
  await manage({action:'open',name:'随访'})
  f.start(a,'按类别保存当前研究条件为队列「分组」。',2)
  await assert.rejects(manage({action:'save',name:'分组'}),/saveCohort/)
  await manage({action:'saveCohort',name:'分组'})
  assert.deepEqual(calls.map(c=>c.action),['open','saveCohort'])
  f.dispose()
})
