// Smoke test for Windows DSH 0.3.0-rc.3. Exercise the real DSH conversation,
// tool registry, engine and pane. A local streaming fixture scripts the LLM
// decisions only. No user DSH profile, API key or cloud model is needed.
const {chromium}=require('playwright-core')
const {spawn,spawnSync}=require('node:child_process')
const {randomUUID,createHash}=require('node:crypto')
const path=require('node:path'),fs=require('node:fs'),http=require('node:http'),os=require('node:os')
const assert=require('node:assert/strict')
const root=path.resolve(process.env.DSH_RESEARCH_PLUGIN || path.join(__dirname,'..'))
const folder=[
  process.env.DSH_RESEARCH_INSTALL,
  process.env.DSH_RESEARCH_CLI && path.resolve(path.dirname(process.env.DSH_RESEARCH_CLI),'../../../..'),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'Programs','DeepSeek Harness'),
  process.env.ProgramFiles && path.join(process.env.ProgramFiles,'DeepSeek Harness'),
  'D:/Programs/DeepSeek Harness'
].find(d=>d && fs.existsSync(path.join(d,'DeepSeek Harness.exe')))
if(!folder)throw Error('Set DSH_RESEARCH_INSTALL to the folder containing DeepSeek Harness.exe.')
const exe=path.join(folder,'DeepSeek Harness.exe')
const launcher=['--expose-internals',path.join(folder,'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'),'web']
const run=fs.mkdtempSync(path.join(process.env.DSH_CHAT_TEST_DIR || os.tmpdir(),'dsh-fixture-'))
const home=path.join(run,'home'), profile=path.join(home,'profiles/web')
const external=process.argv.includes('--full-access-fixture')
const dicom=process.argv.includes('--dicom')
const workspace=path.join(run,'synthetic'),target=path.join(external?run:workspace,dicom?'合成资料':'示例（2) 影像 √')
const noPane=process.argv.includes('--host-only')
const fresh=process.argv.includes('--fresh')
const demo=process.argv.includes('--demo')
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
  /^(PATH|PATHEXT|WINDIR|SYSTEMROOT|TEMP|TMP|LANG|LOCALAPPDATA|APPDATA|SYSTEMDRIVE|PROGRAMFILES|PROGRAMFILES\(X86\)|COMSPEC|OS|USERDOMAIN|USERNAME|DSH_RESEARCH_PYTHON)$/i.test(k)))
