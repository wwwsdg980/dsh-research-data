    const buckets={all:'全部',pass:'未见异常',miss:'有缺项',review:'待复核'}
    Object.assign(title,{complete_modalities:'必需序列均有',mask_foreground:'Mask 有前景',usable_mask:'有可叠加标注',dicom_overlay:'DICOM 可叠加 Mask',
      duplicate_source_id:'编号重复',missing_observed:'缺常见序列',crop_candidate:'疑似裁剪',
      has_directory_label:'有目录标签',missing_directory_label:'缺目录标签'})
    function filterLabel(f){
      return [f.status && f.status!=='all' && buckets[f.status],f.directoryLabel&&'标签 '+f.directoryLabel,f.folderGroup,f.paired?.join(' + ')&&f.paired.join(' + ')+' 配对候选',
        f.modality ? '未检出 '+f.modality : f.issue==='dicom_inventory'?'有 DICOM 序列':title[f.issue], f.query && '编号含 '+f.query].filter(Boolean).join(' · ')
    }

    function layoutText(l){
      const c=l.caseLevel===-1?'文件名首词':l.caseLevel===0?'自动识别':'第 '+l.caseLevel+' 层'
      return ['病例取'+c,l.labelLevel?'标签取第 '+l.labelLevel+' 层':'不取目录标签',
        l.sequenceLevel?'序列取第 '+l.sequenceLevel+' 层':'序列自动识别',
        ...Object.entries(l.aliases).map(([key,v])=>key+' → '+v),...l.maskTokens.map(k=>k+' → Mask')].join(' · ')
    }

    function Structure({data:d,cancel,busy}){
      const p=d.profile
      return <div className="rd-inventory">
        <header><div><h1 title={d.title}>{d.title}</h1><p>目录结构已读取 · 等待对话整理</p></div></header>
        <section className="box rd-plan">
          <h2>目录结构</h2>
          <div>{p.nifti} 份 NIfTI · {p.dicom} 个 DICOM 文件</div>
          <div className="note">仅清点路径和大小。整理时读取 DICOM 序列头。</div>
          {!!(p.emptyDicom||p.emptyNifti)&&<div className="hint">零字节文件 · DICOM {p.emptyDicom} 份，NIfTI {p.emptyNifti} 份。会保留病例分组并单独统计异常。</div>}
          {!!p.blocked&&<div className="hint">{p.blocked} 个链接或无法读取的项目已跳过。</div>}
          {p.levels.map(l=><div className="rd-level" key={l.level}><b>第 {l.level} 层</b><span>{l.groups} 个目录</span><span>{l.directFiles} 份直接存放</span></div>)}
          {!p.levels.length&&<div>文件直接位于所选目录下</div>}
        </section>
        <section className="box rd-plan">
          <h2>模型可见的命名模板</h2>
          {p.patterns.slice(0,8).map(v=><div className="rd-level" key={v.pattern}><code>{v.pattern}</code><b>{v.count}</b></div>)}
          <p className="note">CASE 表示可能的病例编号，UID 表示序列标识样式，UNK 表示隐藏的词。只展示最常见的模板。</p>
        </section>
        {!!d.words.length&&<section className="box rd-plan"><h2>词码对照 · 仅本机</h2>
          {d.words.map(t=><div className="rd-level" key={t.code}><b>{t.code}</b><span>{t.value}</span></div>)}
          <p className="note">在对话里只说代号和含义就够了，例如「K1 是 T2」。</p>
        </section>}
        <div className="hint">整理过程中无需再发消息。如果只读取了结构，可以继续说「把这批数据按病例整理到右侧」，也可以补充每一层的用途。</div>
        {d.hasPrevious&&<button disabled={busy} onClick={cancel}>返回上次清单</button>}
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
      const [notice,notify]=state(''),[focus,restore]=state(null)
      const [outside,setOutside]=state(null),returnSpot=ref(null)
      const pane=ref(null), applied=ref(null),writing=ref(false),review=ref(null)
      const currentData=ref(null),writeError=ref('')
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
            review.current=null;notify('')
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
      async function update(method,payload,decision){
        if(writing.current||busy)return
        writing.current=true;spin(true);fail('');notify('')
        try{
          const result=await call(method,{sessionId,revision:data.revision,...payload})
          if(decision)review.current={...decision,revision:result.revision,token:result.token}
          retry(n=>n+1)
        }catch(e){
          // The host may have replaced this batch while the user had a
          // candidate selected. Reload authoritative data, never retry a write.
          writeError.current=fmt(e);retry(n=>n+1)
        }finally{writing.current=false}
      }
      const change=params=>update('sessionFilter',params)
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
        {data&&active&&<CaseBrowser key={data.token} data={data} chosen={chosen} pick={pick} focus={focus} assign={assign} busy={busy}
          excluded={excluded} preview={preview}/>}
        {data?.planning&&<Structure data={data} cancel={cancel} busy={busy}/>}
        {data?.probing&&<div className="rd-inventory"><h1>正在读取目录结构</h1><progress aria-label="正在识别目录层级"/></div>}
        {data?.reviewing&&<div className="rd-inventory" aria-live="polite"><h1>正在复查标注对应关系</h1><progress aria-label="正在复查"/></div>}
        {data?.loading&&!data.probing&&!data.reviewing&&<div className="rd-inventory" aria-live="polite"><h1>正在本机检查影像</h1>
          {progress?<><progress aria-label="正在只读盘点" value={progress.done} max={progress.total}/><p>已检查 {progress.done} / {progress.total} 组</p></>:<progress aria-label="正在只读盘点"/>}
          <p>按病例分组，逐份核对 DICOM 序列头与 NIfTI 数据。大批量影像可能需要几分钟，完成后会自动显示清单。</p>
          <div className="note">只读检查，原文件保持不变。</div></div>}
        {data?.cases&&<div className="rd-list-pane" hidden={!!active}>
          <Inventory data={data} inspectRemoved={inspectRemoved} change={change} pick={pick} busy={busy} limit={limit} more={more}/>
        </div>}
      </div>
    }

    function CaseBrowser({data,chosen,pick,preview,focus,assign,busy,excluded}){
      const r=excluded?.row||data.cases[chosen]
      const [selected,setSeries]=state(focus), [query,search]=state('')
      const linked=defaultImage(r)
      const image=r.images.find(i=>selected?.id===r.id&&i.path===selected.path)
        ||r.images.find(i=>i.path===linked)||r.images.find(i=>i.format==='NIfTI')||r.images[0]
      const dicom=r.images.filter(isDicom)
      const dicomIndex=dicom.indexOf(image)
      const bound=r.masks.filter(m=>image&&maskTarget(m)===image.path)
      const nearby=r.masks.filter(m=>!maskTarget(m)&&m.dicomFolderHint&&m.dicomFolderHint===image?.path)
      const pending=r.masks.filter(m=>r.id!=='未分组'&&!maskTarget(m)&&m.eligible?.length&&m.nonzero!==0&&!m.overLimit&&
        ['ambiguous','unmatched'].includes(m.state))
      const unbound=r.masks.filter(m=>!maskTarget(m)&&!m.dicomFolderHint&&!pending.includes(m))
      const reviewing=(selected?.id===r.id&&pending.find(m=>m.path===selected.review))||pending[0]
      const choice=selected?.id===r.id&&selected.review===reviewing?.path&&selected.candidate||''
      const trial=reviewing&&choice&&choice===image?.path?{
        path:reviewing.path,
        checked:ok=>setSeries(prev=>prev?.id===r.id&&prev.review===reviewing.path&&prev.candidate===choice&&prev.verified!==ok?
          {...prev,verified:ok}:prev)
      }:null
      const reviewPanel=reviewing&&<section className="rd-manual">
        <div className="between">
          <b>{pending.length} 份 Mask 待确认对应关系</b>
          <small>{reviewing.eligible.length} 套候选</small>
        </div>
        {pending.length>1?<select aria-label="待复核标注" value={reviewing.path} disabled={busy}
          onChange={e=>setSeries({id:r.id,path:image?.path,review:e.target.value})}>
          {pending.map(m=><option key={m.path} value={m.path}>{m.path}</option>)}
        </select>:<div className="note">{reviewing.path}</div>}
        <AssignMask mask={reviewing} paths={reviewing.eligible} choice={choice} busy={busy} assign={assign} ready={!!trial&&selected.verified===true}
          choose={path=>setSeries({id:r.id,path:path||image?.path,candidate:path,review:reviewing.path})}/>
        <p>{!choice?'选择底图后可试叠加，确认前不会更改清单。':selected.verified===false?'暂不能确认这组对应关系，请查看底图和检查原因。':
          selected.verified?'可试叠加查看位置。请核对采集来源，确认后会重查并更新会话清单。':'正在检查候选影像与标注的空间关系…'}</p>
      </section>
      const relevant=new Set([image?.path,...bound.map(m=>m.path)])
      const issues=r.issues.filter(i=>!i.file||relevant.has(i.file)||i.code==='zero_byte'||i.code==='invalid_dicom')
      const selectedMask=(selected?.id===r.id&&bound.find(m=>m.path===selected.mask))||bound[0]
      const maskPicker=image&&(!isDicom(image)||!!bound.length)&&<section className="box rd-masks"><h2>{image.modality||'当前序列'} Mask <small>{bound.length}</small></h2>
        {!bound.length&&<p className="note">当前序列没有已配对的 Mask</p>}
        {bound.map(m=><button key={m.path} title={m.path}
          aria-pressed={m===selectedMask} onClick={()=>setSeries({id:r.id,path:image.path,mask:m.path})}>
          <span>{short(m.path)}</span><small>{m.cropOffset?'疑似裁剪':maskStatus(m)}{m.labels?.length?' · 非零值 '+m.labels.slice(0,12).join('、')+(m.labels.length>12?' 等 '+m.labels.length+' 种':''):''}</small>
        </button>)}
      </section>
      const missing=data.config.required.filter(m=>!r.images.some(i=>i.format==='NIfTI'&&i.modality===m))
      const options=data.cases.map((item,i)=>({item,i})).filter(({item})=>item.id.toLowerCase().includes(query.trim().toLowerCase()))
      const first=Math.max(0,options.findIndex(o=>o.i===chosen)-100)
      const list=options.length<=500?options:options.slice(first,first+201)
      const nav=ref(null)
      effect(()=>{nav.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})},[chosen,query])
      return <div className={'rd-explorer'+(excluded?' rd-excluded':'')}>
        {!excluded&&<div className="rd-case-list" ref={nav}>
          <h2>病例 <small>{data.cases.length}</small></h2>
          <input type="search" aria-label="搜索病例" placeholder="查编号" value={query} onChange={e=>search(e.target.value)}/>
          {list.map(({item,i})=><button key={item.id} title={item.id+' · '+label(item)} aria-pressed={chosen===i} onClick={()=>pick(i)}>
            <i className={'rd-dot '+group(item)}/><span>{item.id}</span></button>)}
          {!list.length&&<p className="note">未找到编号</p>}
          {list.length<options.length&&<p className="note">输入编号查找其他病例</p>}
        </div>}
        <div className="rd-sequences">
          <h2>{dicom.length?'序列':'模态'} <small>{r.images.length}</small></h2>
          {r.images.filter(s=>!isDicom(s)).map(s=><button key={s.path} title={s.path} aria-pressed={s.path===image?.path} onClick={()=>setSeries({id:r.id,path:s.path})}>
            <strong>{s.modality||'未知'}</strong>
            <small>{short(s.path).replace(/\.nii(\.gz)?$/i,'')===s.modality?'NIfTI':short(s.path).replace(/\.nii(\.gz)?$/i,'')}</small>
            {r.masks.some(m=>m.image===s.path)&&<span>Mask</span>}
          </button>)}
          {dicom.map((s,k)=><button key={s.path} className="rd-series" title={[s.seriesDescription,s.path].filter(Boolean).join(' · ')} aria-pressed={s===image} onClick={()=>setSeries({id:r.id,path:s.path})}>
            <strong>{s.modality||'DICOM'} · 第 {k+1} 套</strong>
            {!!s.seriesDescription&&<span className="rd-series-description">{s.seriesDescription}</span>}
            <small>{s.seriesNumber?'序列 '+s.seriesNumber:'DICOM'} · {s.fileCount} 个文件</small>
            <small>{r.masks.some(m=>m.dicomImage===s.path)?'可叠加 Mask':s.previewable?'可预览':'仅序列头'}</small>
          </button>)}
          {!r.absent&&missing.map(m=><button disabled key={m}>{dicom.length?'NIfTI ':''}{m} 缺失</button>)}
          {!r.images.length&&<p className="note">{fileProblemText(r.fileProblems)?'无可读影像':'未收到影像'}</p>}
        </div>
        <div className="rd-readout" key={r.id+':'+(image?.path||'')}>
          <Detail key={JSON.stringify([image?.path,selectedMask?.path])} seriesMode={true} labelLevel={data.config.layout?.labelLevel}
            caseRow={r} reviewPanel={reviewPanel} assign={assign} busy={busy} trial={trial} excluded={excluded}
            r={{...r,issues,images:image?[image]:[],masks:selectedMask&&!trial?[selectedMask]:[]}} maskPicker={isDicom(image)&&maskPicker}
            token={data.token} manual={data.manual||{}} labelFields={data.labelFields} total={data.cases.length} at={chosen} dicomIndex={dicomIndex}
            move={delta=>pick(chosen+delta)} focusTable={()=>pick(null)} call={preview}/>
          {!isDicom(image)&&!trial&&maskPicker}
          {!!nearby.length&&<section className="box rd-unbound"><h2>本序列同目录的 Mask · {nearby.length} 份</h2>
            {nearby.map(m=><div key={m.path}><b>{short(m.path)}</b>
              <p>{m.dicomReason||'仅在相同目录下，未验证空间对应关系，不能叠加。'}</p>
              {m.labels?.length?' · 非零值 '+m.labels.slice(0,12).join('、'):''}
              {r.issues.filter(i=>i.file===m.path&&i.code!=='unmatched_mask').map((issue,i)=><p key={i}>{issue.message}</p>)}</div>)}
          </section>}
          {!!unbound.length&&<details className="box rd-unbound" open={isDicom(image)||!image}><summary>未关联到影像的 Mask · {unbound.length} 份待核</summary>
            {unbound.map(m=><div key={m.path}><b>{short(m.path)}</b> · {m.dicomReason||maskStatus(m)}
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

    function Conditions({modalities,fields,control,config}){
      const rows=['images','annotated','nonempty','aligned']
      const names={images:'有影像',annotated:'有标注',nonempty:'标注非空',aligned:'空间一致',fields:'字段已填'}
      return <details className="rd-conditions">
        <summary>研究条件</summary>
        <p>按需组合，多选取交集。要 T1、T2 影像齐全且只有 T2 需要标注，可选两项影像和一项 T2 标注。</p>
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
    function Inventory({data:d,change,pick,busy,limit,more,inspectRemoved}){
      const {config:cfg,totals:t,cases,filters,labelFields}=d
      const modalities=Object.entries(t.modalityCounts)
      const dicom=Object.entries(t.dicomModalities||{})
      const unknownDicom=t.dicomSeries-dicom.reduce((sum,[,n])=>sum+n,0)
      if(unknownDicom>0)dicom.push(['未知模态',unknownDicom])
      const problems=fileProblemText(t)
      const onlyProblems=problems&&!t.images&&!t.masks&&!t.dicomSeries
      const metrics=onlyProblems?[[d.received,'发现分组'],[d.fileCount,'扫描文件'],[zeroFiles(t),'零字节文件'],[t.invalidDicom||0,'DICOM 头异常']]:
        [[d.received,t.zeroOnlyCases?'发现分组':'实收组'],t.dicomSeries?[t.dicomSeries,'DICOM 序列（套）']:[d.fileCount,'影像及标注文件'],[t.images,'NIfTI 影像'],[t.masks,'Mask 文件']]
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
        ...(cfg.useDirectoryLabels?[['missing_directory_label','缺目录标签',d.total-d.directoryCoverage]]:[]),
        ['zero_byte','零字节文件',t.zeroByteCases],['zero_only','仅零字节',t.zeroOnlyCases],['invalid_dicom','序列头异常',t.invalidDicomCases],['dicom_inventory','有 DICOM 序列',t.dicomCases],
        ['dicom_overlay','DICOM 可叠加 Mask',t.dicomOverlayCases],['volume_limit','整卷未检查',t.overLimitCases],
        ['crop_candidate','疑似裁剪',t.cropGroups],
        ['missing_observed','缺常见序列',d.missingObserved],['duplicate_source_id','编号重复',t.duplicateGroups],
        ['invalid_image','影像异常',t.imageErrors],['grid_mismatch','网格不符',t.gridMismatch],['unmatched_mask','未配对',t.unmatchedMask]].filter(a=>a[2])
      const rules=cfg.required.length?(t.dicomSeries?'NIfTI ':'')+cfg.required.join('、')+(cfg.maskFor?' + '+cfg.maskFor+' 标注':''):'仅盘点 · 未指定必需序列'
      return <div className="rd-inventory" aria-busy={busy}>
        <header>
          <div><h1 title={cfg.title}>{cfg.title}</h1>
          <p>{cfg.source==='demo'?'合成示例':'本机只读'} · {d.expectedCount==null?'无应收名单':'应收 '+d.expectedCount+' 组'}{!!t.dicomSeries&&' · 整批 '+d.fileCount+' 个文件'}</p></div>
          <button title="仅导出当前筛选结果，含编号和相对路径" disabled={!cases.length||busy} onClick={()=>exportList(d,cfg,d.manual)}><Icon n="upload" size={14}/>导出当前</button>
        </header>
        {cfg.layout&&<div className="rd-plan-summary"><b>本次整理规则</b><span>{layoutText(cfg.layout)}</span></div>}
        <section className="box rd-overview" aria-label="整批盘点">
          <h2>整批盘点 <small>{d.total} 组</small></h2>
          <div className="rd-totals">
            {metrics.map(([v,n])=>
              <div key={n}><b>{v}</b><span>{n}</span></div>)}
          </div>
          {!!problems&&<div className="hint">
            {onlyProblems&&<strong>未检出可用的影像或标注。 </strong>}
            {!!zeroFiles(t)&&<div>零字节 {zeroFiles(t)} 个（DICOM {t.emptyDicom||0}，NIfTI {t.emptyNifti||0}），涉及 {t.zeroByteCases} 组，已排除。</div>}
            {!!t.zeroOnlyCases&&<div>其中 {t.zeroOnlyCases} 组的影像和标注文件全是零字节，已保留目录分组供核对。</div>}
            {!!t.invalidDicom&&<div>{t.invalidDicom} 个非空 DICOM 文件读头失败，未计入序列。</div>}
          </div>}
          {!!t.overLimitCases&&<div className="hint">超过单体积读取上限 · {t.overLimitImages} 份 NIfTI 影像和 {t.overLimitMasks} 份 Mask 未做整卷检查。文件完整性和整卷标签统计待核实。</div>}
          {!!t.dicomSeries&&<div className="rd-fact"><b>DICOM</b><span>
            {dicom.map(([k,v])=>k+' '+v+' 套').join('　')} · {t.dicomCases} 组 · {t.dicomFiles} 个文件
            <br/>{t.dicomPreviewableSeries||0} 套支持逐层预览 · {t.dicomOverlayMasks||0} 份 Mask 可叠加
            <br/>清点时核对序列头和空间几何，预览时按需读取像素。
          </span></div>}
          {!!t.images&&<div className="rd-fact"><b>{t.dicomSeries||!modalities.length?'NIfTI':modalities.length+' 种序列'}</b><span>{modalities.map(([k,v])=>k+' '+v+' 组').join('　')||'无已识别的 NIfTI 序列'}</span></div>}
          {cfg.useDirectoryLabels?<div className="rd-labels">
            <div className="rd-fact"><b>病例标签</b><span>来自{directoryTitle(cfg.layout?.labelLevel)} · {d.directoryCoverage} / {d.total} 组</span></div>
            <div className="rd-chips">{d.directoryOptions.map(({value,count})=>
              <button key={value} {...control('directoryLabel',value)}>{value} {count} 组</button>)}</div>
          </div>:!!t.inventoryGroups&&<div className="rd-fact"><b>目录分组</b><span>{Object.entries(t.folderCounts).map(([g,n])=>g+' '+n+' 组').join('　')}</span></div>}
          {!onlyProblems&&<div className="rd-fact"><b>Mask</b><span>{t.maskCases} 组有标注{t.images?' · '+t.usableMaskCases+' 组可叠加到 NIfTI':''} · {d.emptyMasks} 组空标注</span></div>}
          {!!t.masks&&!!t.images&&<div className="rd-fact"><b>逐份检查</b><span>{t.usableMasks} 可叠加到 NIfTI · {t.shapeFailures} 尺寸不同 · {t.coordinateFailures} 空间校验失败 · {t.unmatchedFiles} 未配对</span></div>}
          {!!t.cropCandidates&&<div className="rd-fact"><b>疑似裁剪</b><span>尺寸不同的标注中有 {t.cropCandidates} 份可定位预览，仍需复核</span></div>}
          {!!t.masks&&<div className="rd-fact"><b>Mask 值</b><span>{d.maskValues.length?d.maskValues.slice(0,12).join('、')+(d.maskValues.length>12?' 等 '+d.maskValues.length+' 种':'')+' · '+t.labelCases+' 组有前景':t.overLimitMasks?'超限部分未做整卷统计':'未检出'}</span></div>}
          <div className="rd-fact"><b>病例表</b><span>{cfg.manifest&&cfg.manifest+' · '}{labelFields.length?(d.labelCount?labelFields.map((f,j)=>f+' '+d.coverage[j]+'/'+d.labelCount).join('　')+' 已填':'未匹配到编号'):cfg.manifest?'未识别标签列，可指定列名':'未核对 · 可在对话中指定名单'}</span></div>
          {d.requirementChecks?<Checks checks={d.requirementChecks} config={cfg}/>:
            <div className="rd-rules"><Icon n="list" size={14}/>{rules}{!!cfg.required.length&&' · '+d.completeModalities+' 组必需序列齐全'}</div>}
        </section>
        {(!!modalities.length||!!labelFields.length||!!cfg.required.length)&&<section className="box rd-research">
          {!!t.masks&&!!modalities.length&&<div className="rd-pairing">
            <h2>按{t.dicomSeries?' NIfTI ':''}序列筛选配对候选</h2>
            <div className="rd-chips">{modalities.map(([m])=><button key={m} {...control('paired',m,true)}>
              {m} <b>{t.pairedCounts[m]||0}</b></button>)}</div>
            <div className="note">按钮数字按整批统计。配对要求影像与标注对应明确，标注非空且空间一致。</div>
          </div>}
          <Conditions modalities={modalities.map(([m])=>m)} fields={labelFields} control={control} config={cfg}/>
        </section>}
        {!!d.warnings.length&&<details open={!!d.reviewReset} className="hint"><summary>{d.reviewReset?'部分人工对应需要重新确认 · ':t.duplicateGroups?'发现跨目录重复编号，已分开保留 · ':''}查看 {d.warnings.length} 条盘点说明</summary>{d.warnings.map((w,i)=><div key={i}>{w}</div>)}</details>}
        {!!shortcuts.length&&<div className="rd-chips">{shortcuts.map(([key,name,n])=><button key={key} {...control(['HGG','LGG'].includes(key)?'folderGroup':'issue',key)}
          title={key==='missing_observed'?'整批覆盖至少 80% 的序列有 '+d.observed.join('、'):name}>{name} <b>{n}</b></button>)}</div>}
        <div className="tabs" aria-label="整批分组">{Object.entries(buckets).map(([k,name])=>
          <button key={k} className={k} {...control('status',k)}>{name} <b>{k==='all'?d.total:t[k]}</b></button>)}</div>
        {!!d.invalidatedFilters?.length&&<section className="hint rd-invalidated">
          <b>以下筛选条件已失效</b>
          {d.invalidatedFilters.map((item,i)=><div key={i}>{item.label} · {item.reason}</div>)}
        </section>}
        <FilterSummary data={d} busy={busy} change={change} inspectRemoved={inspectRemoved}/>
        <div className="box rd-items">
          {cases.slice(0,limit).map((r,i)=>{
            const seq=[...new Set(r.images.filter(img=>!isDicom(img)).map(img=>img.modality||'未知'))]
            const series=r.images.filter(isDicom)
            if(series.length)seq.push('DICOM '+series.length+' 套 '+[...new Set(series.map(img=>img.modality||'未知'))].join('、'))
            const errors=fileProblemText(r.fileProblems)
            const overlays=r.masks.filter(m=>m.dicomImage).length
            const mask=!r.masks.length?'无 Mask':overlays?overlays+' 份 Mask 可叠加到 DICOM':
              r.masks.find(m=>m.state!=='ok')?maskStatus(r.masks.find(m=>m.state!=='ok')):'Mask 可叠加'
            const table=r.tableLabels? r.tableLabels.every(Boolean)?'病例标签已填':'缺 '+labelFields.filter((_,j)=>!r.tableLabels[j]).join('、'):labelFields.length?'未匹配到表行':''
            const good=Object.entries(r.sequences).filter(([,v])=>v.paired).map(([m])=>m)
            const line=[r.absent?'未收到文件':seq.join(' / ')||(errors?'无可读影像':'无影像'),errors,
              !r.absent&&(r.images.length||r.masks.length)&&(good.length?'配对 '+good.join(' / '):mask),table].filter(Boolean).join(' · ')
            return <button className="rd-case" key={r.id} onClick={()=>pick(i)} disabled={busy}>
              <span><strong title={r.id}>{r.id}</strong><small title={line}>{line}</small></span>
              {r.directoryLabel&&<span className="rd-class" title={'病例标签 · '+r.directoryLabel}>{r.directoryLabel}</span>}
              <span className={'tag '+group(r)}>{label(r)}</span><Icon n="next" size={14}/>
            </button>
          })}
          {!cases.length&&<div className="empty">{d.total?'没有符合条件的记录':'未找到可分组的资料'}{filters.length>0&&<p><button disabled={busy} onClick={()=>change({action:'clear'})}>显示全部</button></p>}</div>}
          {cases.length>limit&&<button className="rd-more" onClick={()=>more(limit+80)}>显示更多</button>}
        </div>
        <div className="note">按编号分组，未核实患者身份。{d.expectedCount==null?'没有应收名单，无法判断是否整例未收。':''}标签值与表格填写情况均需核实含义。</div>
      </div>
    }
