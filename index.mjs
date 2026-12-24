import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {lstat,realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {createCatalog,preparePreviews,previewRequest} from './catalog.mjs'
import {registerTools,toolInject} from './host-tools.mjs'
import {LayoutError} from './layout-plan.mjs'
import {registerCommands} from './commands.mjs'
import {registerImagingSkill} from './imaging-skill.mjs'
import {registerImagingTurns} from './imaging-turns.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const channel = '/research-data'
const DEMO = path.join(here,'demo-data')
export const name = 'research-data'
export const inject = ['connection','webServer','commands','skills',...toolInject]
const needPython = '影像引擎未启动。请按 README 配置 Python 及 requirements.txt 并重启 DSH。'
const check = (ok,msg) => { if (!ok) throw new Error(msg) }
const python = () => {
  const win = process.platform === 'win32'
  const candidates = [process.env.DSH_RESEARCH_PYTHON,
    path.join(here,'.venv',win?'Scripts/python.exe':'bin/python'),
    ...['miniforge3','miniconda3','anaconda3'].map(d=>path.join(homedir(),d,win?'python.exe':'bin/python'))]
  return candidates.find(p=>p && path.isAbsolute(p) && existsSync(p)) || (win?'python.exe':'python3')
}

// Keep one interpreter warm for interactive slices. Do not pass DSH account secrets to it.
export function worker() {
  let child, pending, idle, queue = Promise.resolve(), disposed=false, count=0
  function stop(reason) {
    clearTimeout(idle)
    const c=child
    child=null
    if (c) c.kill()
    if (pending) pending(reason instanceof LayoutError ? reason : new Error('读取已终止，请缩小数据范围后重试。'))
  }
  function start() {
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
      /^(PATH|PATHEXT|WINDIR|SYSTEMROOT|TEMP|TMP|USERPROFILE|HOME|LANG|LOCALAPPDATA|APPDATA|SYSTEMDRIVE)$/i.test(k)))
    const c=spawn(python(),['-I','-B','-u','-X','utf8',path.join(here,'engine','cli.py')],
      {cwd:here,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']})
    child=c
    let err=''
    c.stderr.on('data',b=>{err=(err+b.toString()).slice(-1500)})
    const fail=()=>{
      if(child!==c)return
      child=null
      const dep=err.match(/No module named ['"]([\w.]+)['"]/)
      pending?.(new Error(dep?'缺少 Python 依赖 '+dep[1]+'。'+needPython:needPython))
    }
    c.on('error',fail);c.on('exit',fail);c.stdin.on('error',fail)
    createInterface({input:c.stdout}).on('line',line=>{
      if(child!==c || !pending)return
      try{
        const answer=JSON.parse(line)
        if (answer.progress) {
          pending.progress?.(answer.progress)
          return
        }
        pending(answer.error?new Error(answer.error):null,answer.value)
      }catch{pending(new Error('无法解析影像引擎的响应。'))}
    })
  }
  function run(payload,signal,progress) {
    check(count<12,'请求过多，请稍后再试。')
    count++
    const task=queue.then(()=>new Promise((resolve,reject)=>{
      if (disposed || signal?.aborted) return reject(new Error('请求已取消。'))
      clearTimeout(idle)
      if(!child)start()
      // Large DICOM studies may take many minutes. A case completing renews
      // the idle timeout, while cancellation still terminates the worker.
      const interrupted=payload.op==='layout'?new LayoutError('读取目录结构连续 3 分钟没有进展，已停止。请检查磁盘连接和读取状态，或先选一个子目录。'):
        payload.op==='scan'?new LayoutError('检查影像连续 12 分钟没有进展，已停止。请核对磁盘连接或先检查较小范围。'):undefined
      const timeout=setTimeout(stop,payload.op==='preview'?30000:payload.op==='scan'?720000:180000,interrupted)
      pending=(e,v)=>{
        signal?.removeEventListener('abort',stop)
        pending=null;clearTimeout(timeout)
        if(!disposed && child)idle=setTimeout(stop,180000).unref()
        if(e)reject(e);else resolve(v)
      }
      if(progress)pending.progress=value=>{timeout.refresh();progress(value)}
      signal?.addEventListener('abort',stop,{once:true})
      child.stdin.write(JSON.stringify(progress?{...payload,progress:true}:payload)+'\n')
    })).finally(()=>{count--})
    queue=task.catch(()=>{})
    return task
  }
  return {run,close(){disposed=true;stop()}}
}

export async function safeRoot(root,sub=''){
  check(typeof root==='string'&&path.isAbsolute(root),'工作区不存在，请重新选择。')
  check(typeof sub==='string' && sub.length<512 && !/[:\0]/.test(sub)
    && !/^[\\/]/.test(sub) && !sub.split(/[\\/]/).includes('..'),'只允许工作区内的相对子目录。')
  const base=await realpath(root)
  let dir=base
  for(const part of sub.split(/[\\/]/).filter(x=>x&&x!=='.')){
    dir=path.join(dir,part)
    const stat=await lstat(dir)
    check(stat.isDirectory()&&!stat.isSymbolicLink(),'不支持链接目录。')
  }
  const target=await realpath(dir)
  const rel=path.relative(base,target)
  check(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&target!==path.parse(target).root,
    '请选择工作区下的具体数据目录。')
  return target
}

export function createService(ctx,engine=worker(),options={}){
  const picked=new Map(), scans=new Map()
  const catalog=createCatalog(engine,safeRoot,DEMO,{...options,python:python(),
    adapter:options.adapter??process.env.DSH_RESEARCH_SEGMENTER})
  const reg=()=>ctx.get('workspaceRegistry')
  const picker=()=>ctx.get('directoryPicker')?.capability()
  const remember=(m,v)=>{if(m.size>=12)m.delete(m.keys().next().value);const key=randomUUID();m.set(key,v);return key}
  async function rootFor(src,sub) {
    if(src==='demo') return safeRoot(DEMO)
    if(picked.has(src)) return safeRoot(picked.get(src),sub)
    const workspace=reg()?.get(src)
    check(workspace,'请先选择一个 DSH 工作区或使用内置示例。')
    return safeRoot(workspace.path,sub)
  }
  async function call(method,p={},signal) {
    if(method==='sessionDataset') {
      check(!Object.hasOwn(p,'root')&&!Object.hasOwn(p,'permission'),'请从本机选择来源。')
      if(p.action==='stage' && p.source)p={...p,root:await rootFor(p.source,p.sub??'')}
    }
    if (method.startsWith('session')) return catalog.rpc(method,p,signal)
    if(method==='sources'){
      return {native:picker()?.kind==='native',items:(reg()?.list()??[]).map(w=>({id:w.id,title:w.title||path.basename(w.path),path:w.path}))}
    }
    if(method==='pick'){
      const cap=picker()
      check(cap?.kind==='native','请在 DSH 中添加工作区后，从列表选择。')
      const d=await cap.pick(signal)
      if(!d)return null
      const dir=await safeRoot(d)
      return {id:remember(picked,dir),title:path.basename(dir),path:dir}
    }
    if(method==='scan'){
      const {source,sub='',required=[],maskFor='',choices={},manifest=''}=p
      check(Array.isArray(required)&&required.length<=12 && [...required,maskFor].every(x=>typeof x==='string'&&/^[a-z0-9_+-]{0,24}$/i.test(x)),'模态要求格式不正确。')
      check(typeof manifest==='string' && manifest.length<170 && !/[\\/:]/.test(manifest),'只支持数据目录下的名单文件。')
      check(choices&&typeof choices==='object'&&!Array.isArray(choices)&&Object.entries(choices).every(([k,v])=>
          typeof v==='string' && [k,v].every(a=>a.length<1024&&!/[:\0]/.test(a)&&!path.isAbsolute(a)&&!a.split(/[\\/]/).includes('..'))),'配对选择无效。')
      const root=await rootFor(source,sub)
      const {data,previews}=preparePreviews(await engine.run({op:'scan',root,required,maskFor,manifest,choices,localIdentity:true,
        discover:source!=='demo' && !Object.hasOwn(p,'manifest')},signal))
      const token=remember(scans,{root,source,sub,previews})
      return {...data,token}
    }
    if(method==='preview'){
      const batch=scans.get(p.token)
      const request=previewRequest(batch,p)
      const root=await rootFor(batch.source,batch.sub)
      check(root===batch.root && scans.get(p.token)===batch,'目录已改变，请重新扫描。')
      return engine.run(request,signal)
    }
    throw new Error('请求不受支持。')
  }
  return {call,catalog,close:()=>{engine.close();picked.clear();scans.clear();catalog.close()}}
}

export function apply(ctx){
  const service=createService(ctx)
  ctx.effect(()=>()=>service.close())
  registerImagingSkill(ctx)
  const turns=registerImagingTurns(ctx,service.catalog)
  registerTools(ctx,service.catalog,turns)
  registerCommands(ctx,service.catalog)
  const dispatch=async(method,payload,signal,peer)=>{
    try {
      check(peer?.principal?.kind==='owner','仅限本机 DSH 所有者使用。')
      return {ok:true,value:await service.call(method,payload,signal)}
    } catch(e) {
      const message=e.code?'无法访问目录，请检查文件夹及读取权限。':e.message
      return {ok:false,error:{code:'research-data',message,details:{}}}
    }
  }
  // Since 0.3 the WebServer authenticates before dispatch. The older
  // WebServer relied on the plugin to request admission explicitly.
  const route={kind:'prefix',path:channel,auth:'required',async handler(req,res,peer){
    const auth=peer?.principal ? {peer} : ctx.connection.admit(req)
    function end(code,body=''){
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
      res.end(body)
    }
    if ('rejection' in auth)return end(auth.rejection)
    if(req.method!=='POST')return end(405)
    if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')return end(415)
    const controller=new AbortController()
    res.once('close',()=>controller.abort())
    let request
    try{
      let size=0
      const buffers=[]
      for await(const b of req){
        size+=b.length
        if(size>1024*1024)return end(413)
        buffers.push(b)
      }
      request=JSON.parse(Buffer.concat(buffers).toString('utf8'))
    }catch{return end(400)}
    const method=new URL(req.url,'http://localhost').pathname.slice(channel.length+1)
    if(request?.type!=='client-request'||typeof request.rpcId!=='string'||request.method!==method)return end(400)
    const result=await dispatch(method,request.payload,controller.signal,auth.peer)
    if(!res.destroyed)end(200,JSON.stringify({type:'server-response',rpcId:request.rpcId,result}))
  }}
  ctx.effect(()=>ctx.webServer.register(route))
}