Object.assign(env,{ELECTRON_RUN_AS_NODE:'1',DSH_HOME:home,HOME:home,USERPROFILE:home,
  DSH_TELEMETRY_MODE:'DISABLED',LOCAL_IMAGING_MOCK_KEY:'test-key',
  NO_UPDATE_NOTIFIER:'1',npm_config_update_notifier:'false',npm_config_offline:'true',
  HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost'})
const clean=v=>String(v).replace(/([?&]token=)[^&\s"']+/g,'$1[redacted]').slice(0,800)
if(process.argv.includes('--clinical'))env.DSH_RESEARCH_SEGMENTER=path.join(__dirname,'fixtures','segment_adapter.py')
if(external)env.DSH_PERMISSION_MODE='danger-full-access' // confined to this disposable fixture
const hashFiles=(base=target)=>Object.fromEntries(fs.readdirSync(base,{recursive:true}).sort().map(entry=>{
  const file=path.join(base,entry),stat=fs.lstatSync(file)
  return [entry,stat.isFile()?[stat.mtimeMs,createHash('sha256').update(fs.readFileSync(file)).digest('hex')]:stat.isDirectory()?'dir':'other']
}))
const ctCase='CaseSyntheticCT',emptyCase='CaseSyntheticEmpty'
const ctSeries=[
  {uid:'1.2.840.3.4.5.6',number:'73184625',description:'LOCAL_SERIES_ONLY'},
  {uid:'1.2.840.3.4.5.8',number:'96251374',description:'LOCAL_SHIFTED_ONLY'}
]
function prepareDicom(){
  const local=path.join(root,'.venv','Scripts','python.exe')
  const python=env.DSH_RESEARCH_PYTHON||(fs.existsSync(local)?local:'python.exe')
  const result=spawnSync(python,['-I','-B',path.join(__dirname,'dsh_dicom_fixture.py'),
    path.join(target,ctCase),JSON.stringify(ctSeries)],
    {cwd:home,windowsHide:true,env,encoding:'utf8',timeout:30000})
  if(result.status!==0)throw Error('Cannot create synthetic CT series. '+clean(result.error||result.stderr))
  const empty=path.join(target,emptyCase,'1.2.840.3.4.5.7')
  fs.mkdirSync(empty,{recursive:true})
  for(const name of ['empty.dcm','empty.nii.gz'])fs.writeFileSync(path.join(empty,name),'')
  fs.writeFileSync(path.join(target,'cohort_visit.csv'),'patient_id,label\n'+ctCase+',0\n'+emptyCase+',1\n')
}
function prepare(port){
  fs.mkdirSync(home,{recursive:true})
  fs.mkdirSync(workspace,{recursive:true})
  if(dicom)prepareDicom()
  else fs.cpSync(path.join(root,'demo-data'),target,{recursive:true})
  const init=spawnSync(exe,[...launcher,'--dump-config'],{cwd:home,windowsHide:true,env,encoding:'utf8',timeout:30000})
  if(init.status!==0)throw Error('DSH profile bootstrap failed. '+clean(init.stderr))
  const manifest=path.join(profile,'package.json')
  const pkg=JSON.parse(fs.readFileSync(manifest,'utf8'))
  pkg.dependencies['dsh-research-data']='link:'+root.replaceAll('\\','/')
  pkg.dsh.profile.bundles.push('dsh-research-data')
  fs.mkdirSync(path.join(profile,'node_modules'),{recursive:true})
  fs.symlinkSync(root,path.join(profile,'node_modules','dsh-research-data'),'junction')
  fs.writeFileSync(manifest,JSON.stringify(pkg,null,2))
  const id=randomUUID(),now=new Date().toISOString()
  fs.mkdirSync(path.join(home,'storages'),{recursive:true})
  fs.writeFileSync(path.join(home,'storages','workspace.json'),JSON.stringify({
    unit:{name:'workspace',version:2},
    global:{initialized:true,workspaceIds:[id],archivedSessionIds:[],pinnedSessionIds:[],defaultWorkspaceId:id},
    tables:{workspaces:{[id]:{path:workspace,title:'Synthetic',sessionIds:[],createdAt:now,updatedAt:now}}}
  }))
  const patch=[
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      synthtest:',
    '        displayName: Local only',
    '        apiKeyEnv: LOCAL_IMAGING_MOCK_KEY',
    '        api: openai-completions',
    '        baseURL: http://127.0.0.1:'+port+'/v1',
    '        models:',
    '          - id: local-imaging',
    '            name: Imaging Mock',
    '            contextWindow: 131072',
    '- id: agent-default-model',
    '  config:',
    '    provider: synthtest',
    '    model: local-imaging',
    ''
  ].join('\n')
  fs.writeFileSync(path.join(profile,'cordis.patch.yml'),patch)
}
const steps=[
  ['inspect_imaging_data',{path:target,required:['T1','T2'],maskFor:'T2',manifest:'expected.csv',labelColumn:'outcome'},'请按默认规则整理 '+target+'，检查 T1、T2 和 T2 标注，对照 expected.csv 的 outcome 列。',9],
  ['filter_imaging_data',{status:'miss'},'只看有缺项的。',3],
  ['filter_imaging_data',{issue:'missing_label',refine:true},'在这些病例中只看缺标签的。',1],
  ['filter_imaging_data',{status:'all'},'恢复全部。',9]
]
if(demo)steps[0]=['inspect_imaging_data',{path:'demo'},'请按默认规则整理内置影像示例，检查序列、Mask 和病例表。',9]
const replies=[
  '实收 8 组，共 16 份影像和 7 份 Mask。应收名单有 9 组，其中 3 组有缺项，3 组待复核。右侧可逐例查看。',
  '已筛出 3 组，分别缺少序列、标注或整组资料。',
  '其中 1 组的结局字段未填写。右侧只显示这一组。',
  '已恢复全部 9 组。点击病例编号可以切换序列，查看影像和对应标注。'
]
// This turn must use the batch and filter set by local slash commands,
// even though the model never saw those commands in the conversation.
const describe={name:'describe_imaging_data',args:{},
  prompt:'帮我汇总刚才整理的影像和当前筛选情况，保持右侧清单不变。',
  reply:'本批共有 9 组，当前筛选保留 1 组缺标签的病例。'}
const nested=dicom?target:path.join(external?run:workspace,'资料（2) set √')
const layout={
  name:'probe_imaging_layout',args:dicom?{}:{path:''},total:2,shown:2,
  prompt:'帮我整理一下 '+nested+' 这个文件夹的数据，在右侧展示。',
  reply:dicom?'已整理两组资料，一组有两套 CT 序列，另一组有零字节文件。':'已按第三层病例编号整理两组影像，第二层目录作为病例标签。'
}
const ordinary={prompt:'给我一句简短的早安问候。',reply:'早安，祝你今天顺利。'}
const turns=[...steps.map(([name,args,prompt,shown],i)=>({name,args,prompt,shown,reply:replies[i]})),{...describe,shown:1},layout,ordinary]
let serial=0,current=0
const results=[],calls=[],firstRequest=[]
let probeResult,organizeArgs
function requestFacts(messages,tools,prompt){
  // Earlier turns can contain skill instructions. Only inspect the newly
  // submitted batch, before the model has had a chance to call any tool.
  const recent=messages.slice(messages.findLastIndex(m=>m.role==='assistant')+1)
  const text=recent.filter(m=>m.role==='user').map(m=>typeof m.content==='string'
    ?m.content:m.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')).join('\n')
  const skill=text.match(/<skill_content name="imaging-curation">([\s\S]*?)<\/skill_content>/)?.[1]
  return {
    tools,prompt:text.includes(prompt),injected:skill!==undefined,
    instructions:!!skill&&['<skill_instructions>','probe_imaging_layout','organize_imaging_data'].every(t=>skill.includes(t))
  }
}
const mock=http.createServer(async(req,res)=>{
  try {
    if(req.method!=='POST'||req.url!=='/v1/chat/completions'){res.writeHead(404);res.end();return}
    const bytes=[]
    for await(const chunk of req)bytes.push(chunk)
    const data=JSON.parse(Buffer.concat(bytes))
    const tools=(data.tools||[]).map(t=>t.function?.name)
    const {name,args,reply,prompt}=turns[current]
    let call,content='核对 T2 标注'
    const id=++serial
    if(tools.length){
      firstRequest[current]??=requestFacts(data.messages,tools,prompt)
      const request=(name,args)=>({id:'call_imaging_'+id,type:'function',function:{name,arguments:JSON.stringify(args)}})
      const last=data.messages.findLast(m=>m.role==='tool'||m.role==='user')
      if(name&&last?.role==='user'&&!calls[current]&&tools.includes(name)){
        calls[current]=name
        call=request(name,args)
      } else if(last?.role==='tool'&&turns[current].organize&&!turns[current].organized){
        const profile=JSON.parse(last.content)
        assert.ok(profile.layoutId && tools.includes('organize_imaging_data'))
        turns[current].organized=true
        call=request('organize_imaging_data',{...turns[current].organize(profile),layoutId:profile.layoutId})
      } else if(last?.role==='tool'&&turns[current].reset&&!turns[current].resetSent){
        const {layoutId}=JSON.parse(last.content)
        assert.ok(layoutId && tools.includes('organize_imaging_data'))
        turns[current].resetSent=true
        call=request('organize_imaging_data',{layoutId,caseLevel:1,labelLevel:0,clearRequirements:true})
      } else if(last?.role==='tool'&&turns[current]===layout&&probeResult===undefined){
        // The organization call must use the handle from the preceding
        // probe in this same turn. Never synthesize it in the fixture.
        probeResult=String(last.content)
        let layoutId
        try { layoutId=JSON.parse(probeResult).layoutId } catch { /* asserted below */ }
        if(layoutId&&tools.includes('organize_imaging_data')){
          organizeArgs=dicom?{layoutId,caseLevel:1,labelLevel:0,sequenceLevel:2}:{layoutId,caseLevel:3,labelLevel:2,sequenceLevel:0}
          call=request('organize_imaging_data',organizeArgs)
        }
      } else if(last?.role==='tool'){
        results[current]=String(last.content)
      }
      content=reply
    }
    const base={id:'chatcmpl-'+id,model:'local-imaging',created:Math.floor(Date.now()/1000)}
    const usage={prompt_tokens:1100,completion_tokens:35,total_tokens:1135}
    const finish=call?'tool_calls':'stop'
    if(data.stream){
      res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
      const send=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',
        choices:[{index:0,delta,finish_reason}],...(finish_reason?{usage}:{})})+'\n\n')
      send({role:'assistant',content:''})
      send(call?{tool_calls:[{index:0,...call}]}:{content})
      send({},finish)
      res.end('data: [DONE]\n\n')
    } else {
      res.writeHead(200,{'content-type':'application/json'})
      res.end(JSON.stringify({...base,object:'chat.completion',usage,choices:[
        {index:0,message:{role:'assistant',...(call?{tool_calls:[call]}:{content})},finish_reason:finish}]}))
    }
  } catch(e){console.error(clean(e));res.end()}
})
async function listen(server){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('No localhost URL received')),60000)
    const done=fn=>value=>{clearTimeout(timer);fn(value)}
    server.once('error',done(reject))
    server.once('exit',done(code=>reject(Error('Host exited with '+code))))
    const detect=s=>{
      const m=String(s).match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+/)
      if(m)done(resolve)(m[0])
      else if(/warn|error|invalid|failed|inject|plugin/i.test(String(s)))console.log('HOST',clean(s))
    }
    server.stdout.on('data',detect)
    server.stderr.on('data',detect)
  })
}
async function go(){
  let browser,server,page
  console.log('Test output',run)
  try{
    await new Promise(r=>mock.listen(0,'127.0.0.1',r))
    prepare(mock.address().port)
    const original=hashFiles()
    server=spawn(exe,[...launcher,'--host','127.0.0.1','--port','0','--no-open'],{cwd:home,windowsHide:true,env})
    const url=await listen(server)
    browser=await chromium.launch({channel:'chrome',headless:true})
    page=await browser.newPage({viewport:{width:1520,height:1040},locale:'zh-CN',acceptDownloads:true})
    page.setDefaultTimeout(8500)
    page.on('pageerror',e=>console.log('CLIENT ERROR',clean(e.message)))
    page.on('console',m=>{if(m.type()==='error')console.log('WEB',clean(m.text()).slice(0,180))})
    await page.route('**/*',r=>r.request().url().startsWith(new URL(url).origin+'/')||r.request().url().startsWith('data:')?r.continue():r.abort())
    await page.goto(url,{waitUntil:'domcontentloaded'})
    const find=t=>page.getByText(t,{exact:true})
    try{await find('继续').click({timeout:12000})}catch{}
    try{await find('开始使用').waitFor({timeout:2500});await page.keyboard.press('Escape');await find('开始使用').waitFor({state:'hidden',timeout:2000})}catch{}
    await find('Imaging Mock').first().waitFor()
    const entry=page.locator('textarea:visible,[contenteditable=true]:visible').last()
    async function send(prompt){
      await entry.focus()
      await page.keyboard.insertText(prompt)
      await page.keyboard.press('Enter')
    }
    async function ask(i){
      const {name,prompt,reply,shown,total=9}=turns[i]
      current=i
      await send(prompt)
      await find(reply).last().waitFor({timeout:15000})
      if(turns[i]===ordinary){
        const info=firstRequest[i]
        assert.ok(info.prompt&&!info.injected,'Ordinary follow-up got imaging instructions')
        for(const tool of ['pwsh','skill'])assert.ok(info.tools.includes(tool),'Missing restored tool '+tool)
        assert.equal(calls[i],undefined)
        console.log('PASS ordinary conversation restores general tools without fresh imaging instructions')
        return
      }
      assert.equal(calls[i],name,'Requested tool was missing from the DSH registry')
      if(turns[i]===layout){
        const info=firstRequest[i]
        assert.doesNotMatch(prompt,/\/imaging|影像|<skill_content/)
        assert.ok(info.prompt&&info.instructions,'Missing prompt or automatic imaging-curation instructions')
        for(const tool of ['probe_imaging_layout','organize_imaging_data'])assert.ok(info.tools.includes(tool),'Missing tool '+tool)
        const allowed=['probe_imaging_layout','organize_imaging_data','describe_imaging_data','filter_imaging_data']
        assert.deepEqual(info.tools.filter(t=>!allowed.includes(t)),[],'Unexpected tools during imaging organization')
        assert.ok(probeResult,'Expected a layout profile before organization')
        // "dualPhase" itself contains "alpha". Ignore just the two schema
        // keys, still checking every value and all other keys for leaks.
        assert.doesNotMatch(probeResult.replace(/"dualPhaseGroups"\s*:/g,''),/alpha|beta|siteA|T2(?:_mask)?\.nii\.gz|资料（2/i)
        const profile=JSON.parse(probeResult)
        assert.equal(profile.files,dicom?14:4)
        if(dicom){
          assert.deepEqual([profile.dicom,profile.nifti],[7,7])
          assert.deepEqual([profile.emptyDicom,profile.emptyNifti],[1,1])
          assert.equal(profile.levels.find(l=>l.level===2)?.uidHints,14)
          assert.ok(profile.patterns.some(p=>p.pattern.includes('/UID/')&&p.pattern.endsWith('.dcm')),
            'Expected a redacted UID folder in the DICOM layout')
        }else assert.deepEqual(profile.levels.map(l=>[l.level,l.distinct]),[[1,1],[2,2],[3,2]])
        assert.ok(typeof profile.layoutId==='string'&&profile.layoutId.length>0)
        assert.equal(organizeArgs?.layoutId,profile.layoutId)
      }
      assert.ok(results[i],'Expected a tool response')
      assert.doesNotMatch(results[i].replace(/"dualPhase(?:Groups|Studies)"\s*:/g,''),/P00\d|nii\.gz|[\\/]示例|alpha|beta|siteA|资料（2/i)
      assert.ok(!results[i].startsWith('Error:'),clean(results[i]))
      const summary=JSON.parse(results[i])
      assert.equal(summary.total,total)
      if(i===0)assert.deepEqual([summary.received,summary.completeModalities,summary.tableLabels],[8,7,8])
      assert.equal(summary.shown,shown)
      if(i===0)assert.deepEqual([summary.pass,summary.miss,summary.review],[3,3,3])
      console.log('Turn',firstRequest.filter(Boolean).length,turns[i]===layout?'probe_imaging_layout → organize_imaging_data':name,summary.shown,'/',summary.total)
      return summary
    }
    if(process.argv.includes('--partial')){
      await require('./dsh-partial.cjs')({page,ask,turns,firstRequest,run,workspace,downloadCsv,hashFiles})
      assert.deepEqual(hashFiles(),original)
      return
    }
    if(process.argv.includes('--named')){
      await require('./dsh-named.cjs')({page,ask,turns,firstRequest,run,workspace,downloadCsv,hashFiles})
      assert.deepEqual(hashFiles(),original)
      return
    }
    if(process.argv.includes('--large')){
      await require('./dsh-large.cjs')({page,ask,turns,firstRequest,run,workspace,downloadCsv,hashFiles})
      assert.deepEqual(hashFiles(),original)
      return
    }
    if(process.argv.includes('--clinical')){
      await require('./dsh-clinical.cjs')({page,ask,turns,firstRequest,run,workspace,downloadCsv,hashFiles})
      assert.deepEqual(hashFiles(),original)
      return
    }
    if(process.argv.includes('--management')){
      await require('./dsh-management.cjs')({page,ask,turns,send,results,firstRequest,run,workspace,downloadCsv,hashFiles})
      assert.deepEqual(hashFiles(),original)
      return
    }
    if(process.argv.includes('--rapid')){
      await ask(0)
      await checkRapidExports(page,ask)
      assert.deepEqual(hashFiles(),original)
      return
    }
    if(process.argv.includes('--corrections')){
      await require('./dsh-corrections.cjs')({page,ask,turns,send,results,firstRequest,run,target,root,workspace,downloadCsv,hashFiles})
      assert.deepEqual(hashFiles(),original)
      return
    }
    if(fresh||dicom){
      // The first message in a brand-new conversation must work without
      // a previous report, tool call, skill gesture or slash command.
      if(dicom)await checkDicom(page,ask)
      else await checkLayoutChain(page,ask,send)
      assert.deepEqual(hashFiles(),original)
      console.log('PASS natural-language first request in a fresh DSH conversation')
      return
    }
    for(const i of steps.keys()){
      const {shown}=await ask(i)
      if(!noPane){
        await checkPane(page,i,shown)
        if(i===0){
          await page.waitForFunction(()=>document.querySelector('.rd-report')?.getBoundingClientRect().right<=window.innerWidth+1)
          const pane=page.locator('.rd-report')
          const readiness=pane.locator('.rd-ready')
          await readiness.locator('summary').click()
          assert.match(await readiness.innerText(),/当前 9 组.*有底图 8.*有配对 4/)
          assert.match(await readiness.innerText(),/深度学习/)
          assert.match(await readiness.innerText(),/未指定数据划分/)
          await page.screenshot({path:path.join(run,'preflight.png')})
          await readiness.locator('summary').click()
          console.log('PASS experiment preflight uses actual images and verified pairs')
          const t1=pane.getByRole('button',{name:/^T1\s*0$/})
          const t2=pane.getByRole('button',{name:/^T2\s*4$/})
          for(const [button,n] of [[t2,4],[t1,0],[t1,4],[t2,9]]){
            await button.click()
            await pane.getByText('当前 '+n+' / 9 组',{exact:true}).waitFor()
            assert.equal(await t1.getAttribute('aria-pressed'),String(n===0))
            assert.equal(await t2.getAttribute('aria-pressed'),String(n!==9))
            if(n===4)assert.deepEqual(await pane.locator('.rd-case strong').allTextContents(),['P001','P002','P003','P008'])
            if(n===4)assert.match(await readiness.locator('summary').innerText(),/当前 4 组.*有底图 4.*有配对 4/)
            if(n===0)assert.equal(await pane.getByText('导出当前',{exact:true}).isDisabled(),true)
          }
          console.log('PASS T2 and T1 pairing intersection and deselection')
          await pane.locator('.rd-case').filter({hasText:'P001'}).click()
          await pane.locator('.inspector img.overlay').waitFor()
          await page.screenshot({path:path.join(run,'browser.png')})
          await pane.getByText('返回',{exact:true}).click()
        }
      }
      await page.screenshot({path:path.join(run,'step'+i+'.png')})
    }
    if(!noPane) {
      const pane=page.locator('.rd-report')
      await checkWorkflow(page,ask)
      await checkContinuity(page,ask,send)
      await pane.locator('.rd-case').filter({hasText:'P001'}).click()
      await pane.locator('.inspector img.overlay').waitFor()
      await page.screenshot({path:path.join(run,'overlay.png')})
      const series=name=>pane.locator('.rd-sequences button').filter({hasText:name}).first()
      const choose=id=>pane.locator('.rd-case-list button').filter({hasText:id}).click()
      await series('T1').click()
      await pane.locator('.rd-current').filter({hasText:'T1'}).waitFor()
      await pane.locator('.viewer img').first().waitFor()
      assert.equal(await pane.locator('.viewer img.overlay').count(),0)
      assert.equal(await pane.locator('.rd-masks button').count(),0)
      await series('T2').click()
      await pane.locator('.viewer img.overlay').waitFor()
      assert.equal(await pane.locator('.rd-masks button').count(),1)
      assert.match(await pane.locator('.rd-masks button').innerText(),/T2_mask\.nii\.gz/)
      await choose('P004')
      await pane.getByText(/11\.5 mm/).waitFor()
      assert.equal(await pane.locator('.inspector button[role=switch]').isDisabled(),true)
      await choose('P007')
      await pane.getByText(/outcome 未填写/).waitFor()
      assert.equal(await pane.locator('.rd-masks button').count(),0)
      await choose('P006')
      assert.equal(await pane.locator('.rd-sequences button').count(),3)
      await choose('P001')
      await pane.locator('.viewer img.overlay').waitFor()
      await page.setViewportSize({width:1080,height:820})
      await pane.locator('.rd-sequences button').first().waitFor()
      await series('T1').click()
      await pane.locator('.rd-current').filter({hasText:'T1'}).waitFor()
      await page.screenshot({path:path.join(run,'compact.png')})
      await pane.getByText('返回',{exact:true}).click()
      await pane.locator('.tabs .miss').click()
      await pane.getByText('当前 3 / 9 组',{exact:true}).waitFor()
      await pane.locator('.tabs .all').click()
      await pane.getByText('当前 9 / 9 组',{exact:true}).waitFor()
      const serialBefore=serial
      for(const [args,n] of [['缺标签',1],['替换 缺项',3],[target,9]]){
        await send('/imaging '+args)
        await pane.getByText('当前 '+n+' / 9 组',{exact:true}).waitFor()
      }
      await pane.locator('.rd-breakdown > summary').click()
      await pane.getByText(/未指定必需序列/).waitFor()
      assert.equal(await pane.getByText(/没有应收名单/).count(),0)
      await send('/imaging 缺标签')
      await pane.getByText('当前 1 / 9 组',{exact:true}).waitFor()
      const caseIds=()=>pane.locator('.rd-case strong').allTextContents()
      assert.deepEqual(await caseIds(),['P007'])
      assert.equal(serial,serialBefore,'Slash commands should not contact the model')
      console.log('PASS local slash commands, path-only roster detection and narrow pane')
      const summary=await ask(steps.length)
      assert.deepEqual([summary.pass,summary.miss,summary.review],[0,1,0])
      // A prior model-led scan required T1/T2. This path-only scan did not.
      assert.equal(summary.hasRequirements,false)
      await pane.getByText('当前 1 / 9 组',{exact:true}).waitFor()
      await pane.getByText(/未指定必需序列/).waitFor()
      assert.deepEqual(await caseIds(),['P007'])
      await page.screenshot({path:path.join(run,'describe.png')})
      console.log('PASS local slash commands → same-session chat summary without resetting the filter')
      await checkDirectoryLabels(page,send)
    }
    await checkLayoutChain(page,ask,send)
    assert.deepEqual(hashFiles(),original)
    console.log('PASS',noPane?'DSH chat/host':'DSH chat/host/pane','and unmodified synthetic files')
  }catch(e){
    console.error(clean(e.stack))
    process.exitCode=1
    if(page){
      console.log(clean(await page.locator('body').innerText()))
      await page.screenshot({path:path.join(run,'failed.png')})
    }
  }finally{await browser?.close();server?.kill();mock.closeAllConnections();mock.close()}
}
async function checkRapidExports(page,ask) {
  const pane=page.locator('.rd-report')
  const button=pane.getByText('导出当前',{exact:true})
  const pending=['P004','P005','P006'], missing=['P003','P007','P009']
  const before=['P001','P002','P003','P008'], after=['P001','P002','P003','P006','P008']
  const downloads=[]
  page.on('download',d=>downloads.push(d))
  await pane.getByText('当前 9 / 9 组',{exact:true}).waitFor()
  await page.waitForFunction(()=>document.querySelector('.rd-report')?.getBoundingClientRect().right<=window.innerWidth+1)
  await page.screenshot({path:path.join(run,'inventory-064.png')})
  for(const delay of [0,100,500,1500]){
    const check=async(label,ids,stage)=>{
      // Do not wait for the sidebar poll before downloading. In the zero
      // delay case click in the browser immediately after the reply.
      const event=page.waitForEvent('download')
      const n=downloads.length
      if(delay)await page.waitForTimeout(delay)
      await button.evaluate(el=>el.click())
      const filename=path.join(run,'rapid-'+delay+'-'+stage+'.csv')
      await (await event).saveAs(filename)
      const [header,...rows]=fs.readFileSync(filename,'utf8').trim().split(/\r?\n/).map(line=>
        Array.from(line.matchAll(/"((?:[^"]|"")*)"/g),m=>m[1].replaceAll('""','"')))
      const column=name=>rows.map(row=>row[header.indexOf(name)])
      assert.deepEqual(column('研究编号'),ids)
      assert.deepEqual(column('当前条件'),ids.map(()=>label))
      assert.deepEqual(column('当前候选组数'),ids.map(()=>String(ids.length)))
      assert.deepEqual(column('人工指定对应'),ids.map(id=>stage==='confirm'&&id==='P006'?
        'P006/T2_mask.nii.gz → P006/T2_b.nii.gz':''))
      await pane.locator('.rd-chip').getByText(label,{exact:true}).waitFor()
      assert.deepEqual(await pane.locator('.rd-case strong').allTextContents(),ids)
      assert.equal(downloads.length,n+1)
    }
    for(const [args,label,ids,stage] of [
      [{status:'miss'},'有缺项',missing,'missing'],
      [{status:'review'},'待复核',pending,'review'],
      [{paired:['T2']},'T2 配对',before,'pair']
    ]){
      const i=turns.push({name:'filter_imaging_data',args:{action:'replace',...args},
        prompt:'重新从整批筛选，只保留'+label+'的组。',shown:ids.length,
        reply:'已更新清单，第 '+(turns.length+1)+' 轮共有 '+ids.length+' 组。'})-1
      await ask(i)
      await check(label,ids,stage)
    }
    await pane.locator('.rd-next button').filter({hasText:'P006'}).click()
    await pane.locator('.rd-excluded #rd-choose').selectOption('P006/T2_b.nii.gz')
    await pane.locator('.rd-excluded .rd-manual .accent').click()
    await pane.locator('.inspector .undo').waitFor()
    await pane.getByText('返回',{exact:true}).click()
    await check('T2 配对',after,'confirm')
    await pane.locator('.rd-case').filter({hasText:'P006'}).click()
    await pane.locator('.rd-sequences button').filter({hasText:'T2_b'}).click()
    await pane.locator('.inspector .undo').click()
    await button.waitFor()
    await check('T2 配对',before,'undo')
    console.log('PASS rapid CSV after filters, equal-count replacement, confirmation and undo at',delay,'ms')
  }
  assert.equal(downloads.length,20)
  // The original incident was a non-empty selection becoming empty.
  // Single phases remain eligible, but no conversion links the two phases
  // to the same exam. Never emit the old CSV while the sidebar catches up.
  const source=require('./fixtures/review.cjs')(workspace)(4)
  const initial=hashFiles(source)
  await ask(turns.push({name:'probe_imaging_layout',args:{},organize:()=>({caseLevel:1,labelLevel:0}),
    prompt:'请整理 '+source+' 这个文件夹里的影像，在右侧展示。',reply:'已盘点三组。',
    shown:3,total:3})-1)
  await pane.getByText('当前 3 / 3 组',{exact:true}).waitFor()
  await ask(turns.push({name:'filter_imaging_data',args:{phase:'arterial_paired'},
    prompt:'只保留动脉期配对的。',reply:'动脉期有三组配对。',shown:3,total:3})-1)
  const arterial=await downloadCsv(page,'arterial.csv')
  assert.deepEqual(arterial.match(/(?<=^")P00\d/gm),['P001','P002','P003'])
  assert.equal(arterial.match(/"动脉期配对"/g)?.length,3)
  await pane.locator('.rd-chip span').filter({hasText:'动脉期配对'}).waitFor()
  await ask(turns.push({name:'filter_imaging_data',args:{phase:'dual_paired'},
    prompt:'改为只保留同次检查双期均配对的。',reply:'同次检查的双期配对为零组。',shown:0,total:3})-1)
  await button.evaluate(el=>el.click())
  await pane.getByText('当前 0 / 3 组',{exact:true}).waitFor()
  assert.equal(await button.isDisabled(),true)
  await page.waitForTimeout(1500)
  assert.equal(downloads.length,21)
  assert.deepEqual(hashFiles(source),initial)
  console.log('PASS 04 same IDs with new condition, then empty selection suppresses stale CSV')
}
async function checkWorkflow(page,ask) {
  const pane=page.locator('.rd-report')
  const size=n=>pane.getByText('当前 '+n+' / 9 组',{exact:true}).waitFor()
  const rows=()=>pane.locator('.rd-case strong').allTextContents()
  const open=id=>pane.locator('.rd-case').filter({hasText:id}).click()
  const back=()=>pane.getByText('返回',{exact:true}).click()
  const select=(key,value)=>pane.locator('[data-filter="'+key+'"][data-value="'+value+'"]')
  const clear=async()=>{await pane.locator('.rd-clear').click();await size(9)}
  const step=async(prompt,name,args,shown,reply)=>{
    const index=turns.push({prompt,name,args,shown,reply})-1
    const result=await ask(index)
    assert.ok(firstRequest[index].injected && !firstRequest[index].tools.includes('pwsh'))
    if(prompt.includes('排除了这些数据'))assert.deepEqual(firstRequest[index].tools,['describe_imaging_data'])
    assert.doesNotMatch(results[index],/removed|\.nii|P00\d|T2_b|\.csv|sessionId|revision/)
    return result
  }
  const miss=select('status','miss'), pair=select('paired','T2')
  for(const [a,b,n] of [[miss,pair,3],[pair,miss,4]]){
    await a.click();await size(n)
    await b.click();await size(1)
    assert.deepEqual(await rows(),['P003'])
    assert.equal(await pane.locator('.rd-chip').count(),2)
    await pane.locator('.rd-chip').last().click();await size(n)
    await clear()
  }
  await pane.locator('.rd-conditions > summary').click()
  await select('images','T1').click();await size(7)
  await select('images','T2').click()
  await pane.locator('.rd-chip').nth(1).waitFor()
  await select('fields','outcome').click();await size(6)
  await pair.click();await size(3)
  assert.deepEqual(await rows(),['P001','P002','P008'])
  await pane.locator('.rd-conditions > summary').click()
  await pane.locator('.rd-steps > summary').click()
  await pane.locator('.rd-step > summary').last().click()
  const excluded=pane.locator('.rd-removed')
  await excluded.waitFor()
  assert.deepEqual(await excluded.locator('b').allTextContents(),['P004','P005','P006'])
  await excluded.scrollIntoViewIfNeeded()
  const candidates=await downloadCsv(page,'candidates.csv')
  assert.match(candidates,/筛选过程/)
  assert.deepEqual(candidates.match(/(?<=^")P00\d/gm),['P001','P002','P008'])
  const described=await step('刚才主要是因为什么原因排除了这些数据？','describe_imaging_data',{},3,
    '当前有 3 组候选。最后一步分别因空间不符、标注为空和对应待定排除了 1 组。')
  assert.deepEqual(described.steps.map(s=>s.remaining),[7,7,6,3])
  assert.deepEqual([described.review,described.batch.review,described.batch.pairedCounts.T2],[0,3,4])
  assert.equal(described.steps.at(-1).reasons.length,3)
  await pane.locator('.rd-items').scrollIntoViewIfNeeded()
  await page.screenshot({path:path.join(run,'workflow.png')})
  const proposal=await step('如果不要求 T1，还剩多少组？','simulate_imaging_data',{action:'remove',images:['T1']},4,
    '试算为 4 组。右栏仍为 3 组，筛选和导出范围未改变。')
  assert.deepEqual(firstRequest[current].tools.sort(),['describe_imaging_data','simulate_imaging_data'])
  assert.equal(proposal.simulation,true)
  assert.equal(proposal.currentShown,3)
  assert.deepEqual(proposal.steps.map(s=>s.remaining),[8,7,4])
  const live=await step('那实际清单还有几组？','describe_imaging_data',{includeSimulation:true},3,
    '当前仍为 3 组。刚才试算的 4 组尚未应用。')
  assert.equal(live.pendingSimulation.shown,4)
  assert.deepEqual(live.steps,described.steps)
  await size(3)
  assert.deepEqual(await rows(),['P001','P002','P008'])
  assert.equal(await pane.locator('.rd-chip').count(),4)
  assert.equal(await downloadCsv(page,'simulation.csv'),candidates)
  await page.screenshot({path:path.join(run,'simulation-062.png')})
  await step('就按刚才的来。','filter_imaging_data',{applySimulation:true},4,'已应用试算，保留 4 组。')
  await size(4)
  assert.deepEqual(await rows(),['P001','P002','P003','P008'])
  assert.equal(await pane.locator('.rd-chip').count(),3)
  console.log('PASS read-only what-if, unchanged right pane/CSV, follow-up and explicit apply')
  await size(4)
  await clear()
  await open('P006')
  const chooser=pane.locator('.rd-manual #rd-choose')
  for(const file of ['T2_a.nii.gz','T2_b.nii.gz']){
    await chooser.selectOption('P006/'+file)
    await pane.locator('.rd-current').filter({hasText:file}).waitFor()
    await pane.locator('.viewer img').first().waitFor()
    assert.equal(await pane.locator('.viewer img.overlay').count(),0)
  }
  await page.screenshot({path:path.join(run,'review-session.png')})
  await pane.locator('.rd-manual').getByText('确认并复查',{exact:true}).click()
  await pane.locator('.inspector .undo').waitFor()
  await pane.locator('.viewer img.overlay').waitFor()
  await page.screenshot({path:path.join(run,'confirmed-session.png')})
  await back();await size(9)
  assert.match(await pair.innerText(),/5/)
  const updated=await step('现在还有多少组需要复核？','describe_imaging_data',{},9,'当前 2 组待复核，T2 配对候选共 5 组。')
  assert.deepEqual([updated.pass,updated.miss,updated.review,updated.manualCount,updated.pairedCounts.T2],[4,3,2,1,5])
  await step('再筛选 T2 配对标注。','filter_imaging_data',{paired:['T2'],action:'add'},5,'当前保留 5 组 T2 配对候选。')
  await size(5)
  assert.ok((await rows()).includes('P006'))
  const output=path.join(run,'agent-export.csv')
  const [download,summary]=await Promise.all([page.waitForEvent('download',{timeout:20000}),
    step('导出当前筛选结果。','describe_imaging_data',{exportCurrent:true},5,'已请求在本机下载 5 组候选清单。')])
  assert.ok(summary.exportRequested)
  assert.deepEqual([summary.review,summary.batch.review,summary.batch.pairedCounts.T2],[0,2,5])
  await download.saveAs(output)
  const csv=fs.readFileSync(output,'utf8')
  assert.deepEqual(csv.match(/(?<=^")P00\d/gm),['P001','P002','P003','P006','P008'])
  assert.ok(csv.split(/\r?\n/).find(l=>l.startsWith('"P006",')).split('T2_mask.nii.gz → P006/T2_b.nii.gz').length>=3)
  await open('P006')
  await pane.locator('.rd-sequences button').filter({hasText:'T2_b'}).click()
  await pane.locator('.inspector .undo').click()
  await size(4)
  assert.ok(!(await rows()).includes('P006'))
  await clear()
  const undone=await step('刚才撤销确认后有多少组待复核？','describe_imaging_data',{},9,'撤销后 3 组待复核，T2 配对候选恢复到 4 组。')
  assert.deepEqual([undone.manualCount,undone.review,undone.pairedCounts.T2],[0,3,4])
  console.log('PASS order-independent filters, exclusions, candidate CSV, shared manual review, Agent download and undo')
}

async function checkContinuity(page,ask,send) {
  const pane=page.locator('.rd-report')
  const size=n=>pane.getByText('当前 '+n+' / 9 组',{exact:true}).waitFor()
  const rows=()=>pane.locator('.rd-case strong').allTextContents()
  const chips=()=>pane.locator('.rd-chip span').allTextContents()
  const command=async(args,n)=>{await send('/imaging '+args);await size(n)}
  const query=async(prompt,shown,reply,extra={})=>{
    const i=turns.push({name:'describe_imaging_data',args:{},prompt,shown,reply,...extra})-1
    const result=await ask(i)
    assert.ok(firstRequest[i].injected)
    assert.doesNotMatch(results[i],/removed|reviewId|reviewSource|P00\d|\.nii|\.csv|revision/)
    return result
  }
  const before=['P001','P002','P008'], after=['P001','P002','P006','P008']
  const csvIds=csv=>csv.match(/(?<=^")P00\d/gm)
  const trace=pane.locator('.rd-steps'), last=pane.locator('.rd-step').last()
  const excluded=last.locator('.rd-removed'), review=excluded.locator('.rd-review')
  const picker=pane.locator('.rd-excluded #rd-choose')
  const demoFiles=hashFiles(path.join(root,'demo-data'))
  await command('示例',9)
  await command('影像 T1+T2',7)
  await pane.locator('.rd-chip').nth(1).waitFor()
  await command('字段 结局',6)
  await command('配对 T2',3)
  assert.deepEqual(await rows(),before)
  const filters=await chips()
  assert.deepEqual(filters,['有 T1 影像','有 T2 影像','结局已填写','T2 配对'])
  await trace.locator('> summary').click()
  await last.locator('> summary').click()
  await excluded.waitFor()
  assert.deepEqual(await excluded.locator('b').allTextContents(),['P004','P005','P006'])
  assert.deepEqual(await review.allTextContents(),['复核'])
  assert.equal(await review.getAttribute('title'),'复核 P006')
  const pending=await query('为什么最后一步排除了这些数据？',3,
    '最后一步从 6 组筛到 3 组。网格不符、标注无前景和对应关系待确认各 1 组。可以在筛选过程中直接复核对应关系。')
  assert.deepEqual(pending.steps.map(s=>s.remaining),[7,7,6,3])
  assert.equal(pending.steps.at(-1).reasons.length,3)
  await pane.locator('.rd-items').scrollIntoViewIfNeeded()
  await page.screenshot({path:path.join(run,'steps-061.png')})
  await review.click()
  await picker.waitFor()
  await pane.locator('.rd-cancel').click()
  await size(3)
  assert.ok(await review.isVisible())
  assert.deepEqual(await rows(),before)
  assert.deepEqual(await chips(),filters)
  await review.click()
  for(const file of ['T2_a.nii.gz','T2_b.nii.gz']){
    await picker.selectOption('P006/'+file)
    await pane.locator('.rd-current').filter({hasText:file}).waitFor()
    await pane.locator('.rd-trial-toggle').click()
    await pane.locator('.rd-trial-label').waitFor()
    await pane.locator('.viewer img.overlay').waitFor()
  }
  await page.screenshot({path:path.join(run,'trial-061.png')})
  const exportByChat=async(n,filename)=>{
    const [download,result]=await Promise.all([page.waitForEvent('download',{timeout:18000}),
      query('导出当前符合条件的数据清单。',n,'已请求导出当前 '+n+' 组候选到本机。',{args:{exportCurrent:true}})])
    assert.ok(result.exportRequested)
    const output=path.join(run,filename)
    await download.saveAs(output)
    return fs.readFileSync(output,'utf8')
  }
  // A pending preview is not a candidate or a saved mapping.
  const during=await exportByChat(3,'during.csv')
  assert.deepEqual(csvIds(during),before)
  assert.doesNotMatch(during,/P006/)
  await pane.locator('.rd-excluded .rd-manual .accent').click()
  await pane.locator('.inspector .undo').waitFor()
  await pane.locator('.rd-notice').filter({hasText:'由 3 组更新为 4 组'}).waitFor()
  await pane.getByText('返回',{exact:true}).click()
  await size(4)
  assert.deepEqual(await rows(),after)
  assert.deepEqual(await chips(),filters)
  assert.deepEqual(await excluded.locator('b').allTextContents(),['P004','P005'])
  const now=await query('目前符合这些研究条件的还有多少组？',4,'当前符合研究条件的有 4 组。')
  assert.deepEqual(now.steps.map(s=>s.remaining),[7,7,6,4])
  assert.deepEqual([now.batch.review,now.batch.pairedCounts.T2,now.manualCount],[2,5,1])
  const included=await query('刚才人工确认的数据是否已经纳入？',4,'刚才人工确认的那组已纳入当前候选，清单共 4 组。')
  assert.deepEqual(included.lastReview,{action:'confirm',included:true})
  await pane.locator('.rd-items').scrollIntoViewIfNeeded()
  await page.screenshot({path:path.join(run,'result-061.png')})
  const csv=await exportByChat(4,'after.csv')
  assert.deepEqual(csvIds(csv),after)
  assert.match(csv,/P006\/T2_mask.nii.gz → P006\/T2_b.nii.gz/)
  await pane.locator('.rd-case').filter({hasText:'P006'}).click()
  await pane.locator('.rd-sequences button').filter({hasText:'T2_b'}).click()
  await pane.locator('.inspector .undo').click()
  await size(3)
  assert.deepEqual(await chips(),filters)
  assert.deepEqual(await rows(),before)
  assert.deepEqual(csvIds(await downloadCsv(page,'undo.csv')),before)
  const undone=await query('撤销人工指定后，目前符合这些研究条件的还有多少组？',3,'撤销后恢复为 3 组。')
  assert.deepEqual(undone.lastReview,{action:'undo',included:false})
  assert.deepEqual([undone.batch.review,undone.batch.pairedCounts.T2,undone.manualCount],[3,4,0])
  assert.deepEqual(hashFiles(path.join(root,'demo-data')),demoFiles)
  console.log('PASS excluded review, trial, cancellation, agent, CSV and undo 9 -> 7 -> 6 -> 3 -> 4 -> 3')
  await command('全部',9)
  const scope=pane.locator('.rd-conditions')
  await scope.locator('> summary').click()
  for (const [label,id] of [['缺指定标注','P007'],['缺必需序列','P003']]){
    const button=scope.getByText(label,{exact:true})
    await button.click();await size(1)
    assert.deepEqual(await rows(),[id])
    await button.click();await size(9)
  }
  await scope.getByText('必需序列齐全',{exact:true}).click()
  await size(7)
  await command('配对 T2',3)
  const updated=await query('重新整理当前目录，明确清除课题检查要求。',4,'已取消课题要求，保留独立的 T2 配对条件，共 4 组。',
    {name:'probe_imaging_layout',reset:true})
  assert.deepEqual(updated.invalidatedFilters.map(f=>f.label),['必需序列齐全'])
  await size(4)
  assert.deepEqual(await chips(),['T2 配对'])
  assert.deepEqual(await rows(),['P001','P002','P003','P008'])
  await pane.locator('.rd-invalidated').filter({hasText:'必需序列齐全'}).waitFor()
  assert.equal(await pane.locator('.rd-checks').getByText('尚未设置，无法判断',{exact:true}).count(),2)
  const retained=await downloadCsv(page,'retained.csv')
  assert.deepEqual(csvIds(retained),await rows())
  assert.doesNotMatch(retained,/必需序列齐全/)
  await command('示例',9)
  console.log('PASS invalidated dependent filter only; independent T2 and CSV retained')
}

// Sample the decoded PNG at six fixed coordinates. Each synthetic physical
// slice has exactly one bright marker, in a different row for each series.
async function checkMarker(image,position,overlay=false){
  const samples=await image.evaluate(async(img,alpha)=>{
    await img.decode()
    const canvas=document.createElement('canvas')
    canvas.width=img.naturalWidth
    canvas.height=img.naturalHeight
    const ctx=canvas.getContext('2d')
    ctx.drawImage(img,0,0)
    return [14,34].flatMap(y=>[12,32,52].map(x=>ctx.getImageData(x,y,1,1).data[alpha?3:0]))
  },overlay)
  const peak=samples[position]
  assert.ok(peak>Math.max(...samples.filter((_,i)=>i!==position))+50,
    (overlay?'Mask':'CT')+' marker mismatch at '+position+' in '+samples.join(','))
}
async function checkDicom(page,ask){
  const summary=await ask(turns.indexOf(layout))
  const privateValues=[ctCase,emptyCase,'1.2.840.','NeverSend','LOCAL_PATIENT_ONLY',
    ...ctSeries.flatMap(({number,description})=>[number,description])]
  for(const output of [probeResult,results[turns.indexOf(layout)]]){
    for(const value of privateValues){
      assert.ok(!output.toLowerCase().includes(value.toLowerCase()),'Private DICOM metadata reached the model')
    }
  }
  assert.deepEqual([summary.dicomSeries,summary.dicomFiles,summary.dicomCases,summary.dicomModalities],
    [2,6,1,{CT:2}])
  assert.deepEqual([summary.masks,summary.maskCases],[3,1])
  assert.deepEqual([summary.dicomPreviewableSeries,summary.dicomOverlayMasks,summary.dicomOverlayCases],[2,2,1])
  assert.deepEqual([summary.dicomCandidateOverlays,summary.dicomCandidateGroups],[2,1])
  assert.deepEqual([summary.tableMatched,summary.tableFilled],[2,2])
  assert.doesNotMatch(results[turns.indexOf(layout)],/tableValues|binaryLabels|cohort_visit/)
  assert.deepEqual([summary.emptyDicom,summary.emptyNifti,summary.zeroByteCases,summary.invalidDicom],[1,1,1,0])
  assert.equal(summary.zeroOnlyCases,1)
  console.log('PASS anonymized DICOM probe and same-turn CT and zero-byte counts')
  if(noPane)return
  const pane=page.locator('.rd-report')
  await pane.getByText('当前 2 / 2 组',{exact:true}).waitFor()
  assert.deepEqual((await pane.locator('.rd-case strong').allTextContents()).sort(),[ctCase,emptyCase])
  assert.match(await pane.locator('.rd-table').innerText(),/label 0 有 1 组 · 1 有 1 组/)
  await pane.getByRole('button',{name:'查看叠加',exact:true}).waitFor()
  for(const [id,value] of [[ctCase,'0'],[emptyCase,'1']]){
    const row=pane.locator('.rd-case').filter({hasText:id})
    assert.equal(await row.locator('.rd-local-label').innerText(),'label '+value)
  }
  const initial=await downloadCsv(page,'dicom.csv')
  const [header,...rows]=initial.trim().split(/\r?\n/).map(line=>
    Array.from(line.matchAll(/"((?:[^"]|"")*)"/g),m=>m[1].replaceAll('""','"')))
  assert.deepEqual(rows.map(row=>row[header.indexOf('label 填写情况')]),['已填','已填'])
  assert.ok(!header.includes('label'))
  for(const row of rows)assert.doesNotMatch(row[header.indexOf('标注 → 影像')],/瘤体|瘤周/)
  await pane.locator('.rd-breakdown > summary').click()
  await pane.getByText(/零字节 2 个（DICOM 1，NIfTI 1）/).waitFor()
  await pane.locator('.rd-breakdown > summary').click()
  const paired=pane.getByRole('button',{name:/DICOM 可叠加 Mask/})
  const candidates=pane.getByRole('button',{name:/DICOM 可试叠加/})
  await candidates.click()
  await pane.getByText('当前 1 / 2 组',{exact:true}).waitFor()
  assert.equal(await paired.getAttribute('aria-pressed'),'false')
  assert.deepEqual(await pane.locator('.rd-case strong').allTextContents(),[ctCase])
  await candidates.click()
  await pane.getByText('当前 2 / 2 组',{exact:true}).waitFor()
  await paired.click()
  await pane.getByText('当前 1 / 2 组',{exact:true}).waitFor()
  assert.deepEqual(await pane.locator('.rd-case strong').allTextContents(),[ctCase])
  await paired.click()
  await pane.getByText('当前 2 / 2 组',{exact:true}).waitFor()
  await pane.locator('.rd-case').filter({hasText:ctCase}).click()
  await pane.locator('.rd-table-detail').filter({hasText:'label 0'}).waitFor()
  const detail=pane.locator('.inspector .rd-dicom')
  const series=pane.locator('.rd-sequences button.rd-series')
  const viewer=pane.locator('.inspector .viewer')
  const overlay=viewer.locator('img.overlay')
  const slider=pane.locator('.inspector input[aria-label="切片"]')
  const toggle=pane.locator('.inspector button[role=switch]')
  async function selectSeries({number,description}){
    const button=series.filter({hasText:number})
    await button.click()
    await detail.getByText(description,{exact:true}).waitFor()
    assert.equal(await button.getAttribute('aria-pressed'),'true')
    assert.match(await detail.innerText(),new RegExp('CT.*'+number))
    assert.match(await detail.innerText(),/3 个读头成功/)
  }
  async function frame(z,shifted=false){
    await viewer.locator('.v1').filter({hasText:new RegExp('CT.*Z\\s*'+z+'\\b')}).waitFor()
    assert.equal(await slider.inputValue(),String(z))
    assert.equal(await slider.getAttribute('max'),'3')
    await checkMarker(viewer.locator('img:not(.overlay)'),(shifted?3:0)+z-1)
    if(shifted)assert.equal(await overlay.count(),0,'A shifted Mask was overlaid on the CT')
    else await checkMarker(overlay,z-1,true)
  }
  await detail.getByText(ctSeries[0].description,{exact:true}).waitFor()
  await selectSeries(ctSeries[0])
  assert.equal(await series.count(),2)
  await frame(2) // maximum Mask area
  const choices=pane.locator('.rd-masks button')
  assert.equal(await choices.count(),4)
  assert.equal(await pane.locator('.rd-overlay-candidate').count(),2)
  await toggle.click()
  await overlay.waitFor({state:'hidden'})
  assert.equal(await toggle.getAttribute('aria-checked'),'false')
  await checkMarker(viewer.locator('img:not(.overlay)'),1)
  await toggle.click()
  await frame(2)
  assert.equal(await toggle.getAttribute('aria-checked'),'true')
  await page.screenshot({path:path.join(run,'ct-series.png')})
  // Both filename order and InstanceNumber are reversed relative to IPP.
  for(const [delta,z] of [[120,3],[-120,2],[-120,1]]){
    await viewer.hover()
    await page.mouse.wheel(0,delta)
    await frame(z)
  }
  await pane.getByRole('button',{name:'下一标注层'}).click()
  await frame(2)
  await choices.filter({hasText:'sparse_mask'}).click()
  await frame(3)
  await slider.fill('1')
  await viewer.getByText('本层无标注',{exact:true}).waitFor()
  assert.equal(await overlay.count(),0)
  await pane.getByRole('button',{name:'下一标注层'}).click()
  await frame(3)
  for(const [file,z] of [['瘤体.nii.gz',1],['瘤周5mm.nii.gz',3]]){
    await choices.filter({hasText:file}).click()
    await frame(z)
    await viewer.getByText('候选叠加 · 用途待确认',{exact:true}).waitFor()
    assert.match(await detail.innerText(),/36 个非零体素/)
    assert.equal(await pane.locator('.rd-manual,.inspector .undo').count(),0)
  }
  await pane.screenshot({path:path.join(run,'candidate-overlay.png')})
  await choices.filter({hasText:'aligned_mask'}).click()
  await frame(2)
  assert.equal(await viewer.locator('.rd-candidate-label').count(),0)
  await selectSeries(ctSeries[1])
  await frame(2,true)
  assert.equal(await pane.locator('.rd-masks button').count(),0)
  const refused=pane.locator('.rd-unbound').filter({hasText:'shifted_mask.nii.gz'})
  await refused.waitFor()
  assert.match(await refused.innerText(),/瘤体\.nii\.gz/)
  assert.match(await refused.innerText(),/物理|坐标|空间|原点|网格|位置|不一致|不匹配|无法叠加/)
  await page.screenshot({path:path.join(run,'shifted-ct.png')})
  await selectSeries(ctSeries[0])
  await frame(2)
  await pane.getByText('返回',{exact:true}).click()
  assert.equal(await downloadCsv(page,'dicom-after.csv'),initial)
  await pane.locator('.rd-case').filter({hasText:ctCase}).click()
  await pane.locator('.rd-case-list button').filter({hasText:emptyCase}).click()
  await pane.locator('.rd-table-detail').filter({hasText:'label 1'}).waitFor()
  await pane.locator('.inspector .empty').filter({hasText:'零字节 2 个'}).waitFor()
  assert.equal(await detail.count(),0)
  assert.equal(await viewer.locator('img').count(),0)
  await page.screenshot({path:path.join(run,'empty-files.png')})
  console.log('PASS CT series, physical slices, Mask and candidate switching, origin checks, local labels and unchanged CSV')
}
async function checkLayoutChain(page,ask,send){
  const cases=[['HGG','alpha'],['LGG','beta']]
  for(const [label,id] of cases){
    const dest=path.join(nested,'siteA',label,id)
    fs.mkdirSync(dest,{recursive:true})
    for(const file of ['T2.nii.gz','T2_mask.nii.gz']){
      fs.copyFileSync(path.join(target,'P001',file),path.join(dest,file))
    }
  }
  const original=hashFiles(nested)
  const summary=await ask(turns.indexOf(layout))
  assert.equal(summary.directoryLabels,2)
  const pane=page.locator('.rd-report')
  if(!noPane){
    // The preceding scan also had two rows. Wait for the new IDs, not just the count.
    for(const [label,id] of cases){
      await pane.locator('.rd-case strong').filter({hasText:id}).waitFor()
      await pane.getByRole('button',{name:label+' 1 组',exact:true}).waitFor()
    }
    await pane.getByText('当前 2 / 2 组',{exact:true}).waitFor()
    await pane.getByText(/来自第 2 层目录/).waitFor()
    assert.equal(await pane.locator('.rd-case').count(),2)
    checkLabelColumn(await downloadCsv(page,'nested-layout.csv'),'病例标签（第 2 层目录）',cases)
    await page.screenshot({path:path.join(run,'nested-layout.png')})
    for(const [,id] of cases){
      await pane.locator('.rd-case').filter({hasText:id}).click()
      await pane.locator('.inspector img.overlay').waitFor()
      assert.equal(await pane.locator('.rd-masks button').count(),1)
      await pane.getByText('返回',{exact:true}).click()
    }
  }
  await ask(turns.indexOf(ordinary))
  if(!noPane){
    const requests=serial
    await send('/imaging 结构 "'+nested+'"')
    const back=pane.getByRole('button',{name:'返回上次清单'})
    await back.waitFor()
    await pane.getByText('模型可见的命名模板',{exact:true}).waitFor()
    const template=await pane.innerText()
    assert.match(template,/SITE\/HGG\/CASE\/T2/i)
    assert.match(template,/SITE\/LGG\/CASE\/T2_MASK/i)
    assert.doesNotMatch(template,/alpha|beta|siteA|T2(?:_mask)?\.nii\.gz/i)
    await page.screenshot({path:path.join(run,'layout-preview.png')})
    await back.click()
    await pane.getByText('当前 2 / 2 组',{exact:true}).waitFor()
    for(const [,id] of cases)await pane.locator('.rd-case strong').filter({hasText:id}).waitFor()
    assert.equal(serial,requests,'Layout preview should not request the model')
    console.log('PASS local structure preview and return to prior report')
  }
  assert.deepEqual(hashFiles(nested),original)
  console.log('PASS automatic imaging-curation guidance, empty-path probe and same-turn organization')
}
async function downloadCsv(page,name){
  const output=path.join(run,name)
  const pending=page.waitForEvent('download')
  await page.locator('.rd-report').getByText('导出当前',{exact:true}).click()
  await (await pending).saveAs(output)
  return fs.readFileSync(output,'utf8')
}
function checkLabelColumn(csv,title,cases){
  // The exporter quotes every cell. Check the exact classification column,
  // not the label already present in the relative image paths.
  const [header,...rows]=csv.trim().split(/\r?\n/).map(line=>
    Array.from(line.matchAll(/"((?:[^"]|"")*)"/g),m=>m[1].replaceAll('""','"')))
  const column=header.indexOf(title)
  assert.ok(column>=0,'Missing CSV column '+title)
  assert.equal(rows.length,cases.length)
  for(const [label,id] of cases){
    const row=rows.find(r=>r[0].endsWith(id))
    assert.equal(row?.[column],label,'Unexpected directory label for '+id)
  }
}
async function checkDirectoryLabels(page,send){
  const cases=[['HGG','P001'],['LGG','P002']]
  const folder=path.join(workspace,'目录标签示例')
  for(const [label,id] of cases){
    const dest=path.join(folder,label,id)
    fs.mkdirSync(dest,{recursive:true})
    for(const file of ['T1.nii.gz','T2.nii.gz','T2_mask.nii.gz']){
      fs.copyFileSync(path.join(target,id,file),path.join(dest,file))
    }
    // The synthetic T1 and T2 have identical grids. P002 has two distinct
    // mask files so retaining the previous series' mask is detectable.
    if(id==='P002')fs.copyFileSync(path.join(dest,'T2_mask.nii.gz'),path.join(dest,'T1_mask.nii.gz'))
  }
  const before=hashFiles(folder),requests=serial
  await page.setViewportSize({width:1520,height:1040})
  const pane=page.locator('.rd-report')
  await send('/imaging '+folder)
  await pane.getByText('当前 2 / 2 组',{exact:true}).waitFor()
  await pane.getByText('病例标签',{exact:true}).first().waitFor()
  const group=label=>pane.getByRole('button',{name:label+' 1 组',exact:true})
  for(const [label] of cases)await group(label).waitFor()
  await page.screenshot({path:path.join(run,'directory-labels.png')})

  checkLabelColumn(await downloadCsv(page,'directory-labels.csv'),'病例标签（一级目录）',cases)

  await group('HGG').click()
  await pane.getByText('当前 1 / 2 组',{exact:true}).waitFor()
  assert.equal(await pane.locator('.rd-case').count(),1)
  assert.match(await pane.locator('.rd-case strong').innerText(),/P001$/)
  await pane.locator('.tabs .all').click()
  await pane.getByText('当前 2 / 2 组',{exact:true}).waitFor()
  await pane.locator('.rd-case').filter({hasText:'P002'}).click()
  const masks=pane.locator('.rd-masks button')
  for(const modality of ['T1','T2']){
    await pane.locator('.rd-sequences button').filter({hasText:modality}).click()
    await pane.locator('.rd-current').filter({hasText:modality}).waitFor()
    await pane.locator('.viewer img.overlay').waitFor()
    assert.equal(await masks.count(),1)
    assert.ok((await masks.innerText()).includes(modality+'_mask.nii.gz'))
  }
  await pane.getByText('返回',{exact:true}).click()
  await pane.getByText('当前 2 / 2 组',{exact:true}).waitFor()
  assert.equal(serial,requests,'Local labels should not contact the model')
  assert.deepEqual(hashFiles(folder),before)
  console.log('PASS automatic directory labels, CSV values, HGG filter, reset and per-series masks')
}
async function checkPane(page,i,shown){
  const pane=page.locator('.rd-report')
  await pane.getByText('当前 '+shown+' / 9 组',{exact:true}).waitFor()
  const ids=await pane.locator('.rd-case strong').allTextContents()
  assert.equal(ids.length,shown)
  if(i===1)assert.deepEqual(ids,['P003','P007','P009'])
  if(i===2){
    assert.deepEqual(ids,['P007'])
    const csv=await downloadCsv(page,'subset.csv')
    assert.ok(csv.includes('P007')&&!csv.includes('P001')&&!csv.includes('P003'))
    assert.ok(csv.includes('T2 配对候选')&&csv.includes('T1 标注非零体素数')&&csv.includes('人工复核意见'))
  }
  console.log('Pane',i+1,ids.join(','))
}
go()
