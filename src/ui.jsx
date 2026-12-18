window.__ModuleLoader__.load({
  id: 'dsh-research-data',
  factory(require) {
    const React = require('react')
    const {useState: state, useEffect: effect, useRef: ref} = React
    const css = CSS_PLACEHOLDER
    const demo = {source:'demo',title:'内置合成示例',required:['T1','T2'],maskFor:'T2',manifest:'expected.csv',sub:''}
    const known = ['T1','T1C','T2','T2F','T1CE','FLAIR','DWI','ADC','CT','PET']
    const paths = {
      stack:'M3 7l9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4',
      folder:'M3 18V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0-8h18',
      upload:'M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3M12 4v11m-4-4 4 4 4-4',
      reload:'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
      check:'m5 12 4 4L19 6', warn:'M12 8v5m0 3v.3M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18',
      cross:'m6 6 12 12M6 18 18 6', search:'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13m5 11.5L21 21',
      back:'m15 6-6 6 6 6', next:'m9 6 6 6-6 6', copy:'M9 9h11v12H9zM15 6V3H4v12h2',
      settings:'M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zM13 15h4v4h-4z',
      list:'M5 5h14v15H5zm4 5h6m-6 5h6', down:'m6 9 6 6 6-6'
    }
    function Icon({n='stack',size=16}){return <svg aria-hidden="true" width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[n]}/></svg>}
    const caption={ok:'可叠加',empty:'空标注',invalid:'读取异常',grid:'网格不符',ambiguous:'多候选',unmatched:'未配对'}
    const title={missing_modality:'缺模态',missing_mask:'缺标注',grid_mismatch:'网格不符',empty_mask:'空标注',ambiguous_mask:'配对待定',absent_case:'整例未收',unmatched_mask:'未配对',multiple_images:'多套影像',multiple_masks:'多份标注',extra_case:'名单之外',unknown_modality:'模态待定',dicom_inventory:'仅清点'}
    Object.assign(title,{missing_label:'缺病例标签',has_label:'病例标签已填',has_mask:'有标注',no_mask:'无标注',invalid_mask:'标注异常',invalid_image:'影像异常',invalid_dicom:'序列头异常',zero_byte:'零字节文件',unclassified:'未分组'})
    const fmt = e=>e?.message||'操作失败，请重试。'
    const short = s=>s.split('/').pop()
    const isDicom = i=>i?.format==='DICOM'
    Object.assign(title,{zero_only:'仅零字节',volume_limit:'超限未检查'})
    caption.limit='超限未检查'
    const zeroFiles = p=>(p?.emptyDicom||0)+(p?.emptyNifti||0)
    function fileProblemText(p){
      return [zeroFiles(p)&&'零字节 '+zeroFiles(p)+' 个',p?.invalidDicom&&'DICOM 头异常 '+p.invalidDicom+' 个'].filter(Boolean).join(' · ')
    }
    function dicomName(s,index){
      return (s.modality||'DICOM')+' · '+(s.seriesNumber?'序列 '+s.seriesNumber:'第 '+(index+1)+' 套')
    }
    function group(r){
      if(!r.issues.length) return 'pass'
      return r.issues.some(x=>['missing_modality','missing_mask','absent_case','missing_label'].includes(x.code))?'miss':'review'
    }
    const label = r=>(title[r.issues[0]?.code] || (r.issues.length?'需复核':'未见异常'))+(r.issues.length>1?' +'+(r.issues.length-1):'')
    function summaries(d){return {all:d.cases.length,pass:d.cases.filter(c=>group(c)==='pass').length,miss:d.cases.filter(c=>group(c)==='miss').length,review:d.cases.filter(c=>group(c)==='review').length}}
    function csvCell(v){
      let s=String(v??'')
      if (/^[\s\x00-\x1f]*[=+@\-＝＋＠－]/.test(s))s="'"+s
      return '"'+s.replaceAll('"','""')+'"'
    }
    const directoryTitle=level=>level>1?'第 '+level+' 层目录':'一级目录'
    function exportList(d,cfg,choices){
      const sequences=Object.keys(d.totals?.modalityCounts||{}).sort()
      const dicom=d.cases.some(c=>c.images.some(isDicom)||c.fileProblems?.emptyDicom||c.fileProblems?.invalidDicom)
      const problems=d.cases.some(c=>zeroFiles(c.fileProblems)||c.fileProblems?.invalidDicom)
      const lines=[['研究编号','清点结果','待办详情','应收模态','标注目标',dicom?'NIfTI 影像（相对路径）':'实收影像（相对路径）','标注 → 影像','标注检查','人工指定对应','批次提示','Mask 非零标签值',...(d.labelFields||[]).map(f=>f+' 填写情况')]]
      if(d.totals)lines[0].push(cfg.useDirectoryLabels?'病例标签（'+directoryTitle(cfg.layout?.labelLevel)+'）':'目录分组（未核实）','当前条件',...sequences.flatMap(m=>[m+' 影像数',m+' 标注数',m+' 唯一影像可读',m+' 标注非零体素数',m+' 配对候选']),'人工复核意见')
      for(const row of d.cases)lines.push([row.id,label(row),row.issues.map(x=>x.message).join(' | '),cfg.required.join('、'),cfg.maskFor,
        row.images.filter(m=>!isDicom(m)).map(m=>m.path).join(' | '),row.masks.map(m=>m.path+' → '+(m.image||'未指定')).join(' | '),
          row.masks.map(m=>m.cropOffset?'疑似裁剪，待核偏移 '+m.cropOffset.join(','):caption[m.state]).join(' | '),row.masks.filter(m=>choices[m.path]).map(m=>m.path+' → '+choices[m.path]).join(' | '),d.warnings.join(' | '),
        row.masks.map(m=>(m.labels||[]).join('、')||'—').join(' | '),...(d.labelFields||[]).map((_,j)=>!row.tableLabels?'不在名单':row.tableLabels[j]?'已填':'缺失')])
      if(d.totals)d.cases.forEach((row,i)=>lines[i+1].push(cfg.useDirectoryLabels?row.directoryLabel||'':row.folderGroup||'',d.filters.map(filterLabel).join(' + ')||'全部',...sequences.flatMap(m=>{
        const a=row.sequences[m]
        return [a?.images||0,a?.masks||0,Number(!!a?.readable),a?.nonzero??'',Number(!!a?.paired)]
      }),''))
      if(dicom){
        // Free-text SeriesDescription can contain identifying information. Keep it in the local detail view only.
        lines[0].push('DICOM 序列数','DICOM 文件数（读头成功）','DICOM 模态','DICOM 序列号','DICOM 各序列文件数','DICOM 代表文件（相对路径）')
        d.cases.forEach((row,i)=>{
          const series=row.images.filter(isDicom)
          const column=key=>series.map(s=>s[key]||'—').join(' | ')
          lines[i+1].push(series.length,series.reduce((n,s)=>n+s.fileCount,0),
            ...['modality','seriesNumber','fileCount','path'].map(column))
        })
      }
      if(problems){
        lines[0].push('零字节 DICOM 文件数','零字节 NIfTI 文件数','非空 DICOM 读头失败数')
        d.cases.forEach(({fileProblems:p},i)=>lines[i+1].push(p?.emptyDicom||0,p?.emptyNifti||0,p?.invalidDicom||0))
      }
      if(cfg.layout)lines.forEach((row,i)=>row.push(i?layoutText(cfg.layout):'整理规则'))
      const blob=new Blob(['\uFEFF'+lines.map(l=>l.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'})
      const el=document.createElement('a')
      el.href=URL.createObjectURL(blob)
      el.download='影像检查_'+(cfg.source==='demo'?'合成示例_':'')+new Date().toISOString().slice(0,10)+'.csv'
      document.body.append(el);el.click();el.remove();setTimeout(()=>URL.revokeObjectURL(el.href),30000)
    }
    function Options({call,config,close,submit,busy,err}){
      const [c,set]=state(config), [sources,update]=state({items:[]}), [error,fail]=state('')
      const change=x=>set(v=>({...v,...x}))
      effect(()=>{call('sources').then(update).catch(e=>fail(fmt(e)))},[])
      async function browse(){
        try{
          fail('')
          const dir=await call('pick')
          if(!dir)return
          update(s=>({...s,items:[...s.items,dir]}))
          set({source:dir.id,title:dir.title,sub:'',required:[],maskFor:'',manifest:''})
        }catch(e){fail(fmt(e))}
      }
      function choose(e){
        const id=e.target.value
        if(id==='demo')return set(demo)
        set({source:id,title:sources.items.find(x=>x.id===id)?.title,sub:'',required:[],maskFor:'',manifest:''})
      }
      const isDemo=c.source==='demo'
      const mods=[...new Set([...known,...c.required])]
      return <div className="veil" onKeyDown={e=>e.key==='Escape'&&!busy&&close()}>
        <section role="dialog" aria-modal="true" aria-label="设置检查" className="dialog">
          <div className="between"><h2>选择数据与检查要求</h2><button disabled={busy} onClick={close} aria-label="关闭设置"><Icon n="cross"/></button></div>
          <div className="note">在本机读取文件，不移动、重命名或修改原件。</div>
          <label htmlFor="rd-src">数据来源</label>
          <div className="row">
            <select id="rd-src" value={c.source} onChange={choose}>
              <option value="demo">内置合成示例</option>
              {sources.items.map(w=><option key={w.id} value={w.id}>{w.title} · {w.path}</option>)}
              {!isDemo&&!sources.items.some(w=>w.id===c.source)&&<option value={c.source}>{c.title}</option>}
            </select>
            {sources.native&&<button onClick={browse}><Icon n="folder"/>选文件夹</button>}
          </div>
          {!isDemo?<><label htmlFor="rd-sub">工作区内的子目录（可选）</label>
            <input id="rd-sub" placeholder="例如 影像/第一批，留空扫描所选目录" value={c.sub} onChange={e=>change({sub:e.target.value})}/></>
            :<p className="note">示例含 8 组模拟 MR 和 9 个应收编号。要检查自己的资料，请选数据工作区或先在 DSH 添加工作区。</p>}
          <label>必需的 NIfTI 序列</label>
          <div className="chips">{mods.map(m=><button key={m} aria-pressed={c.required.includes(m)} onClick={()=>change({required:c.required.includes(m)?c.required.filter(x=>x!==m):[...c.required,m],maskFor:m===c.maskFor?'':c.maskFor})}>{c.required.includes(m)&&<Icon n="check" size={13}/>}{m}</button>)}</div>
          <div className="note">可多选，留空只盘点。DICOM 仅清点序列头，不计入这些要求。</div>
          <div className="cols"><div><label htmlFor="rd-mask">需要标注的序列</label><select id="rd-mask" value={c.maskFor} onChange={e=>change({maskFor:e.target.value})}>
            <option value="">不强制要求</option>{c.required.map(m=><option value={m} key={m}>{m} · Mask</option>)}</select></div>
            <div><label htmlFor="rd-name">应收名单文件名（可选）</label><input id="rd-name" value={c.manifest} onChange={e=>change({manifest:e.target.value})} placeholder="例如 expected.csv"/></div></div>
          <p className="note">名单放在数据目录第一层。支持 CSV / XLSX 首表，编号列名为 case_id 或研究编号。没有名单时无法发现整例缺失。</p>
          {(error||err)&&<p className="error" role="alert">{error||err}</p>}
          <div className="row foot"><button onClick={close} disabled={busy}>取消</button><button className="accent" onClick={()=>submit({...c,sub:c.sub.trim(),manifest:c.manifest.trim()})} disabled={busy}>{busy?'正在检查…':'开始检查'}</button></div>
        </section>
      </div>
    }
    function Detail({r,token,call,manual,assign,busy,move,total,at,focusTable,labelFields=[],seriesMode=false,labelLevel,dicomIndex}) {
      const images=r.images.filter(m=>m.format==='NIfTI')
      const dicom=r.images.filter(isDicom)
      const [mi,setMi]=state(0),m=r.masks[mi]
      const [which,pick]=state(m?.image||images.find(i=>i.modality==='T2')?.path||images[0]?.path)
      const [visible,show]=state(true)
      const [frame,draw]=state(null),[ix,seek]=state(null),[err,fail]=state(''),[waiting,wait]=state(false)
      const base=images.find(a=>a.path===which)
        const [reviewCrop,locate]=state(false)
        const canLocate=seriesMode&&m?.cropOffset&&m.image===which
        const locating=!!canLocate&&reviewCrop
        const mask=(m?.state==='ok'||locating)&&m.image===which?m.path:''
      const key=which+'|'+mask
      effect(()=>{
        if(!base)return
        if(base.overLimit){fail('超过单体积读取上限，未读取像素或验证配对。');return}
        let active=true
        fail('');wait(true)
          const timeout=setTimeout(()=>call('preview',{token,image:which,mask,index:ix,reviewCrop:locating})
          .then(p=>{if(active)draw({...p,key})}).catch(e=>{if(active)fail(fmt(e))}).finally(()=>{if(active)wait(false)}),ix===null?0:85)
        return ()=>{active=false;clearTimeout(timeout)}
      },[key,ix,token])
      const actual=frame?.key===key?frame:null
      const sel=ix??actual?.index??0
      const eligible=images.filter(i=>m?.eligible?.includes(i.path))
      const canAssign=assign&&m&&['unmatched','ambiguous'].includes(m.state)&&eligible.length>0&&r.id!=='未分组'
      const [choice,choose]=state('')
      return <section className="box inspector">
        <div className="between"><div className="row"><button className="mobile" onClick={focusTable}><Icon n="back"/>返回</button><h2 title={r.id}>{r.id}</h2><span className={'tag '+group(r)}>{label(r)}</span></div>
          <div className="row"><button aria-label="上一例" disabled={at<1} onClick={()=>move(-1)}><Icon n="back"/></button><button aria-label="下一例" disabled={at+1>=total} onClick={()=>move(1)}><Icon n="next"/></button></div></div>
        <div className="detailBody">
        {r.directoryLabel!==undefined?<div className="note">病例标签　<strong className="rd-class">{r.directoryLabel||'未识别'}</strong> · 来自{directoryTitle(labelLevel)}</div>:
          r.folderGroup&&<div className="note">目录分组　{r.folderGroup}</div>}
        {!!labelFields.length&&<div className="note">病例表　{r.tableLabels?labelFields.map((f,j)=>f+' '+(r.tableLabels[j]?'已填':'缺失')).join('　'):'编号不在名单中'}</div>}
        {r.issues.length>0&&<div className={'alerts '+group(r)}>{r.issues.map((item,k)=><div key={k}>{item.message}</div>)}</div>}
        {!seriesMode&&r.masks.length>1&&<select aria-label="选择标注" value={mi} onChange={e=>{setMi(+e.target.value);pick(r.masks[+e.target.value].image||images[0]?.path);seek(null);choose('')}}>{r.masks.map((a,i)=><option key={i} value={i}>{a.path}</option>)}</select>}
        {canAssign&&<div className="assign"><label htmlFor="rd-choose">指定标注对应的影像</label>
          <div className="row"><select id="rd-choose" value={choice} onChange={e=>{choose(e.target.value);if(e.target.value){pick(e.target.value);seek(null)}}}><option value="">请核对来源后选择</option>
          {eligible.map(i=><option key={i.path} value={i.path}>{i.path}</option>)}</select>
          <button disabled={!choice||busy} className="accent" onClick={()=>assign(m.path,choice)}>确认并复查</button></div></div>}
          {canLocate&&<div className="rd-crop">
            <strong>疑似裁剪 · 待人工复核</strong>
            <p>按文件头定位，体素偏移 ({m.cropOffset.join(', ')})。橙色仅示意标注位置，不会改写文件或计入已配对。</p>
            <button aria-pressed={locating} onClick={()=>{seek(null);show(true);locate(!locating)}}>{locating?'关闭定位预览':'预览裁剪位置'}</button>
          </div>}
          {base?<><div className="between subhead">
          {seriesMode?<strong className="rd-current" title={which}>{base.modality||'未知'} · {short(which)}</strong>:<select aria-label="预览影像" value={which} onChange={e=>{pick(e.target.value);seek(null)}}>{images.map(a=><option key={a.path} value={a.path}>{short(a.path)} · {a.modality||'未知'}</option>)}</select>}
          <button className="switch" disabled={!mask} role="switch" aria-checked={!!mask&&visible} onClick={()=>show(!visible)}><i/>标注叠加</button></div>
          <div className="viewer">
            {err?<div role="alert">{err}</div>:actual?<><div className="slice" style={{'--ratio':(base.shape[0]*base.spacing[0])/(base.shape[1]*base.spacing[1])}}>
            <img alt={r.id+' 切片'} src={'data:image/png;base64,'+actual.png}/>
            {actual.overlay&&visible&&<img alt="标注叠加层" className="overlay" src={'data:image/png;base64,'+actual.overlay}/>}</div>
            <span className="v1">{base.modality||'NIfTI'} · Z {actual.index+1}</span>
              <span className="v2">{mask&&visible?(locating?'● 裁剪位置待核':'● Mask'):''}</span></>:<span>正在读取切片…</span>}
            {waiting&&actual&&<span className="v3">读取中</span>}
          </div>
          <div className="row slider"><span>切片</span><input aria-label="切片" type="range" disabled={!actual||!!err} min="1" max={actual?.depth??1} value={sel+1} onChange={e=>seek(+e.target.value-1)}/><span>{actual?(sel+1)+' / '+actual.depth:'—'}</span></div>
          <div className="meta"><div>影像</div><b>{which}</b><div>体素矩阵</div><b>{base.shape.join(' × ')||'读取失败'}</b>
            <div>间距</div><b>{base.spacing.length?base.spacing.map(n=>Number(n.toFixed(3))).join(' × ')+' '+(base.unit==='unknown'?'单位未注明':base.unit):'—'}</b>
            <div>标注</div><b>{m?.path||(seriesMode?'当前序列无已配对标注':'未检测到')}</b>
            {m&&<><div>对应关系</div><b>{m.image||'待确认'} {manual[m.path]?'（人工指定）':m.image?'（候选）':''}</b>
              <div>标注检查</div><b>{caption[m.state]}{m.labels?.length?' · 标签 '+m.labels.slice(0,8).join('、'):''}{m.nonzero!=null?' · '+m.nonzero+' 个非零体素':''}</b></>}
          </div>
          {m&&manual[m.path]&&<button className="undo" onClick={()=>assign(m.path,'')} disabled={busy}>撤销人工指定</button>}
          <p className="note">按文件原始体素轴预览。可叠加只表示网格相容，仍需核对部位、时间点和标注含义。</p>
        </>:!dicom.length&&<p className="empty">{r.absent?'名单内尚未收到对应资料':fileProblemText(r.fileProblems)?'无可读影像 · '+fileProblemText(r.fileProblems):'此组没有可预览的 NIfTI 影像'}</p>}
        {dicom.map((i,k)=><div key={i.path} className="meta rd-dicom">
          <div>DICOM</div><b>{dicomName(i,dicomIndex??k)}</b>
          <div>序列描述</div><b>{i.seriesDescription||'未提供'}</b>
          <div>文件数</div><b>{i.fileCount} 个读头成功</b>
          <div>代表文件</div><b>{i.path}</b>
        </div>)}
        {!!dicom.length&&<p className="note">DICOM 仅核对序列头，未读取像素或核验 Mask 配对。序列描述仅在本机显示，不随 CSV 导出。</p>}
        {!base&&r.masks.map(m=><p key={m.path} className="note">{m.path} · {caption[m.state]}</p>)}
        </div>
      </section>
    }

    function Page({call}){
      const [cfg,setConfig]=state(demo),[data,save]=state(null),[manual,record]=state({})
      const [busy,spin]=state(false),[error,fail]=state(''),[dialog,open]=state(false),[notice,notify]=state('')
      const [filter,filterBy]=state('all'),[query,search]=state(''),[selected,focus]=state(''),[onRight,go]=state(false)
      const last=ref(0),life=ref(null)
      const toast=msg=>{notify(msg);clearTimeout(life.current);life.current=setTimeout(()=>notify(''),3500)}
      async function run(config,choices={},keep=false){
        const n=++last.current
        spin(true);fail('')
        try{
          const d=await call('scan',{...config,choices})
          if(n!==last.current)return
          save(d);setConfig(config);record(choices);open(false);filterBy('all');search('')
          if(!keep){focus(d.cases[0]?.id||'');go(false)}
          else toast('已重新检查，结果仅在本次页面保留')
        }catch(e){if(n===last.current)fail(fmt(e))}
        finally{if(n===last.current)spin(false)}
      }
      effect(()=>{run(demo);return()=>{last.current++;clearTimeout(life.current)}},[])
      const assign=(mask,image)=>{
        const next={...manual};if(image)next[mask]=image;else delete next[mask]
        run(cfg,next,true)
      }
      const select=k=>{focus(k);go(true)}
      const counts=data?summaries(data):{}
      const rows=(data?.cases||[]).filter(r=>(filter==='all'||group(r)===filter)&&r.id.toLowerCase().includes(query.trim().toLowerCase()))
      const at=Math.max(0,rows.findIndex(r=>r.id===selected))
      const current=rows[at]
      const pickFilter=k=>{filterBy(k);focus('');go(false)}
      async function copy(){
        const info=(cfg.source==='demo'?'合成示例 · ':'')+'共 '+counts.all+' 组，未见异常 '+counts.pass+'，缺项 '+counts.miss+'，待复核 '+counts.review+'。'
        const issues=data.cases.filter(c=>c.issues.length).map(c=>c.id+'　'+c.issues.map(x=>x.message).join(' '))
        try{await navigator.clipboard.writeText([info,...issues,...data.warnings].join('\n'));toast('问题清单已复制，分享前请核对编号与路径。')}
        catch{toast('无法使用剪贴板，请导出 CSV 查看。')}
      }
      const hdr=['all','pass','miss','review']
      const text=['全部','未见异常','有缺项','待复核']
      return <div className="rd-root">
        <style>{css}</style>
        <div className={'rd-frame '+(onRight?'right':'')}>
          <header><div className="row brand"><span className="logo"><Icon size={23}/></span><div><h1>影像数据检查</h1><div className="strap">RESEARCH AGENT　/　DATA</div></div></div>
            <div className="row buttons">
             <button onClick={()=>{fail('');open(true)}} disabled={busy}><Icon n="folder"/>选择数据</button>
             <button className="accent" onClick={()=>exportList(data,cfg,manual)} disabled={busy||!data?.cases.length}><Icon n="upload"/>导出清单</button>
            </div>
          </header>
          <div className="source between">
            <div className="row small"><span className="sourceLabel">{cfg.source==='demo'?'合成示例':'本地只读'}</span>
            {cfg.source!=='demo'&&<strong title={cfg.title}>{cfg.title}{cfg.sub?'/'+cfg.sub:''}</strong>}
            <span>{data?.fileCount??'—'} 个文件</span><i/>
            <span>{data?.expectedCount!=null?'应收 '+data.expectedCount+' 例':'无应收名单'}</span><i/>
            <span>{cfg.required.join(' + ')||'只读盘点'}{cfg.maskFor?' · '+cfg.maskFor+' 标注':''}</span></div>
            <div className="row"><button title="重新扫描当前目录，保留本页人工选择" disabled={busy} onClick={()=>run(cfg,manual,true)} aria-label="重新扫描"><Icon n="reload"/></button>
            <button disabled={busy} onClick={()=>{fail('');open(true)}}><Icon n="settings"/>检查要求</button></div>
          </div>
          {error&&!dialog&&<div role="alert" className="error">{error}</div>}
          {data?.warnings?.length>0&&<div className="hint">{data.warnings.join(' ')}</div>}
          {data&&<main>
            <section className="box roster">
              <div className="between"><h2>病例清单</h2><button disabled={!data.cases.length} onClick={copy} title="复制全部问题，含编号及相对路径"><Icon n="copy" size={14}/>复制问题</button></div>
              <div className="tools">
                <div className="tabs">{hdr.map((k,i)=><button key={k} className={k} aria-pressed={filter===k} onClick={()=>pickFilter(k)}>{text[i]} <b>{counts[k]}</b></button>)}</div>
                <div className="q"><Icon n="search"/><input placeholder="查编号" type="search" value={query} onChange={e=>{search(e.target.value);focus('');go(false)}}/></div>
              </div>
              <div className="scroller">
                <table><thead><tr><th>研究编号</th>{cfg.required.length?cfg.required.map(m=><th key={m}>{m}</th>):<th>影像</th>}<th>Mask</th><th>检查结果</th><th/></tr></thead>
                <tbody>{rows.map(r=><tr key={r.id} tabIndex={0} aria-selected={r===current} onClick={()=>select(r.id)} onKeyDown={e=>{if(e.key==='Enter')select(r.id)}}>
                  <td title={r.id}>{r.id}</td>
                  {cfg.required.length?cfg.required.map(m=>{
                    const imgs=r.images.filter(i=>i.format==='NIfTI'&&i.modality===m)
                    return <td key={m} title={imgs.map(i=>i.path).join(' , ')||'未检出'}>{!imgs.length?<span className="dash">—</span>:imgs.some(i=>!i.shape.length)?<span className="multi"><Icon n="warn"/></span>:imgs.length>1?<span className="multi">{imgs.length} 套</span>:<Icon n="check"/>}</td>
                  }):<td>{r.images.length}</td>}
                  <td>{!r.masks.length?<span className="dash">—</span>:r.masks.some(m=>m.state!=='ok')?<span className="multi"><Icon n="warn"/></span>:<Icon n="check"/>}</td>
                  <td><span className={'tag '+group(r)}>{label(r)}</span></td><td><Icon n="next" size={13}/></td>
                </tr>)}</tbody></table>
                {!rows.length&&<p className="empty">没有符合条件的记录</p>}
              </div>
              <footer>显示 {rows.length} / {data.cases.length} 组　·　按目录与文件名推断，需人工核对</footer>
            </section>
            {current?<Detail key={data.token+current.id} r={current} labelFields={data.labelFields} token={data.token} call={call} manual={manual} busy={busy} assign={assign} move={step=>select(rows[at+step].id)} at={at} total={rows.length} focusTable={()=>go(false)}/>:<div className="box empty">选择病例查看原图与标注</div>}
          </main>}
          {busy&&!dialog&&<div className="toast" role="status">正在整理并核对文件…</div>}
          {notice&&!busy&&<div className="toast" role="status">{notice}</div>}
          {dialog&&<Options config={cfg} busy={busy} err={error} call={call} close={()=>{open(false);fail('')}} submit={c=>run(c)}/>}
        </div>
      </div>
    }
    // SESSION_COMPONENTS
    return {
      inject:['slots','connection','sidebarRightTabs','sidebarRight'],
      apply(ctx){
        const call=async(method,payload={})=>{
          const res=await ctx.connection.rpc.call('/research-data',method,payload)
          if(!res?.ok)throw new Error(res?.error?.message||'无法连接影像检查服务')
          return res.value
        }
        const id='research-data'
        registerSession(ctx,call,Report)
        ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:id},()=> <Page call={call}/>))
        ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id,order:28,label:()=>'影像数据检查'},()=> <Icon size={18}/>))
      }
    }
  }
})
