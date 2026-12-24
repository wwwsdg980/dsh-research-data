    const buckets={all:'全部',pass:'未见异常',miss:'有缺项',review:'待复核'}
    Object.assign(title,{complete_modalities:'必需序列均有',mask_foreground:'Mask 有前景',usable_mask:'有可叠加标注',dicom_overlay:'DICOM 可叠加 Mask',dicom_candidate:'DICOM 可试叠加',dicom_review:'标注试叠加',dicom_date_conflict:'检查日期冲突',dicom_preview:'DICOM 可阅片',
      duplicate_source_id:'编号重复',missing_observed:'缺常见序列',crop_candidate:'疑似裁剪',
      has_directory_label:'有目录标签',missing_directory_label:'缺目录标签'})
    function filterLabel(f){
      return [f.status && f.status!=='all' && buckets[f.status],f.directoryLabel&&'标签 '+f.directoryLabel,f.folderGroup,f.paired?.join(' + ')&&f.paired.join(' + ')+' 配对候选',
        f.modality ? '未检出 '+f.modality : f.issue==='dicom_inventory'?'有 DICOM 序列':title[f.issue], f.query && '编号含 '+f.query].filter(Boolean).join(' · ')
    }

    function layoutText(l){
      const c=l.caseLevel===-1?'文件名首词':l.caseLevel===0?'自动识别':'第 '+l.caseLevel+' 层'
      const scope=r=>r.folder?'第 '+r.level+' 层 '+r.folder:''
      return [...(l.centerLevel?['中心取第 '+l.centerLevel+' 层']:[]),'病例取'+c,l.labelLevel?'标签取第 '+l.labelLevel+' 层':'不取目录标签',
        ...(l.splitLevel?['数据划分取第 '+l.splitLevel+' 层']:[]),
        ...(l.pendingLevel?['第 '+l.pendingLevel+' 层用途待确认，暂不跨目录配对']:[]),
        l.sequenceLevel?'序列取第 '+l.sequenceLevel+' 层':'序列自动识别',
        ...Object.entries(l.aliases).map(([key,v])=>key+' → '+v),...l.maskTokens.map(k=>k+' → Mask'),
        ...(l.phaseRules||[]).map(r=>scope(r)+' → '+phaseTitle(r)),
        ...(l.roleRules||[]).map(r=>[scope(r),phaseTitle(r),r.word].filter(Boolean).join(' ')+' → '+(r.role==='roi_code'?'标注编号':r.role==='mask'?'Mask':'影像'))].join(' · ')
    }

    function Sidecars({counts:s}){
      const n=(s?.nifti||0)+(s?.dicom||0)
      if(!n)return null
      return <div className="hint"><b>疑似辅助文件 {n} 个</b> · NIfTI {s.nifti||0}，DICOM {s.dicom||0}
        {!!s.folders&&'，涉及 '+s.folders+' 个一级目录'}。检测到 AppleDouble 文件头，未计入可读数据。原件保留在原处。</div>
    }
    function Structure({data:d,cancel,busy}){
      const p=d.profile
      // Unknown words are highlighted locally. Never ask users to decode
      // transport aliases, even in a naming pattern or in the explanatory copy.
      const templates=p.patterns.filter(v=>!/(^|[_/])K\d+([._/]|$)/.test(v.pattern)).slice(0,8)
      const levels=(d.groups||[]).filter(g=>{
        const level=p.levels.find(l=>l.level===g.level)
        return level&&!level.caseHints&&!level.uidHints&&!level.siteHints
      })
      const names=(d.words||[]).filter(w=>!levels.some(g=>g.names.includes(w.value)))
      return <div className="rd-inventory">
        <header><div><h1 title={d.title}>{d.title}</h1><p>目录结构已读取 · 等待对话整理</p></div></header>
        <section className="box rd-plan">
          <h2>目录结构</h2>
          <div>按文件名发现 NIfTI {p.nifti} 份 · DICOM {p.dicom} 个</div>
          <div className="note">目录和文件名仅提供分组线索。病例数、检查次数与标注关系待核对。</div>
          <Sidecars counts={p.sidecars}/>
          {!!(p.emptyDicom||p.emptyNifti)&&<div className="hint">零字节文件 · DICOM {p.emptyDicom} 份，NIfTI {p.emptyNifti} 份。会保留病例分组并单独统计异常。</div>}
          {!!p.blocked&&<div className="hint">{p.blocked} 个链接或无法读取的项目已跳过。</div>}
          {p.levels.map(l=><div key={l.level}>
            <div className="rd-level"><b>第 {l.level} 层</b><span>{l.groups} 个目录</span><span>{l.directFiles} 份直接存放</span></div>
            {!!l.mixedGroups&&<p className="note">混合格式 {l.mixedGroups} · 仅 NIfTI {l.niftiOnlyGroups} · 仅 DICOM {l.dicomOnlyGroups}</p>}
            {!!(l.zeroOnlyGroups||l.partialZeroGroups)&&<p className="note">仅零字节 {l.zeroOnlyGroups} 个目录 · 部分零字节 {l.partialZeroGroups} 个目录</p>}
            {!!l.dualPhaseGroups&&<p className="note">{l.dualPhaseGroups} 个目录下同时出现动脉期和静脉期，待核对是否同次检查。</p>}
          </div>)}
          {!p.levels.length&&<div>文件直接位于所选目录下</div>}
          {!!p.candidateMasks&&<div className="hint">发现 {p.candidateMasks} 个疑似标注文件名{!!p.candidateMaskSidecars&&'，其中 '+p.candidateMaskSidecars+' 个为疑似辅助文件'}。尚未确认用途或对应关系。</div>}
        </section>
        {!!(levels.length||names.length)&&<section className="box rd-plan">
          <h2>命名线索 · 仅本机</h2>
          {levels.map(g=><div className="rd-level" key={g.level}>
            <b>第 {g.level} 层</b><span>{g.names.join('、')}</span></div>)}
          {!!names.length&&<div className="rd-words">{names.map(t=><span key={t.code}>{t.value}</span>)}</div>}
          <p className="note">可在对话里说明这些名称的用途，例如「第一层是数据划分」。无需发送个人信息。</p>
        </section>}
        {!!templates.length&&<section className="box rd-plan">
          <h2>模型可见的命名模板</h2>
          {templates.map(v=><div className="rd-level" key={v.pattern}><code>{v.pattern}</code><b>{v.count}</b></div>)}
          <p className="note">CASE 表示可能的病例编号，UID 表示序列标识样式，UNK 表示隐藏的词。只展示最常见的模板。</p>
        </section>}
        <div className="hint">整理过程中无需再发消息。如果只读取了结构，可以继续说「把这批数据按病例整理到右侧」，也可以补充每一层的用途。</div>
        {d.hasPrevious&&<button disabled={busy} onClick={cancel}>返回上次清单</button>}
      </div>
    }

    function ScanProgress({progress:p,probing}){
      const reading=probing||p?.phase==='inventory'
      return <div className="rd-inventory rd-progress" role="status" aria-live="polite">
        <h1>{probing?'正在读取目录结构':reading?'正在核对文件清单':'正在本机检查影像'}</h1>
        {p?.total>0?<><progress aria-label="正在只读盘点" value={p.done} max={p.total}/>
          <b>已检查 {p.done} / {p.total} 组</b></>:<progress aria-label="正在识别目录层级"/>}
        {p?.files!=null&&<section className="box rd-plan">
          <h2>{reading?'已发现':'目录清点'} · {p.files.toLocaleString('zh-CN')} 个文件</h2>
          <div>非空 {(p.files-p.emptyFiles).toLocaleString('zh-CN')} 个 · 零字节 {p.emptyFiles.toLocaleString('zh-CN')} 个</div>
          {!!(p.zeroOnlyGroups||p.partialZeroGroups)&&<div className="hint">
            {p.zeroOnlyGroups} 组仅有零字节文件，{p.partialZeroGroups} 组含部分零字节文件。空文件没有可读内容，仍保留分组供核对。
          </div>}
          <div className="note">非空文件还需核对内容，最终以检查完成后的清单为准。</div>
        </section>}
        <p>{reading?'正在统计目录层级、文件格式和大小。':'按病例逐份核对 DICOM 序列头与 NIfTI 数据。大批量影像需要一些时间，完成后会自动显示清单。'}</p>
        <div className="note">只读检查，原文件保持不变。</div>
      </div>
    }

    function exclusionFor(data,id){
      for(const step of data.steps||[]){
        const item=step.removed.find(v=>v.id===id)
        if(item)return {...item,label:step.label}
      }
    }
    function Report({sessionId,revision,call,progress,isForeground}){
      const [data,save]=state(null),[err,fail]=state(''),[chosen,select]=state(null)
      const [busy,spin]=state(false),[reload,retry]=state(0),[limit,more]=state(80)
      const [exporting,setExporting]=state(false)
      const [notice,notify]=state(''),[focus,restore]=state(null)
      const [outside,setOutside]=state(null),returnSpot=ref(null)
      const pane=ref(null), applied=ref(null),writing=ref(false),review=ref(null)
      const currentData=ref(null),writeError=ref(''),managed=ref(null)
      const [mode,view]=state('overview'),[targetResult,target]=state(null)
      function inspectResult(id){
        if(busy)return
        returnSpot.current=null
        pick(null);target(id);view('results')
      }
      async function details(d,item){
        const row=await call('sessionReviewDetails',{sessionId,token:d.token,revision:d.revision,id:item.id})
        if(row?.id!==item.id)throw Error('复核分组已改变，请刷新清单。')
        return {row,token:d.token,label:item.label,reason:item.reason}
      }
      effect(()=>{
        // The host may echo a filter revision after its local refresh already
        // completed. Keep the selected case, sequence and scroll position.
        if(writing.current||revision&&data?.revision===revision&&applied.current===reload)return
        let current=true
        fail(writeError.current);spin(true)
        call('sessionReport',{sessionId}).then(async d=>{
          if(!current||writing.current)return
          const result=review.current
          if(result&&d.token===result.token&&d.revision===result.revision){
            const index=d.cases.findIndex(c=>c.id===result.id)
            const excluded=index<0&&exclusionFor(d,result.id)
            let next=null
            if(result.outside&&excluded?.reviewable){
              try{next=await details(d,excluded)}catch(e){if(current)fail(fmt(e))}
              if(!current||writing.current)return
            }
            const action=(result.image?'已确认 ':'已撤销 ')+result.id+' 的标注对应关系'
            const count=result.before===d.cases.length?'仍为 '+d.cases.length+' 组':
              '由 '+result.before+' 组更新为 '+d.cases.length+' 组'
            setOutside(next)
            select(index<0?null:index)
            restore({id:result.id,path:result.image,mask:result.mask})
            notify(action+'，当前候选'+count+'。'+(excluded?'未纳入候选，未通过「'+excluded.label+'」，原因是'+excluded.reason+'。':''))
            review.current=null
          }else if(d.revision!==data?.revision&&!d.loading&&!d.planning){
            if(!d.exportRequest||d.token!==data?.token){
              select(null);restore(null);setOutside(null);returnSpot.current=null;more(80)
              if(d.token!==data?.token||chosen!==null)pane.current?.scrollTo(0,0)
            }
            review.current=null
            const edit=managed.current
            const changed=d.dataset?.id!==data?.dataset?.id
            if(d.dataset?.pending)view('changes')
            else if(d.dataset?.segmentation && d.dataset.segmentation.id!==data?.dataset?.segmentation?.id)view('studies')
            else if(edit?.mode)view(edit.mode)
            else if(changed || (d.dataset && mode==='save'))view('overview')
            else if(!d.dataset && mode!=='cases')view('overview')
            if(edit?.where) {
              const {id,before,outside:prior}=edit.where
              const index=d.cases.findIndex(c=>c.id===id)
              const excluded=index<0&&exclusionFor(d,id)
              if(index>=0){
                select(index)
                restore(edit.where)
              }else if(prior&&excluded?.reviewable){
                try{setOutside(await details(d,excluded));restore(edit.where)}catch(e){if(current)fail(fmt(e))}
                if(!current||writing.current)return
              }
              notify(edit.message+' · '+id+' · 当前候选 '+(before===d.cases.length?'仍为 '+before:before+' → '+d.cases.length)+
                ' 组'+(excluded?'。未通过「'+excluded.label+'」，'+excluded.reason+'。':''))
            }else if(edit?.message)notify(edit.message+' · 当前候选 '+d.cases.length+' 组')
            else notify('')
            managed.current=null
          }
          applied.current=reload
          currentData.current=d
          writeError.current=''
          save(d)
        }).catch(e=>{if(current&&!writing.current){currentData.current=null;save(null);fail(fmt(e))}}).finally(()=>{if(current&&!writing.current)spin(false)})
        return ()=>{current=false}
      },[sessionId,revision,reload])
      effect(()=>{
        // Opening this session from another tab may catch a recheck in flight.
        // A failed recheck returns to the same revision, so poll it once more.
        if(!data?.reviewing)return
        const timer=setTimeout(()=>retry(n=>n+1),1100)
        return ()=>clearTimeout(timer)
      },[data])
      effect(()=>{
        if(!data?.exportRequest||!data.cases?.length)return
        // Claim this exact dataset revision before creating the local file.
        // The host rejects stale requests and duplicates from other windows.
        let current=true,claimed=false
        const valid=()=>current&&!writing.current&&isForeground()&&currentData.current?.revision===data.revision&&
          currentData.current?.token===data.token&&currentData.current?.exportRequest===data.exportRequest
        async function claim(){
          if(claimed||!valid())return
          claimed=true
          try{
            const ack=await call('sessionExportAck',{sessionId,revision:data.revision,exportRequest:data.exportRequest})
            if(ack!==true||!valid())return
            exportList(data,data.config,data.manual)
            notify('已发起 CSV 下载，共 '+data.cases.length+' 组。分享前请核对编号和相对路径。')
          }catch(e){if(current)fail(fmt(e))}
        }
        const timer=setTimeout(claim,0)
        document.addEventListener('visibilitychange',claim)
        return ()=>{current=false;clearTimeout(timer);document.removeEventListener('visibilitychange',claim)}
      },[sessionId,data])
      async function download(){
        if(busy||exporting||writing.current||!isForeground())return
        setExporting(true);fail('')
        try{
          // Conversation tools may have finished before the next sidebar poll.
          // Export the host snapshot, never the rows captured by this render.
          const d=await call('sessionExportSnapshot',{sessionId,revision:data.revision,token:data.token})
          if(!pane.current||!isForeground())return
          const current=currentData.current
          if(!d?.revision||d.token!==data.token||current?.token!==d.token||writing.current||
             (current.revision!==data.revision&&current.revision!==d.revision)){
            throw Error('清单已变化，请核对最新结果后重新导出。')
          }
          if(!d.cases?.length)throw Error('当前没有符合条件的数据，未导出。')
          if(d.revision!==current.revision)retry(n=>n+1)
          // A simultaneous chat request has its own single-use acknowledgement.
          if(d.exportRequest)return
          exportList(d,d.config,d.manual)
          notify('已发起 CSV 下载，共 '+d.cases.length+' 组。分享前请核对编号和相对路径。')
        }catch(e){
          if(pane.current&&isForeground()){writeError.current=fmt(e);retry(n=>n+1)}
        }finally{setExporting(false)}
      }
      async function update(method,payload,decision,where){
        if(writing.current||busy)return
        writing.current=true;spin(true);fail('');notify('')
        try{
          const result=await call(method,{sessionId,revision:data.revision,...payload})
          if(decision)review.current={...decision,revision:result.revision,token:result.token}
          if(method==='sessionDataset'){
            const action=payload.action
            managed.current={where,
              message:({prepareSegmentation:'已准备分割输入',runSegmentation:'已生成待登记结果，请核对来源变化',clinical:clinicalMessage(payload),save:'数据集已保存',open:'已重新打开',saveCohort:'队列已保存',useCohort:'已应用研究条件',
                freeze:'已固定实验快照',apply:'已更新数据集',discard:'已取消比较',keepOriginal:'已保留原件',
                reviewResult:payload.decision==='approve'?'已确认处理结果':payload.decision==='undo'?'已撤销决定':'已记录不采用'})[action],
              mode:({open:'overview',save:'overview',useCohort:'overview',apply:data.dataset?.pending?.kind==='result'?'results':'changes',
                discard:'overview',reviewResult:'results',saveCohort:'studies',freeze:'studies'})[action]}
          }
          retry(n=>n+1)
        }catch(e){
          // The host may have replaced this batch while the user had a
          // candidate selected. Reload authoritative data, never retry a write.
          writeError.current=fmt(e);retry(n=>n+1)
        }finally{writing.current=false}
      }
      const change=params=>update('sessionFilter',params)
      const tools={call,sessionId,mode,view,targetResult,inspectResult,
        run:(action,args={},where)=>update('sessionDataset',{token:data.token,action,...args},null,where),
        read:(action,args={})=>call('sessionDataset',{sessionId,token:data.token,revision:data.revision,action,...args}),
        preview:args=>call('sessionPreview',{sessionId,revision:data.revision,...args})}
      const cancel=()=>update('sessionCancelLayout',{})
      const excluded=data?.cases&&outside?.token===data.token?outside:null
      const active=excluded?.row||data?.cases?.[chosen]
      const assign=(mask,image)=>update('sessionReview',
        {token:data.token,mask,image,...(excluded?{reviewId:active.id}:{})},
        {id:active.id,mask,image,before:data.cases.length,outside:!!excluded})
      function preview(_,p){
        const context=excluded||p.trial?{reviewId:active.id,revision:data.revision}:{}
        return call('sessionPreview',{sessionId,...p,...context})
      }
      async function inspectRemoved(item,button){
        if(busy||writing.current)return
        spin(true);fail('');notify('')
        try{
          const next=await details(data,item)
          if(currentData.current!==data||writing.current)return
          const list=button.closest('.rd-removed')
          returnSpot.current={top:pane.current.scrollTop,button,list,listTop:list?.scrollTop}
          restore(null);select(null);setOutside(next);pane.current.scrollTo(0,0)
        }catch(e){
          if(currentData.current===data){writeError.current=fmt(e);retry(n=>n+1)}
        }finally{if(currentData.current===data)spin(false)}
      }
      function pick(i){
        if(busy)return
        if(!active&&i!==null)returnSpot.current={top:pane.current.scrollTop}
        select(i);setOutside(null);restore(null);notify('');pane.current?.scrollTo(0,0)
      }
      effect(()=>{
        const spot=returnSpot.current
        if(active||!spot||!data?.cases)return
        returnSpot.current=null
        pane.current.scrollTop=spot.top
        if(spot.list?.isConnected)spot.list.scrollTop=spot.listTop
        if(spot.button?.isConnected)spot.button.focus({preventScroll:true})
      },[active,data])
      return <div className="rd-root rd-report" ref={pane}>
        <style>{css}</style>
        {err&&<div className="error" role="alert">{err} <button onClick={()=>retry(n=>n+1)}>重试</button></div>}
        {!!notice&&<div className="rd-notice" role="status">{notice}<button aria-label="关闭提示" onClick={()=>notify('')}><Icon n="cross" size={13}/></button></div>}
        {!data&&!err&&<p className="empty">正在读取本次清单…</p>}
        {data&&active&&<CaseBrowser key={data.token} data={data} tools={tools} chosen={chosen} pick={pick} focus={focus} assign={assign} busy={busy}
          excluded={excluded} preview={preview} inspectResult={inspectResult}/>}
        {data?.planning&&<Structure data={data} cancel={cancel} busy={busy}/>}
        {data?.loading&&!data.reviewing&&<ScanProgress progress={progress||data.progress} probing={data.probing}/>}
        {data?.reviewing&&<div className="rd-inventory" aria-live="polite"><h1>正在复查标注对应关系</h1><progress aria-label="正在复查"/></div>}
        {data?.cases&&<div className="rd-list-pane" hidden={!!active}>
          <Inventory data={data} tools={tools} inspectRemoved={inspectRemoved} change={change} pick={pick} busy={busy||exporting} download={download} limit={limit} more={more}/>
        </div>}
      </div>
    }

    function SeriesList({row:r,image,dicom,select,missing}){
      const studies=studiesOf(r)
      const sections=new Map()
      // Verified overlay candidates are selectable inside their DICOM
      // series, rather than repeated as standalone base-image sequences.
      const sources=r.images.filter(i=>!isCandidateOverlay(i))
      for(const item of sources){
        const key=item.studyKey||''
        if(!sections.has(key))sections.set(key,new Map())
        const group=sections.get(key)
        const phase=phaseTitle(item)
        if(!group.has(phase))group.set(phase,[])
        group.get(phase).push(item)
      }
      const hasPhase=sources.some(phaseTitle)
      const nav=ref(null)
      effect(()=>{nav.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'})},[image])
      function button(s){
        const selected=s===image
        const name=short(s.path).replace(/\.nii(\.gz)?$/i,'')
        const layers=isDicom(s)&&[r.masks.some(m=>m.dicomImage===s.path)&&'可叠加 Mask',
          r.masks.some(m=>m.dicomTrial===s.path)&&'试叠加 '+r.masks.filter(m=>m.dicomTrial===s.path).length+' 份',
          r.images.some(i=>isCandidateOverlay(i)&&i.dicomImage===s.path)&&'有候选层'].filter(Boolean).join(' · ')
        return isDicom(s)?<button key={s.path} className="rd-series" title={[s.seriesDescription,s.path].filter(Boolean).join(' · ')} aria-pressed={selected} onClick={()=>select(s)}>
          <strong>{s.modality||'DICOM'} · 第 {dicom.indexOf(s)+1} 套</strong>
          {!!s.seriesDescription&&<span className="rd-series-description">{s.seriesDescription}</span>}
          <small>{s.seriesNumber?'序列 '+s.seriesNumber:'DICOM'} · {s.fileCount} 个文件</small>
          <small title={layers}>{layers||(s.previewable?'可预览':'仅序列头')}</small>
        </button>:<button key={s.path} className={unknownRole(s)?'rd-candidate':''} title={s.path} aria-pressed={selected} onClick={()=>select(s)}>
          <strong>{seriesTitle(s)}</strong>
          <small>{name===s.modality?'NIfTI':name}</small>
          {r.masks.some(m=>m.image===s.path)&&<span>Mask</span>}
        </button>
      }
      return <div className="rd-sequences" ref={nav}>
        <h2>{hasPhase?'期相与序列':dicom.length?'序列':'模态'} <small>{sources.length}</small></h2>
        {[...sections].map(([study,group])=><React.Fragment key={study}>
          {sections.size>1&&<div className="rd-study">{studyTitle(studies,{studyKey:study})}</div>}
          {[...group].map(([phase,items])=><React.Fragment key={phase}>
            {hasPhase&&<div className="rd-phase">{phase||'期相待核'}</div>}
            {items.filter(isDicom).map(button)}
            {items.filter(s=>!isDicom(s)&&!unknownRole(s)).map(button)}
            {items.filter(unknownRole).map(button)}
          </React.Fragment>)}
        </React.Fragment>)}
        {!r.absent&&missing.map(m=><button disabled key={m}>{dicom.length?'NIfTI ':''}{m} 缺失</button>)}
        {!r.images.length&&<p className="note">{fileProblemText(r.fileProblems)||r.sidecarCount?'无可读影像':'未收到影像'}</p>}
      </div>
    }

    // Describe evidence already in the report, without creating a series
    // link from a directory name or enabling an unverified overlay.
    function blockedLayerReason(r,m){
      if(m.dicomReason)return m.dicomReason.replace(/[。.]$/,'')
      if(m.state==='empty')return '标注没有前景'
      if(m.state==='invalid')return '标注读取或标签检查未通过'
      if(m.overLimit)return '标注超过读取上限'
      if(r.identityConflict||r.sourceConflict)return '患者或来源归属冲突'
      const folder=path=>path.slice(0,path.lastIndexOf('/')+1)
      const local=r.images.filter(i=>isDicom(i)&&folder(i.path)===folder(m.path))
      if(!local.length)return '同目录没有可核对的 DICOM 序列'
      if(local.length>1)return '同目录有多套序列，标注归属待核'
      const [i]=local
      if(i.unreadableMembers)return '同目录序列含空文件或不可读切片'
      if(i.unavailableCount)return '同目录序列有像素不完整的切片'
      if(i.previewIssue)return '同目录序列 · '+i.previewIssue.replace(/[。.]$/,'')
      if(i.seriesConflict||i.phaseConflict||m.phaseConflict)return '序列信息或期相有冲突'
      return '原序列或标注归属未核实'
    }

    const needsPairing=m=>!maskTarget(m)&&m.eligible?.length&&m.nonzero!==0&&!m.overLimit&&['ambiguous','unmatched'].includes(m.state)
    function CaseBrowser({inspectResult,data,chosen,pick,preview,focus,assign,busy,excluded,tools}){
      const r=excluded?.row||data.cases[chosen]
      const [selected,setSeries]=state(focus), [query,search]=state('')
      const [seen,mark]=state('')
      const linked=defaultImage(r)
      const image=r.images.find(i=>selected?.id===r.id&&i.path===selected.path)
        ||r.images.find(i=>i.path===linked)||r.images.find(i=>i.format==='NIfTI')||r.images[0]
      const dicom=r.images.filter(isDicom)
      const dicomIndex=dicom.indexOf(image)
      const bound=image?overlaysFor(r,image.path):[]
      const nearby=isDicom(image)?nearbyFor(r,image.path):[]
      const pending=r.id==='未分组'?[]:r.masks.filter(needsPairing)
      const unbound=r.masks.filter(m=>!maskTarget(m)&&!m.dicomFolderHint&&!pending.includes(m))
      const applicable=pending.filter(m=>!unknownRole(image)&&(!m.studyKey||m.studyKey===image?.studyKey)&&
        (!m.phase||m.phase===image?.phase))
      const reviewing=(selected?.id===r.id&&applicable.find(m=>m.path===selected.review))||applicable[0]
      const choice=selected?.id===r.id&&selected.review===reviewing?.path&&selected.candidate||''
      const trial=reviewing&&choice&&choice===image?.path?{
        path:reviewing.path,
        checked:ok=>setSeries(prev=>prev?.id===r.id&&prev.review===reviewing.path&&prev.candidate===choice&&prev.verified!==ok?
          {...prev,verified:ok}:prev)
      }:null
      const reviewPanel=reviewing&&<section className="rd-manual">
        <div className="between">
          <b>{applicable.length} 份 Mask 待确认对应关系</b>
          <small>{reviewing.eligible.length} 套候选</small>
        </div>
        {applicable.length>1?<select aria-label="待复核标注" value={reviewing.path} disabled={busy}
          onChange={e=>setSeries({id:r.id,path:image?.path,review:e.target.value})}>
          {applicable.map(m=><option key={m.path} value={m.path}>{m.path}</option>)}
        </select>:<div className="note">{reviewing.path}</div>}
        <AssignMask mask={reviewing} paths={reviewing.eligible} choice={choice} busy={busy} assign={assign} ready={!!trial&&selected.verified===true}
          choose={path=>setSeries({id:r.id,path:path||image?.path,candidate:path,review:reviewing.path})}/>
        <p>{!choice?'选择底图后可试叠加，确认前不会更改清单。':selected.verified===false?'暂不能确认这组对应关系，请查看底图和检查原因。':
          selected.verified?'可试叠加查看位置。请核对采集来源，确认后会重查并更新会话清单。':'正在检查候选影像与标注的空间关系…'}</p>
      </section>
      const relevant=new Set([image?.path,...bound.map(m=>m.path)])
      const issues=r.issues.filter(i=>!i.file||relevant.has(i.file)||i.code==='zero_byte'||i.code==='invalid_dicom')
      const selectedMask=(selected?.id===r.id&&bound.find(m=>m.path===selected.mask))||bound.find(m=>m.primary)||bound[0]
      const where={id:r.id,path:image?.path,mask:selectedMask?.path,before:data.cases.length,outside:!!excluded}
      const locked=busy||!!data.dataset?.stale||!!data.dataset?.outdated||!!data.dataset?.pending?.entries.length
      const commit=(values,edit=false)=>tools.run('clinical',{caseId:r.id,...values},{...where,edit})
      const saveHere=name=>tools.run('save',{name},{...where,edit:true})
      const clinicalPanel=data.clinical&&!r.absent&&r.id!=='未分组'&&
        <ClinicalEditor data={data} row={r} busy={locked} read={tools.read} submit={commit} save={saveHere}
          initial={focus?.id===r.id && focus?.edit}/>
      const roleOption=!trial && isDicom(image) && selectedMask && (selectedMask.maskCandidate||selectedMask.confirmedRoleAt)
      const primaryPanel=!trial&&selectedMask&&<>
        {selectedMask.dicomTrial&&<div className="hint">{selectedMask.dicomReason}{!selectedMask.roiCode&&' 打开「试叠加」查看位置。'}</div>}
        {roleOption&&<MaskRole image={image} mask={selectedMask}
          busy={locked||!!r.sourceConflict||!!r.identityConflict||!!data.config.layout?.pendingLevel}
          saved={!!data.dataset} submit={commit} seen={seen===selectedMask.path}/>}
        {selectedMask.primaryOption&&<PrimaryChoice image={image} mask={selectedMask}
          busy={locked} saved={!!data.dataset} submit={commit} seen={seen===selectedMask.path}/>}
      </>
      const hasCandidates=bound.some(m=>m.maskCandidate||m.dicomTrial)
      const [maskQuery,searchMask]=state('')
      const layerList=ref(null)
      effect(()=>searchMask(''),[r.id,image?.path])
      // Keep the current layer visible after clearing a search. Only move
      // this small list, never scroll the image or DSH's conversation pane.
      effect(()=>{
        const list=layerList.current
        if(!list)return
        const current=list.querySelector('[aria-pressed=true]')
        if(!current){list.scrollTop=0;return}
        const box=list.getBoundingClientRect(), item=current.getBoundingClientRect()
        if(item.top<box.top)list.scrollTop+=item.top-box.top
        else if(item.bottom>box.bottom)list.scrollTop+=item.bottom-box.bottom
      },[r.id,image?.path,selectedMask?.path,maskQuery])
      const maskMatches=bound.filter(m=>!maskQuery.trim()||[short(m.originalPath||m.path),m.annotationName,namedValues(m)]
        .join(' ').toLowerCase().includes(maskQuery.trim().toLowerCase()))
      const maskPicker=image&&(!isDicom(image)||!!bound.length)&&<section className="box rd-masks"><h2>{image.modality||'当前序列'} {hasCandidates?'叠加层':'Mask'} <small>{bound.length}</small></h2>
        {!bound.length&&<p className="note">当前序列没有已配对的 Mask</p>}
        {bound.length>=5&&<input type="search" aria-label="查找标注" placeholder="查名称、编号或文件内标签" value={maskQuery} onChange={e=>searchMask(e.target.value)}/>}
        {!!bound.length&&!maskMatches.length&&<p className="note">没有匹配的标注，当前图层未变</p>}
        <div className="rd-layer-options" ref={layerList}>
        {maskMatches.map(m=><button key={m.path} title={m.path} className={m.maskCandidate||m.dicomTrial?'rd-overlay-candidate':''}
          aria-pressed={m===selectedMask} onClick={()=>setSeries({id:r.id,path:image.path,mask:m.path})}>
          <span>{m.primary?'主 ROI · ':''}{m.roiCode?m.annotationName||m.roiCode:short(m.originalPath||m.path)}</span><small>{m.external?'外部结果 · 已复核':m.maskCandidate?'候选 · 用途待确认':m.cropOffset?'疑似裁剪':maskStatus(m)}{m.labels?.length?' · 非零值 '+m.labels.slice(0,12).join('、')+(m.labels.length>12?' 等 '+m.labels.length+' 种':''):''}</small>
        </button>)}
        </div>
      </section>
      const missing=data.config.required.filter(m=>!r.images.some(i=>!unknownRole(i)&&!i.phaseConflict&&i.format==='NIfTI'&&i.modality===m))
      const options=data.cases.map((item,i)=>({item,i})).filter(({item})=>matchesId(item,query))
      const first=Math.max(0,options.findIndex(o=>o.i===chosen)-100)
      const list=options.length<=500?options:options.slice(first,first+201)
      const nav=ref(null)
      effect(()=>{nav.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})},[chosen,query])
      return <div className={'rd-explorer'+(excluded?' rd-excluded':'')}>
        {!excluded&&<div className="rd-case-list" ref={nav}>
          <h2>病例 <small>{data.cases.length}</small></h2>
          <input type="search" aria-label="搜索病例" placeholder="查编号" value={query} onChange={e=>search(e.target.value)}/>
          {list.map(({item,i})=><button key={item.id} title={item.id+' · '+label(item)} aria-pressed={chosen===i} onClick={()=>pick(i)}>
            <i className={'rd-dot '+group(item)}/><span><b className="rd-full-id">{item.id}</b>{patientId(item)&&<small>{patientId(item)}</small>}<LocalLabels row={item} fields={data.labelFields}/>{item.reviewedAt&&<small className="rd-checked">已核阅</small>}</span></button>)}
          {!list.length&&<p className="note">未找到编号</p>}
          {list.length<options.length&&<p className="note">输入编号查找其他病例</p>}
        </div>}
        <SeriesList row={r} image={image} dicom={dicom} missing={missing} select={s=>setSeries({id:r.id,path:s.path})}/>
        <div className="rd-readout" key={r.id}>
          <Detail seriesMode={true} labelLevel={data.config.layout?.labelLevel}
            clinicalPanel={clinicalPanel} primaryPanel={primaryPanel}
            onOverlay={!trial&&(selectedMask?.primaryOption||roleOption)?()=>mark(selectedMask.path):undefined}
            caseRow={r} reviewPanel={reviewPanel} assign={assign} busy={busy} trial={trial} excluded={excluded}
            r={{...r,issues,images:image?[image]:[],masks:selectedMask&&!trial?[selectedMask]:[]}} maskPicker={isDicom(image)&&maskPicker}
            token={data.token} manual={data.manual||{}} labelFields={data.labelFields} total={data.cases.length} at={chosen} dicomIndex={dicomIndex}
            move={delta=>pick(chosen+delta)} focusTable={()=>pick(null)} call={preview}/>
          {!isDicom(image)&&!unknownRole(image)&&!trial&&maskPicker}
          <CaseOrigins data={data} row={r} image={image} mask={selectedMask} inspect={inspectResult}/>
          {!!nearby.length&&<section className="box rd-unbound"><h2>本序列无法叠加 · {nearby.length} 份</h2>
            {nearby.map(m=><div key={m.path}><b>{short(m.path)}</b>
              <p>{m.dicomReason||'仅在相同目录下，未验证空间对应关系，不能叠加。'}</p>
              {m.labels?.length?' · 非零值 '+m.labels.slice(0,12).join('、'):''}
              {r.issues.filter(i=>i.file===m.path&&i.code!=='unmatched_mask').map((issue,i)=><p key={i}>{issue.message}</p>)}</div>)}
          </section>}
          {!!unbound.length&&<details className="box rd-unbound" open={isDicom(image)||!image}><summary>未关联到影像的 Mask · {unbound.length} 份待核</summary>
            {unbound.map(m=><div key={m.path}><b>{short(m.path)}</b> · {m.roiCode?blockedLayerReason(r,m):m.dicomReason||maskStatus(m)}
              {m.labels?.length?' · 非零值 '+m.labels.slice(0,12).join('、'):''}
              {r.issues.filter(i=>i.file===m.path).map((issue,i)=><p key={i}>{issue.message}</p>)}</div>)}
          </details>}
        </div>
      </div>
    }

    function Step({step:s,index,busy,inspectRemoved}){
      const [show,expand]=state(false),[limit,more]=state(50)
      return <details className="rd-step" onToggle={e=>expand(e.currentTarget.open)}>
        <summary>{index+1}. {s.label} <b>{s.before} → {s.remaining} 组</b> · 排除 {s.excluded} 组</summary>
        {show&&<div className="rd-step-body">
          <p>{s.reasons.map(v=>v.reason+' '+v.count+' 组').join('　')||'这一步没有排除数据。'}</p>
          {!!s.removed.length&&<div className="rd-removed" aria-label="本步排除明细">
            {s.removed.slice(0,limit).map(v=><div key={v.id}>
              <b>{v.id}</b><span>{v.reason}</span>
              {v.reviewable===true&&<button className="rd-review" disabled={busy} title={'复核 '+v.id}
                onClick={e=>inspectRemoved({...v,label:s.label},e.currentTarget)}>复核</button>}
            </div>)}
            {s.removed.length>limit&&<button onClick={()=>more(n=>n+50)}>显示更多</button>}
          </div>}
        </div>}
      </details>
    }

    function FilterSummary({data:d,busy,change,inspectRemoved}){
      const {cases,filters,steps=[],filteredTotals:t}=d
      const active=!!filters.length
      return <section className={'rd-active-filters'+(active?' box':'')}>
        <div className="between rd-filter">
          <strong>当前 {cases.length} / {d.total} 组</strong>
          {active?<button className="rd-clear" disabled={busy} onClick={()=>change({action:'clear'})}>清除全部</button>:<span>点击编号查看详情</span>}
        </div>
        {active&&<>
          <div className="rd-chips" aria-label="当前筛选">
            {filters.map((f,i)=>{
              const label=steps[i]?.label||filterLabel(f)
              return <button key={i} className="rd-chip" aria-label={'移除第 '+(i+1)+' 个条件'} title={'移除「'+label+'」'} disabled={busy} onClick={()=>change({action:'remove',index:i})}>
                <span>{label}</span><Icon n="cross" size={12}/>
              </button>
            })}
          </div>
          {t&&<div className="rd-filtered-counts">未见异常 {t.pass}　有缺项 {t.miss}　待复核 {t.review}</div>}
          {!!steps.length&&<details className="rd-steps">
            <summary>筛选过程 · 共 {steps.length} 步</summary>
            <p>从整批 {d.total} 组开始，每一步只核对上一步保留的数据。展开可查看排除原因。</p>
            {steps.map((s,i)=><Step key={i+':'+s.label} step={s} index={i} busy={busy} inspectRemoved={inspectRemoved}/>)}
          </details>}
          <span className="note">按研究编号统计候选组数，实际入组人数需另行确认。</span>
        </>}
      </section>
    }

    // These counts always describe the current rows. Keep them separate from
    // the dataset-wide shortcut counts, including when no candidate remains.
    function Readiness({data:d}){
      const t=d.filteredTotals
      if(t?.usableImageGroups==null)return null
      const split=d.totals.splitTrain||d.totals.splitValidation||d.totals.splitTest
      return <details className="rd-ready">
        <summary>实验前核对 <span>当前 {d.cases.length} 组 · 有底图 {t.usableImageGroups} · 有配对 {t.confirmedPairGroups}</span></summary>
        <div className="rd-fact"><b>影像组学</b><span>{t.confirmedPairGroups} 组至少有一套底图通过配对检查。核对 ROI 的部位、期相和含义后再决定纳入。</span></div>
        {!!d.totals.phaseGroups&&<div className="rd-fact"><b>同次双期</b><span>{t.dualPhaseStudies} 次检查有动静脉双期影像，涉及 {t.dualPhaseGroups} 组。{t.pairedPhaseGroups} 组两期均通过配对。
          {!!t.pendingStudyGroups&&' '+t.pendingStudyGroups+' 组检查归属待核。'}{!!t.separateStudyGroups&&' '+t.separateStudyGroups+' 组两期来自不同检查。'}</span></div>}
        <div className="rd-fact"><b>深度学习</b><span>{t.usableImageGroups} 组有可读底图。{!!t.distinctShapes&&'矩阵 '+t.distinctShapes+' 种，间距 '+t.distinctSpacings+' 种。'}
          {split?'训练 '+t.splitTrain+' · 验证 '+t.splitValidation+' · 测试 '+t.splitTest+' · 未划分 '+t.splitUnknown:'未指定数据划分。'}</span></div>
        <div className="rd-fact"><b>编号复查</b><span>编号冲突 {t.identityConflicts} 组 · 患者编号重复 {t.repeatedPatientGroups} 组
          {!!split&&' · 跨集合重叠 '+t.splitOverlapGroups+' 组'}。划分前需核实同一患者的多次检查。</span></div>
        {!!t.phaseConflicts&&<p className="hint">{t.phaseConflicts} 组期相线索冲突。请核对目录和序列描述。</p>}
        <p className="note">只计可读的 NIfTI 底图和支持预览、未发现缺层的 DICOM 序列。单层 DICOM 像素按需解码。用途待确认的文件不计入配对。</p>
      </details>
    }
    function Conditions({modalities,fields,control,config,totals:t}){
      const rows=['images','annotated','nonempty','aligned']
      const names={images:'有影像',annotated:'有标注',nonempty:'标注非空',aligned:'空间一致',fields:'字段已填'}
      return <details className="rd-conditions">
        <summary>研究条件</summary>
        <p>不同条件取交集。数字按整批组数统计。{!!t.phaseGroups&&'期相条件单选，双期需核实来自同次检查。'}</p>
        <div className="rd-condition-row">
          <b>基础检查</b><div className="rd-chips">
            <button {...control('issue','usable_image')}>有可读底图 {t.usableImageGroups}</button>
            <button {...control('issue','verified_pair')}>有通过检查的配对 {t.confirmedPairGroups}</button>
          </div>
        </div>
        {!!t.phaseGroups&&<div className="rd-condition-row">
          <b>期相</b><div className="rd-chips">
            {[['arterial','动脉期',t.arterialGroups],['venous','静脉期',t.venousGroups],['dual','同次双期',t.dualPhaseGroups],
              ['arterial_paired','动脉期配对',t.arterialPairGroups],['venous_paired','静脉期配对',t.venousPairGroups],
              ['dual_paired','同次双期配对',t.pairedPhaseGroups]].map(([key,label,n])=>
              <button key={key} {...control('phase',key)}>{label} <b>{n}</b></button>)}
          </div>
        </div>}
        {!!config.required.length&&<div className="rd-condition-row">
          <b>课题检查</b><div className="rd-chips">
            <button {...control('issue','missing_modality')}>缺必需序列</button>
            <button {...control('issue','complete_modalities')}>必需序列齐全</button>
            {!!config.maskFor&&<button {...control('issue','missing_mask')}>缺指定标注</button>}
          </div>
        </div>}
        {[...rows,'fields'].map(key=>{
          const options=key==='fields'?fields:modalities
          return !!options.length&&<div key={key} className="rd-condition-row">
            <b>{names[key]}</b><div className="rd-chips">{options.map(value=>
              <button key={value} {...control(key,value,true)} aria-label={value+' '+names[key]}>{value}</button>)}</div>
          </div>
        })}
        {!fields.length&&<p>要按字段筛选，请先在对话中指定病例表和要检查的列。</p>}
      </details>
    }

    function Checks({checks,config:cfg}){
      return <div className="rd-checks">
        {['required','maskFor'].map(key=>{
          const c=checks[key]
          const label=key==='required'?(cfg.required.length?'必需影像 '+cfg.required.join('、'):'未指定必需序列'):(cfg.maskFor?cfg.maskFor+' 标注':'标注要求')
          return <div key={key} data-check={key} className={c.state}>
            <b>{label}</b><span>{c.state==='unset'?'尚未设置，无法判断':c.state==='complete'?'已检查，无缺失':'有缺失，涉及 '+c.missing+' 组'}</span>
          </div>
        })}
      </div>
    }
    function NextCheck({data:d,pick,busy,inspectRemoved,inspectResult}){
      // Reuse the existing viewer and the same review permissions as the
      // exclusion list. Inspecting a row never modifies the active filters.
      const index=d.cases.findIndex(r=>r.id!=='未分组'&&r.masks.some(needsPairing))
      if(index>=0)return <div className="rd-next">
        <span>有 Mask 对应关系待确认，请核对底图。</span>
        <button disabled={busy} onClick={()=>pick(index)}>查看 {d.cases[index].id}</button>
      </div>
      for(const step of d.steps||[]){
        const item=step.removed.find(v=>v.reviewable)
        if(item)return <div className="rd-next">
          <span>已排除 · {item.reason}</span>
          <button disabled={busy} onClick={e=>inspectRemoved({...item,label:step.label},e.currentTarget)}>复核 {item.id}</button>
        </div>
      }
      const result=d.dataset?.layers.find(l=>l.state==='pending')
      if(result)return <div className="rd-next">
        <span>外部结果待确认，核对叠加后再用于研究。</span>
        <button disabled={busy} onClick={()=>inspectResult(result.id)}>复核结果 {result.caseId}</button>
      </div>
      const example=d.cases.findIndex(r=>r.images.some(isCandidateOverlay))
      if(example>=0)return <div className="rd-next">
        <span>当前 {d.filteredTotals.dicomCandidateGroups} 组可在 DICOM 上试叠加，标注用途待确认。</span>
        <button disabled={busy} onClick={()=>pick(example)}>查看叠加</button>
      </div>
      const trial=d.cases.findIndex(r=>r.masks.some(m=>m.dicomTrial))
      if(trial>=0)return <div className="rd-next">
        <span>{d.filteredTotals.dicomReviewGroups} 组有 {d.filteredTotals.dicomReviewMasks} 份标注可试叠加。{d.filteredTotals.dicomDateReviewMasks?'仅限原序列查看，日期待核。':'请核实重复编号的含义。'}暂不计入配对。</span>
        <button disabled={busy} onClick={()=>pick(trial)}>查看试叠加</button>
      </div>
      const primary=d.cases.findIndex(r=>r.needsPrimary)
      if(primary>=0)return <div className="rd-next">
        <span>同一底图有多份标注，请核对叠加，{d.dataset?'':'保存数据集后'}选择主 ROI。</span>
        <button disabled={busy} onClick={()=>pick(primary)}>查看 {d.cases[primary].id}</button>
      </div>
      const row=d.cases.find(r=>group(r)==='review'||r.phaseChecks?.pendingStudy)||d.cases.find(r=>group(r)==='miss')
      if(!row)return null
      const reason=row.identityConflict?'编号冲突，需核对资料归属。':row.splitOverlap?studyRisks(row):
        row.phaseChecks?.pendingStudy?'双期归属待核，请确认是否来自同次检查。':
        row.images.some(unknownRole)?'文件用途待核，可在对话中说明哪些是标注。':concerns(row)[0]?.message
      return <div className="rd-next"><span>{reason}</span>
        <button disabled={busy} onClick={()=>pick(d.cases.indexOf(row))}>查看 {row.id}</button></div>
    }
    // Only the pane sees the literal prefixes. Count the active rows using
    // the same grants as the viewer, without interpreting an ordinal as a class.
    function NumberedMasks({rows}){
      const byCode=new Map()
      for(const r of rows){
        const seen=new Set()
        for(const m of r.masks){
          if(!m.roiCode)continue
          const code=m.roiCode.toUpperCase()
          const x=byCode.get(code)||{groups:0,total:0,overlay:0,trial:0,blocked:new Map()}
          if(!seen.has(code)){x.groups++;seen.add(code)}
          x.total++
          if(m.dicomTrial)x.trial++
          else if(m.dicomImage)x.overlay++
          else{
            const reason=blockedLayerReason(r,m)
            x.blocked.set(reason,(x.blocked.get(reason)||0)+1)
          }
          byCode.set(code,x)
        }
      }
      if(!byCode.size)return null
      return <details className="rd-ordinal">
        <summary>当前清单 · 按标注编号看叠加情况</summary>
        {[...byCode].map(([code,x])=><div key={code}>
          <b>{code} · {x.groups} 组 · {x.total} 份</b>
          <p>可叠加 {x.overlay} 份 · 试叠加 {x.trial} 份 · 暂不能叠加 {x.total-x.overlay-x.trial} 份</p>
          {[...x.blocked].map(([reason,n])=><p key={reason}>{n} 份 · {reason}</p>)}
        </div>)}
        <p>按原 DICOM 序列统计。试叠加不计入实验配对。</p>
      </details>
    }
    function Inventory({data:d,change,pick,busy,limit,more,inspectRemoved,download,tools}){
      const {mode,view}=tools
      const [query,search]=state('')
      effect(()=>{search('')},[d.token])
      const overview=mode==='overview'
      const browsing=overview||mode==='cases'
      const {config:cfg,totals:t,cases,filters,labelFields}=d
      const found=cases.map((r,i)=>({r,i})).filter(({r})=>overview||matchesId(r,query))
      const modalities=Object.entries(t.modalityCounts)
      const dicom=Object.entries(t.dicomModalities||{})
      const unknownDicom=t.dicomSeries-dicom.reduce((sum,[,n])=>sum+n,0)
      if(unknownDicom>0)dicom.push(['未知模态',unknownDicom])
      const problems=fileProblemText(t)
      const onlyProblems=problems&&!t.images&&!t.masks&&!t.dicomSeries&&!t.maskCandidates&&!t.unknownRoles
      const metrics=[[d.received,'实收'],[t.usableImageGroups,t.dicomDateConflictGroups?'实验底图通过':'有底图'],[t.confirmedPairGroups,'有配对'],[d.clinical?.attentionGroups??t.review,'待处理']]
      const splits=[['train',t.splitTrain],['validation',t.splitValidation],['test',t.splitTest]].filter(([,n])=>n)
      // The host owns intersections and replacement of exclusive conditions.
      // Mirror its ordered, atomic filters even if they came from chat.
      function control(key,value,array=false){
        const index=filters.findIndex(f=>array?f[key]?.includes(value):f[key]===value)
        const clear=key==='status'&&value==='all'
        return {'data-filter':key,'data-value':value,'aria-pressed':clear?!filters.length:index>=0,disabled:busy,
          onClick:()=>change(clear?{action:'clear'}:index>=0?{action:'remove',index}:
            {action:'add',filter:{[key]:array?[value]:value}})}
      }
      const shortcuts=[...(cfg.useDirectoryLabels?[]:Object.entries(t.folderCounts).map(([name,n])=>[name,name,n])),
        ['unmatched_table','病例表未匹配',t.tableUnmatched],['missing_label','匹配后字段未填',t.tableBlank],
        ...(cfg.useDirectoryLabels?[['missing_directory_label','缺目录标签',d.total-d.directoryCoverage]]:[]),
        ['mask_candidate','疑似标注',t.maskCandidateGroups],['unknown_role','用途未知',t.unknownRoleGroups],['sidecar','疑似辅助文件',t.sidecarGroups],
        ['identity_conflict','编号冲突',t.identityConflicts],['repeated_patient','患者编号重复',t.repeatedPatientGroups],
        ['split_overlap','跨集合重复',t.splitOverlapGroups],['pending_study','双期检查待核',t.pendingStudyGroups],
        ['zero_byte','零字节文件',t.zeroByteCases],['zero_only','仅零字节',t.zeroOnlyCases],['invalid_dicom','序列头异常',t.invalidDicomCases],['dicom_inventory','有 DICOM 序列',t.dicomCases],
        ['dicom_overlay','DICOM 可叠加 Mask',t.dicomOverlayCases],['dicom_candidate','DICOM 可试叠加',t.dicomCandidateGroups],
        ['dicom_review','标注试叠加',t.dicomReviewGroups],['dicom_date_conflict','检查日期冲突',t.dicomDateConflictGroups],
        ['volume_limit','整卷未检查',t.overLimitCases],
        ['crop_candidate','疑似裁剪',t.cropGroups],
        ['missing_observed','缺常见序列',d.missingObserved],['duplicate_source_id','编号重复',t.duplicateGroups],
        ['invalid_image','影像异常',t.imageErrors],['grid_mismatch','网格不符',t.gridMismatch],['unmatched_mask','未配对',t.unmatchedMask]].filter(a=>a[2])
      const rules=cfg.required.length?(t.dicomSeries?'NIfTI ':'')+cfg.required.join('、')+(cfg.maskFor?' + '+cfg.maskFor+' 标注':''):'仅盘点 · 未指定必需序列'
      return <div className="rd-inventory" aria-busy={busy}>
        <header>
          <div><h1 title={cfg.title}>{cfg.title}</h1>
          <p>{d.dataset?'版本 '+d.dataset.version+' · '+d.dataset.sources.length+' 个来源':cfg.source==='demo'?'合成示例':'本机只读'} · {d.expectedCount==null?'实收 '+d.received+' 组':'应收 '+d.expectedCount+' 组'}</p></div>
          <button aria-label="切换数据集" title="本机数据集库" disabled={busy} onClick={()=>view(mode==='library'?'overview':'library')}><Icon n="folder" size={14}/>数据集库</button>
          <button title="核对最新清单后导出，含编号和相对路径" disabled={!cases.length||busy||d.dataset?.stale||d.dataset?.outdated} onClick={download}><Icon n="upload" size={14}/>导出当前</button>
        </header>
        <DatasetTools {...tools} data={d} busy={busy}/>
        {browsing&&<>
        {!!d.invalidatedFilters?.length&&<section className="hint rd-invalidated">
          <b>以下筛选条件已失效</b>
          {d.invalidatedFilters.map((item,i)=><div key={i}>{item.label} · {item.reason}</div>)}
        </section>}
        <FilterSummary data={d} busy={busy} change={change} inspectRemoved={inspectRemoved}/>
        {overview&&<>
        <NextCheck data={d} inspectResult={tools.inspectResult} pick={pick} busy={busy} inspectRemoved={inspectRemoved}/>
        <section className="box rd-overview" aria-label="整批盘点">
          <h2>整批盘点 <small>{d.total} 组</small></h2>
          <div className="rd-totals">
            {metrics.map(([v,n])=>
              <div key={n}><b>{v}</b><span>{n}</span></div>)}
          </div>
          {!!t.dicomPreviewableGroups&&!!(t.zeroByteCases||t.dicomDateConflictGroups||t.dicomReviewMasks||t.roiCodeMasks)&&<div className="rd-access">
            <b>可阅片 {t.dicomPreviewableGroups} 组 · {t.dicomPreviewableSeries} 套 DICOM</b>
            {!!t.dicomDateConflictGroups&&<p>{t.dicomDateConflictGroups} 组的同一检查号下有不同日期，分序列查看，不计入同次检查配对。</p>}
            {!!t.roiCodeMasks&&<p>按标注编号识别 {t.roiCodeMasks} 份{t.streamedMasks?'，其中 '+t.streamedMasks+' 份已分块检查':''}。</p>}
            {!!t.roiCodeMasks&&<NumberedMasks rows={cases}/>}
            <div className="rd-chips">
              <button {...control('issue','dicom_preview')}>可阅片 {t.dicomPreviewableGroups} 组</button>
              {!!t.dicomReviewGroups&&<button {...control('issue','dicom_review')}>可试叠加 {t.dicomReviewGroups} 组</button>}
            </div>
          </div>}
          {!!t.zeroByteCases&&<div className="rd-empty-files">
            <b>零字节 {zeroFiles(t).toLocaleString('zh-CN')} 个 · 涉及 {t.zeroByteCases} 组</b>
            <p>{t.zeroOnlyCases} 组全部为空，{t.zeroByteCases-t.zeroOnlyCases} 组部分为空。请核对原始交付或补交文件。</p>
            <div className="rd-chips">
              {!!t.usableImageGroups&&<button {...control('issue','usable_image')}>只看有可用底图的 {t.usableImageGroups} 组</button>}
              {!!t.zeroOnlyCases&&<button {...control('issue','zero_only')}>查看全空的 {t.zeroOnlyCases} 组</button>}
              {t.zeroByteCases>t.zeroOnlyCases&&<button {...control('issue','partial_zero')}>查看部分为空的 {t.zeroByteCases-t.zeroOnlyCases} 组</button>}
            </div>
          </div>}
          {!!t.dicomSeries&&!!(t.images||t.mixedGroups)&&<p className="rd-base-sources">可用底图　DICOM {t.dicomBaseGroups} 组 · NIfTI {t.niftiBaseGroups} 组{t.bothBaseGroups?' · 两者都有 '+t.bothBaseGroups+' 组':''}，不含标注</p>}
          <ClinicalOverview data={d} control={control}/>
          {!!labelFields.length&&<div className="rd-fact rd-table"><b>病例表</b><span>
            匹配 {t.tableMatched} 组 · 未匹配 {t.tableUnmatched} 组 · 匹配后字段未填 {t.tableBlank} 组{!!t.tableConflicts&&' · 取值冲突 '+t.tableConflicts+' 组'}
            <br/>{labelFields.map((f,j)=>f+' 已填 '+(d.receivedCoverage||d.coverage)[j]+'/'+d.received).join('　')}（按实收）
            <LabelChoices data={d} change={change} busy={busy}/>
          </span></div>}
          <details className="rd-breakdown">
          <summary>文件、检查与归组依据 <span>{d.fileCount} 个文件</span></summary>
          <div className="rd-breakdown-body">
          {!!(t.mixedGroups||t.dicomOnlyGroups||t.sidecarGroups)&&<div className="rd-fact"><b>格式分布</b><span>
            {t.sidecarGroups>0&&t.mixedCandidateGroups!=null&&<>按文件名 · 混合 {t.mixedCandidateGroups} 组，纯 DICOM {t.dicomOnlyCandidateGroups} 组，纯 NIfTI {t.niftiOnlyCandidateGroups} 组<br/>排除辅助文件后 · </>}
            混合 {t.mixedGroups} 组，纯 DICOM {t.dicomOnlyGroups} 组，纯 NIfTI {t.niftiOnlyGroups} 组
            {!!t.sidecarOnlyGroups&&'，仅辅助文件 '+t.sidecarOnlyGroups+' 组'}</span></div>}
          {!!t.dicomSeries&&<div className="rd-fact"><b>DICOM</b><span>
            {t.dicomPatients} 个患者编号 · {t.dicomStudies} 次{t.dicomDateConflictGroups?'日期一致的':''}检查 · {t.dicomSeries} 套序列
            <br/>{t.dicomFiles} 个文件读头成功 · {dicom.map(([k,v])=>k+' '+v+' 套').join('　')}
            <br/>{t.dicomPreviewableSeries||0} 套支持逐层预览 · 已确认用途的 Mask 可叠加 {t.dicomOverlayMasks||0} 份
            {!!t.dicomReviewMasks&&<><br/>{t.dicomReviewGroups} 组有 {t.dicomReviewMasks} 份标注可试叠加，未计入配对。</>}
            {!!t.dicomCandidateOverlays&&<><br/>{t.dicomCandidateGroups} 组有候选叠加，共 {t.dicomCandidateOverlays} 份。用途待确认，未计入配对。</>}
          </span></div>}
          {!!(t.images||t.masks||t.maskCandidates||t.unknownRoles)&&<div className="rd-fact"><b>NIfTI</b><span>
            读头成功 {t.niftiHeaders} 份 · 整卷可读 {t.readableNifti} 份 · 影像文件 {t.images} 份
            {!!modalities.length&&<><br/>{modalities.map(([k,v])=>k+' '+v+' 组').join('　')}</>}
          </span></div>}
          {!!t.unknownRoles&&<div className="hint">{t.unknownRoles} 份 NIfTI 用途不明，未计入实验底图。可打开文件核对后在对话中说明。</div>}
          {!!t.maskCandidates&&<div className="hint">
            <b>用途待确认 · {t.maskCandidates} 份 NIfTI</b><br/>
            文件名疑似标注 {t.candidateNamed} 份，二值数据 {t.candidateBinary} 份，两者可重叠。
            {!!t.candidateOnlyGroups&&'其中 '+t.candidateOnlyGroups+' 组缺少已核实的底图。'}请核对原图与标注的来源。
          </div>}
          <Sidecars counts={d.sidecars}/>
          {!!problems&&<div className="hint">
            {onlyProblems&&<strong>未检出可用的影像或标注。 </strong>}
            {!!zeroFiles(t)&&<div>零字节 {zeroFiles(t)} 个（DICOM {t.emptyDicom||0}，NIfTI {t.emptyNifti||0}），涉及 {t.zeroByteCases} 组，已排除。</div>}
            {!!t.zeroOnlyCases&&<div>其中 {t.zeroOnlyCases} 组的影像和标注文件全是零字节，已保留目录分组供核对。</div>}
            {!!t.invalidDicom&&<div>{t.invalidDicom} 个非空 DICOM 文件读头失败，未计入序列。</div>}
          </div>}
          {!!t.overLimitCases&&<div className="hint">超过单体积读取上限 · {t.overLimitImages} 份 NIfTI 影像和 {t.overLimitMasks} 份 Mask 未做整卷检查。文件完整性和整卷标签统计待核实。</div>}
          {!cfg.useDirectoryLabels&&!!t.inventoryGroups&&<div className="rd-fact"><b>目录分组</b><span>{Object.entries(t.folderCounts).map(([g,n])=>g+' '+n+' 组').join('　')}</span></div>}
          {!!t.masks&&<div className="rd-fact"><b>Mask</b><span>{t.maskCases} 组有标注{t.images?' · '+t.usableMaskCases+' 组可叠加到 NIfTI':''} · {d.emptyMasks} 组空标注</span></div>}
          {!!t.masks&&!!t.images&&<div className="rd-fact"><b>逐份检查</b><span>{t.usableMasks} 可叠加到 NIfTI · {t.shapeFailures} 尺寸不同 · {t.coordinateFailures} 空间校验失败 · {t.unmatchedFiles} 未配对</span></div>}
          {!!t.cropCandidates&&<div className="rd-fact"><b>疑似裁剪</b><span>尺寸不同的标注中有 {t.cropCandidates} 份可定位预览，仍需复核</span></div>}
          {!!t.masks&&<div className="rd-fact"><b>Mask 值</b><span>{d.maskValues.length?d.maskValues.slice(0,12).join('、')+(d.maskValues.length>12?' 等 '+d.maskValues.length+' 种':'')+' · '+t.labelCases+' 组有前景':t.overLimitMasks?'超限部分未做整卷统计':'未检出'}</span></div>}
          <div className="rd-fact"><b>表格来源</b><span>{d.clinical?.clinicalTables>1?d.clinical.clinicalTables+' 份，字段来源可在病例中核对':cfg.manifest||'可在对话中指定名单'}{cfg.manifest&&!labelFields.length&&' · 未识别标签列，可指定列名'}</span></div>
          <div className="rd-basis">
            <b>归组依据</b>
            <p>{cfg.layout?layoutText(cfg.layout):'依据目录和文件名分组'}。{d.expectedCount!=null&&'已对照应收名单。'}</p>
            {!!d.clinical?.centerEvidenceGroups&&<p>中心目录与根目录病例表的中心列、完整编号交叉核对，{d.clinical.centerEvidenceGroups} 组直接吻合，涉及 {d.clinical.centerEvidenceSites} 个中心。没有表格记录的病例不自动补填标签。</p>}
            {!!cfg.layout?.splitOrder?.length&&<p>已确认划分　{cfg.layout.splitOrder.map((key,i)=>[cfg.splitFolders?.[i],splitNames[key]].filter(Boolean).join(' → ')).join('、')}。</p>}
            {!!t.dicomSeries&&<p>PatientID 用于核对编号，检查按 DICOM 检查标识区分。不同来源的重号需复核。患者编号仅在本机显示。</p>}
            <p>目录与命名提供线索，影像与标注需核对内容、空间和来源。已人工指定 {Object.keys(d.manual||{}).length} 份。</p>
          </div>
          {d.requirementChecks?<Checks checks={d.requirementChecks} config={cfg}/>:
            <div className="rd-rules"><Icon n="list" size={14}/>{rules}{!!cfg.required.length&&' · '+d.completeModalities+' 组必需序列齐全'}</div>}
          </div>
          </details>
          {!!splits.length&&<div className="rd-labels">
            <div className="rd-fact"><b>数据划分</b><span>{t.splitUnknown?'未识别 '+t.splitUnknown+' 组':'整批已划分'}</span></div>
            <div className="rd-chips">{splits.map(([key,n])=>
              <button key={key} {...control('split',key)}>{splitNames[key]} {n} 组</button>)}</div>
          </div>}
          {cfg.useDirectoryLabels&&<div className="rd-labels">
            <div className="rd-fact"><b>病例标签</b><span>来自{directoryTitle(cfg.layout?.labelLevel)} · {d.directoryCoverage} / {d.total} 组</span></div>
            <div className="rd-chips">{d.directoryOptions.map(({value,count})=>
              <button key={value} {...control('directoryLabel',value)}>{value} {count} 组</button>)}</div>
          </div>}
        </section>
        <section className="box rd-research">
          <Readiness data={d}/>
          {!!t.masks&&!!modalities.length&&<div className="rd-pairing">
            <h2>按{t.dicomSeries?' NIfTI ':''}序列筛选配对候选</h2>
            <div className="rd-chips">{modalities.map(([m])=><button key={m} {...control('paired',m,true)}>
              {m} <b>{t.pairedCounts[m]||0}</b></button>)}</div>
            <div className="note">按钮数字按整批统计。配对要求影像与标注对应明确，标注非空且空间一致。</div>
          </div>}
          <Conditions modalities={modalities.map(([m])=>m)} fields={labelFields} control={control} config={cfg} totals={t}/>
        </section>
        {!!d.warnings.length&&<details open={!!d.reviewReset} className="hint"><summary>{d.reviewReset?'部分人工对应需要重新确认 · ':t.duplicateGroups?'发现跨目录重复编号，已分开保留 · ':''}查看 {d.warnings.length} 条盘点说明</summary>{d.warnings.map((w,i)=><div key={i}>{w}</div>)}</details>}
        {!!shortcuts.length&&<div className="rd-chips">{shortcuts.map(([key,name,n])=><button key={key} {...control(['HGG','LGG'].includes(key)?'folderGroup':'issue',key)}
          title={key==='missing_observed'?'整批覆盖至少 80% 的序列有 '+d.observed.join('、'):name}>{name} <b>{n}</b></button>)}</div>}
        </>}
        {!overview&&<div className="rd-find"><Icon n="search"/><input aria-label="查找病例" value={query} type="search"
          placeholder="查编号或 PatientID，仅定位当前清单" onChange={e=>search(e.target.value)}/><span>{found.length} 组</span></div>}
        <div className="tabs" aria-label="整批分组">{Object.entries(buckets).map(([k,name])=>
          <button key={k} className={k} {...control('status',k)}>{name} <b>{k==='all'?d.total:t[k]}</b></button>)}</div>
        <div className="box rd-items">
          {!!cases.length&&!found.length&&<p className="empty">没有匹配的编号</p>}
          {found.slice(0,limit).map(({r,i})=>{
            const seq=[...new Set(r.images.filter(img=>!isDicom(img)&&!unknownRole(img)).map(img=>img.modality||'NIfTI'))]
            const series=r.images.filter(isDicom)
            const candidates=r.images.filter(unknownRole)
            const trials=candidates.filter(isCandidateOverlay).length
            if(series.length)seq.push('DICOM '+series.length+' 套 '+[...new Set(series.map(img=>img.modality||'未知'))].join('、'))
            const errors=fileProblemText(r.fileProblems)
            const overlays=r.masks.filter(m=>m.dicomImage).length
            const numbered=r.masks.filter(m=>m.dicomTrial).length
            const mask=numbered?numbered+' 份可试叠加'+(r.masks.some(m=>m.studyDateConflict)?' · 日期待核':' · 归属待核'):!r.masks.length?(candidates.length?'':'无 Mask'):overlays?overlays+' 份 Mask 可叠加到 DICOM':
              r.masks.find(m=>m.state!=='ok')?maskStatus(r.masks.find(m=>m.state!=='ok')):'Mask 可叠加'
            const blanks=labelFields.filter((f,j)=>fieldStatus(r,f,j)==='未填写')
            const table=blanks.length?'缺 '+blanks.join('、'):r.tableLabels?
              r.tableLabels.every(Boolean)&&!labelFields.some((_,j)=>localValue(r,j)!==null)?'病例标签已填':'':
              labelFields.length?'未匹配到表行':''
            const good=Object.entries(r.sequences).filter(([,v])=>v.paired).map(([m])=>m)
            const line=[r.clinicalStale&&'修订待重核',r.needsPrimary&&'待选主 ROI',r.masks.some(m=>m.primary)&&'主 ROI 已选',
              r.reviewedAt&&'已核阅',r.manualFields?.length&&'人工修改标签',splitTitle(r),studyRisks(r),r.sourceConflict&&'补交文件冲突',
              !!r.labelConflicts?.length&&'标签冲突',!!r.results?.length&&'外部结果 '+r.results.length+' 份',r.absent?'未收到文件':seq.join(' / ')||'无可读底图',errors,
              phaseCheck(r),r.sidecarCount&&'疑似辅助文件 '+r.sidecarCount+' 个',candidates.length&&'用途待确认 '+candidates.length+' 份',trials&&'可试叠加 '+trials+' 份',
              !r.absent&&(r.images.length||r.masks.length)&&(good.length?'配对 '+good.join(' / '):mask),table].filter(Boolean).join(' · ')
            return <button className="rd-case" key={r.id} onClick={()=>pick(i)} disabled={busy}>
              <span><strong title={r.id}>{r.id}</strong>{r.reviewedAt&&<em className="rd-checked">已核阅</em>}{patientId(r)&&<small>PatientID {patientId(r)}</small>}<LocalLabels row={r} fields={labelFields}/><small title={line}>{line}</small></span>
              {r.directoryLabel&&<span className="rd-class" title={'病例标签 · '+r.directoryLabel}>{r.directoryLabel}</span>}
              <span className={'tag '+group(r)}>{label(r)}</span><Icon n="next" size={14}/>
            </button>
          })}
          {!cases.length&&<div className="empty">{d.total?'没有符合条件的记录':'未找到可分组的资料'}{filters.length>0&&<p><button disabled={busy} onClick={()=>change({action:'clear'})}>显示全部</button></p>}</div>}
          {found.length>limit&&<button className="rd-more" onClick={()=>more(limit+80)}>显示更多</button>}
        </div>
        <div className="note">按编号分组，未核实患者身份。{d.expectedCount==null?'没有应收名单，无法判断是否整例未收。':''}标签值与表格填写情况均需核实含义。</div>
        </>}
      </div>
    }
