    const formatTime=value=>new Date(value).toLocaleString('zh-CN',{hour12:false})
    function datasetDownload(m){
      const link=document.createElement('a')
      link.download=(m.tasks?'segmentation-':'dataset-')+m.datasetId.slice(0,8)+'-v'+m.datasetVersion+'-'+m.id.slice(0,8)+'.json'
      link.href=URL.createObjectURL(new Blob([JSON.stringify(m,null,2)],{type:'application/json'}))
      document.body.append(link);link.click();link.remove()
      setTimeout(()=>URL.revokeObjectURL(link.href),30000)
    }
    function DatasetLibrary({sessionId,call,open,busy}){
      const [rows,load]=state(null),[error,fail]=state(''),[q,search]=state('')
      effect(()=>{
        let active=true
        call('sessionDataset',{sessionId,action:'list'}).then(list=>{if(active)load(list)}).catch(e=>{if(active)fail(fmt(e))})
        return ()=>{active=false}
      },[sessionId])
      const filtered=rows?.filter(r=>r.name.toLowerCase().includes(q.trim().toLowerCase()))
      return <section className="rd-manage" aria-label="本机数据集库">
        <div className="between"><h2>本机数据集库</h2><span className="note">按最近更新排序</span></div>
        {error&&<div role="alert" className="error">{error}</div>}
        {!rows&&!error&&<p className="note">正在读取本机索引…</p>}
        {rows?.length>5&&<input type="search" placeholder="查找数据集" value={q} onChange={e=>search(e.target.value)}/>}
        {filtered?.map(r=><button className="rd-library-row" key={r.id} onClick={()=>open(r.id)} disabled={busy}>
          <Icon n="stack" size={20}/><span><b>{r.name}</b><small>{r.total} 组 · 版本 {r.version} · {formatTime(r.updatedAt)}</small></span><Icon n="next" size={14}/>
        </button>)}
        {rows&&!filtered.length&&<div className="note">{q?'没有匹配的数据集。':'还没有已保存的数据集。在对话中给出影像目录，盘点后点「保存数据集」。'}</div>}
      </section>
    }
    function LibraryStart({call,sessionId}){
      const [error,fail]=state(''),[busy,setBusy]=state(false)
      async function open(id){
        setBusy(true);fail('')
        try{await call('sessionDataset',{sessionId,action:'open',id})}catch(e){fail(fmt(e))}finally{setBusy(false)}
      }
      return <div className="rd-root rd-report"><style>{css}</style><div className="rd-inventory">
        {error&&<div className="error" role="alert">{error}</div>}
        <DatasetLibrary call={call} sessionId={sessionId} open={open} busy={busy}/>
      </div></div>
    }
    function NamedAction({label,initial='',submit,busy}){
      const [name,type]=state(initial)
      return <form className="row" onSubmit={e=>{e.preventDefault();if(!busy&&name.trim())submit(name.trim())}}>
        <input aria-label={label+'名称'} placeholder={label+'名称'} value={name} maxLength={96}
          onChange={e=>type(e.target.value)} disabled={busy} required/>
        <button type="submit" className="accent" disabled={busy||!name.trim()}>{label}</button>
      </form>
    }
    function StagedChanges({plan,busy,run}){
      const [limit,show]=state(30)
      const labels={added:'新增',modified:'内容变化',removed:'移除',touched:'时间或位置变化',reclassified:'重新归类',
        duplicate:'重复',conflict:'同名冲突',result:'待登记结果',table:'表格'}
      return <section className="box rd-manage rd-delta" aria-label="待应用变化">
        <h2>比较结果 · 尚未应用</h2>
        <div className="rd-diff"><span>病例 <b>{plan.before.total} → {plan.after.total}</b></span>
          <span>当前候选 <b>{plan.before.shown} → {plan.after.shown}</b></span></div>
        <p>新增 {plan.added} 份，修改 {plan.modified} 份，移除 {plan.removed} 份。其中重复 {plan.duplicates} 份，同名冲突 {plan.conflicts} 份。</p>
        {!!plan.resetClinical&&<p className="hint">{plan.resetClinical} 组原始标签或影像已变动，应用后将停用对应的人工修改，请重新核对。</p>}
        {!!plan.resetReviews&&<p>有 {plan.resetReviews} 组需要重新核阅。</p>}
        {plan.cohorts.map(c=><div key={c.name} className="between"><span>{c.name}</span>
          <b>{c.blocked?'条件待核':c.before+' → '+c.after+' 组'}</b></div>)}
        {!!plan.results&&<p className="hint">新增 {plan.results} 份外部结果，登记后需复核。原标注保留。</p>}
        {!!plan.resetResults&&<p className="hint">有 {plan.resetResults} 项外部结果的复核记录将失效，请核对原件和处理结果。</p>}
        {!!plan.resetDecisions&&<p className="hint">来源变化后有 {plan.resetDecisions} 项人工对应需要重新确认。</p>}
        {!!plan.entries.length?<details><summary>查看 {plan.entries.length} 处变化</summary>
          {!!plan.newCases.length&&<p>新收到 {plan.newCases.join('、')}</p>}
          {!!plan.lostCases.length&&<p>不再检出 {plan.lostCases.join('、')}</p>}
          {[[plan.labelChanges,'表格取值有变化'],[plan.completed,'新增可用底图或配对'],[plan.joined,'进入当前队列'],[plan.left,'离开当前队列']].map(([ids,label])=>
            !!ids?.length&&<p key={label}>{label} {ids.slice(0,20).join('、')}{ids.length>20&&' 等 '+ids.length+' 组'}</p>)}
          <div className="rd-file-diff">{plan.entries.slice(0,limit).map(e=><div key={e.key}>
            <span>{labels[e.kind]} {labels[e.status]||''}</span> {e.path}</div>)}
            {limit<plan.entries.length&&<button onClick={()=>show(limit+60)}>显示更多</button>}</div>
        </details>:<p className="note">已登记的文件没有变化。</p>}
        <div className="row"><button className="accent" disabled={busy||!plan.entries.length}
          onClick={()=>run('apply',{changeId:plan.id})}>{plan.kind==='result'?'登记结果':'应用更新'}</button>
          <button disabled={busy} onClick={()=>run('discard')}>取消比较</button></div>
      </section>
    }
    const eventNames={clinical:'病例核阅',create:'保存数据集',correction:'修正整理规则',cohort:'保存研究队列',update:'更新来源',
      register:'登记处理结果',resultDecision:'复核处理结果',pair:'人工配对',resolve:'保留原件',snapshot:'固定快照'}
    function SourcePanel({dataset:d,busy,call,run,read}){
      const [kind,choose]=state(''),[picker,setPicker]=state(false),[method,tool]=state(''),[version,type]=state('')
      const [records,setRecords]=state(null),[error,fail]=state('')
      async function history(){
        try{setRecords(await read('history'))}catch(e){fail(fmt(e))}
      }
      function add(input) {
        setPicker(false)
        return run('stage',{...input,kind,...(kind==='result'?{method:method.trim()||undefined,modelVersion:version.trim()||undefined}:{})})
      }
      return <>
        {d.pending?<StagedChanges plan={d.pending} run={run} busy={busy}/>:<>
          <section className="box rd-manage">
            <h2>来源与补交</h2>
            {d.sources.map(s=><div className="rd-source-line" key={s.id}><Icon n="folder"/>
              <span>{s.title}<small>{s.kind==='base'?'首次交付':s.kind==='delivery'?'补交资料':s.method+' · '+s.modelVersion} · {formatTime(s.addedAt)}</small></span>
            </div>)}
            <div className="row"><button onClick={()=>run('stage')} disabled={busy}><Icon n="reload" size={14}/>检查更新</button>
              <button onClick={()=>{choose('delivery');setPicker(true)}} disabled={busy}>补交目录</button>
              <button onClick={()=>choose('result')} disabled={busy}>外部处理结果</button></div>
            {kind==='result'&&<div className="rd-result-source">
              <input aria-label="处理工具" placeholder="处理工具或算法（可选）" value={method} onChange={e=>tool(e.target.value)}/>
              <input aria-label="处理版本" placeholder="版本（可选）" value={version} onChange={e=>type(e.target.value)}/>
              <button className="accent" disabled={busy} onClick={()=>setPicker(true)}>选择结果目录</button>
            </div>}
            <p className="note">可直接在对话中给出补交路径。先比较变化，确认后再更新索引。</p>
            {picker&&<DirectoryPicker busy={busy} delivery call={call} close={()=>setPicker(false)} submit={add}/>}
          </section>
          {!!d.conflicts.length&&<section className="box rd-manage">
            <h2>同名内容冲突 · {d.conflicts.length}</h2>
            <p>这些版本未合入实验候选。可保留原件，或核对补交目录后重新比较。</p>
            {d.conflicts.map(f=><div className="between" key={f.conflictId}>
              <span>{f.path}</span><button disabled={busy} onClick={()=>run('keepOriginal',{conflictId:f.conflictId})}>保留原件</button>
            </div>)}
          </section>}
        </>}
        <section className="box rd-manage">
          <div className="between"><h2>数据集记录</h2><button onClick={history} disabled={busy}>查看历史</button></div>
          <p>重复文件 {d.duplicateFiles} 份 · 待核冲突 {d.conflictFiles} 份</p>
          {d.lastChange&&<p>最近更新后实收 {d.lastChange.after.received} 组，复用 {d.lastChange.reused} 组原检查结果。</p>}
          {error&&<p className="error">{error}</p>}
          {records?.map(r=><details key={r.version}><summary>版本 {r.version} · {eventNames[r.event]} · {formatTime(r.createdAt)}</summary>
            {r.detail?.entries?.slice(0,50).map(e=><div key={e.key}>{e.path}</div>)}
            {r.event==='clinical'?<ClinicalEvent item={r.detail}/>:
              r.detail?.name||r.detail?.mask||r.detail?.image||(!r.detail?.entries&&'本机索引已更新')}
          </details>)}
        </section>
      </>
    }
    function StudiesPanel({data,busy,reading,run,read}){
      const d=data.dataset
      const [message,setMessage]=state('')
      async function act(action,id) {
        try {
          const r=await read(action,{id})
          if(action==='snapshot'){datasetDownload(r);setMessage('已发起 JSON 清单下载。')}
          else setMessage('一致 '+r.unchanged+' 份 · 内容变化 '+r.modified+' 份 · 不可访问 '+r.unavailable+' 份')
        }catch(e){setMessage(fmt(e))}
      }
      return <>
        <section className="box rd-manage"><h2>动态研究队列</h2>
          <p>当前 {data.cases.length} 组 · {data.steps.map(s=>s.label).join(' + ')||'未筛选'}</p>
          {!!data.labelFields.length&&<LabelExport key={data.revision} read={read} busy={busy||!data.cases.length}/>}
          {data.filters.length?<NamedAction label="保存队列" busy={busy} submit={name=>run('saveCohort',{name})}/>:
            <p className="note">先在概览或对话中筛选，保存后会随数据和复核决定更新。</p>}
          {d.cohorts.map(c=><div className="between rd-study" key={c.id}><span><b>{c.name} · {c.blocked?'条件待核':c.shown+' 组'}</b>
            <small>{c.steps.join(' + ')||'部分条件已失效，请核对检查要求。'}</small></span>
            <button disabled={busy||c.blocked} onClick={()=>run('useCohort',{id:c.id})}>使用队列</button></div>)}
        </section>
        <SegmentationPanel key={d.segmentation?.id||data.revision} data={data} read={read} run={run}
          busy={busy||reading||!!d.pending?.entries.length}/>
        <section className="box rd-manage"><h2>实验快照</h2>
          <p>固定当前 {data.cases.length} 组的文件引用、条件和指纹。不会复制影像，源文件可能后续变化。</p>
          <NamedAction label="固定快照" busy={busy||!data.cases.length} initial={'快照 '+(d.snapshots.length+1)}
            key={d.snapshots.length} submit={name=>run('freeze',{name})}/>
          {message&&<div role="status" className="rd-note-success">{message}</div>}
          {d.snapshots.slice().reverse().map(s=><div className="rd-study between" key={s.id}><span><b>{s.name} · {s.caseCount} 组</b>
            <small>数据集版本 {s.datasetVersion} · {formatTime(s.createdAt)}</small></span>
            <div className="row"><button disabled={reading} onClick={()=>act('verify',s.id)}>校验</button>
              <button onClick={()=>act('snapshot',s.id)} disabled={reading}><Icon n="upload" size={13}/>下载 JSON</button></div>
          </div>)}
          {!!d.snapshots.length&&<p className="note">清单含本机路径、病例编号和已关联的研究字段，分享前请核对。</p>}
        </section>
      </>
    }
    function CaseOrigins({data,row,image,mask,inspect}) {
      if(!data.dataset)return null
      const label=id=>data.dataset.sources.find(s=>s.id===id)?.title||'未知来源'
      const display=item=>item?label(item.source)+' / '+item.path:''
      return <details className="box rd-unbound rd-origins" open={!!row.results?.length}>
        <summary>病例来源与处理记录</summary>
        {image?.origin&&<p>影像　{display(image.origin)}</p>}
        {image?.sliceSources&&<p>切片来自　{image.sliceSources.map(label).join('、')}</p>}
        {mask?.origin&&<p>标注　{display(mask.origin)}</p>}
        {row.tableSources?.map(t=><p key={t.source+t.path}>病例表　{display(t)}</p>)}
        {!!row.repeatedFiles&&<p>有 {row.repeatedFiles} 份重复交付，已保留原件。</p>}
        {!!row.sameContent&&<p>有 {row.sameContent} 份文件与其他位置内容相同，已分开保留。</p>}
        {row.results?.map(r=><div key={r.id}>
          <p>{label(r.source)} / {r.originalPath}　{r.method} · {r.modelVersion}</p>
          <button onClick={()=>inspect(r.id)}>{resultState[r.state]} · 查看结果</button>
        </div>)}
      </details>
    }
    const resultState={pending:'待复核',approved:'已确认',rejected:'不采用',empty:'无前景',invalid:'无法读取',unmatched:'待核对来源'}
    function ResultRow({layer:l,data,busy,run,preview}){
      const [index,select]=state(Math.max(0,l.candidates.findIndex(item=>item.image===l.image))),[checked,check]=state(false)
      const c=l.candidates[index],done=['approved','rejected'].includes(l.state)
      const decide=decision=>run('reviewResult',{decision,image:c?.image,resultId:l.id})
      return <section className="rd-manage box rd-layer">
        <div className="between"><h2>{l.caseId||'未匹配病例'}</h2><b>{resultState[l.state]}</b></div>
        <div>{l.originalPath}<small>{l.method} · {l.modelVersion} · {formatTime(l.createdAt)}</small></div>
        <AnnotationNames layer={l}/>
        {l.taskId&&<p className="note">输入来自版本 {l.taskVersion} · 任务 {l.taskId.slice(0,8)}</p>}
        {l.reason&&<p className="hint">{l.reason}</p>}
        {l.needsRecheck&&<p className="hint">来源已变化，上次对应关系不再生效。</p>}
        {l.secondary&&<p className="note">已保留为独立版本。原标注仍是当前配对。</p>}
        {c&&<>
          {l.candidates.length>1?<select aria-label="外部结果候选影像" value={index} disabled={busy||done} onChange={e=>{check(false);select(Number(e.target.value))}}>
            {l.candidates.map((item,n)=><option value={n} key={item.image}>{item.image}</option>)}
          </select>:<p className="note">对应影像　{c.image}</p>}
          <SliceViewer key={data.token+c.image} base={c.base} id={l.caseId} token={data.token}
            mask={l.path} call={(_,p)=>preview({...p,resultId:l.id})} onOverlay={()=>check(true)}
            heading={<b>{c.base.modality||c.base.format} · 外部结果</b>} candidate={!done}/>
          <p className="note">标签值 {l.labels.slice(0,10).join('、')} · {l.nonzero} 个前景体素</p>
        </>}
        <div className="row">
          {done?<button disabled={busy} onClick={()=>decide('undo')}>撤销决定</button>:<>
            {c&&<button className="accent" disabled={busy||!checked} onClick={()=>decide('approve')}>确认此结果</button>}
            <button disabled={busy} onClick={()=>decide('reject')}>不采用</button>
          </>}
        </div>
      </section>
    }
    function ResultPanel({data,busy,run,preview,targetResult}){
      const d=data.dataset
      const [id,choose]=state(targetResult),[q,type]=state('')
      const rows=d.layers.filter(l=>[l.caseId,l.originalPath,l.method,namedValues(l)].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
      const target=rows.find(l=>l.id===id)||rows.find(l=>l.state==='pending')||rows[0]
      return <>
        <section className="box rd-manage">
          <h2>外部结果 · {d.layers.length} 份</h2>
          <p>已确认 {d.approvedResults} 份 · 待复核或核对来源 {d.pendingResults} 份。查看整批结果不会修改当前条件。</p>
          {!d.layers.length?<p className="note">从「更新」登记外部工具输出的 NIfTI 标注。</p>:<>
            {d.layers.length>6&&<input type="search" value={q} onChange={e=>type(e.target.value)} placeholder="查病例、文件或算法"/>}
            {target?<select aria-label="选择外部结果" value={target.id} onChange={e=>choose(e.target.value)}>
              {rows.map(l=><option key={l.id} value={l.id}>{resultState[l.state]} · {l.originalPath}</option>)}
            </select>:<p>没有匹配的结果</p>}
          </>}
        </section>
        {target&&<ResultRow key={target.id+data.token} layer={target} data={data} busy={busy} run={run} preview={preview}/>}
      </>
    }
    function DatasetTools({data,busy,call,sessionId,read,run,mode,view,preview,targetResult}){
      const d=data.dataset
      const tabs=[['overview','概览'],['cases','病例 '+data.cases.length],
        ...(d?[['studies','队列'],['results','结果'+(d.pendingResults?' '+d.pendingResults:'')],['changes','更新']]:[])]
      return <>
        <nav aria-label="数据集视图" className="rd-views">
          {tabs.map(([id,label])=><button key={id} disabled={busy} aria-pressed={mode===id} onClick={()=>view(id)}>{label}</button>)}
          {!d&&<button className="rd-save" disabled={busy} aria-pressed={mode==='save'} onClick={()=>view('save')}>保存数据集</button>}
        </nav>
        {d?.stale&&<div className="hint">来源已变动，当前展示上次保存的清单。请在「更新」中比较并应用变化。</div>}
        {d?.outdated&&<div className="hint">其他会话已更新此数据集。 <button disabled={busy} onClick={()=>run('open',{id:d.id})}>重开最新版本</button></div>}
        {d?.pending?.entries.length>0&&mode!=='changes'&&<div className="rd-next">有尚未应用的来源变化。<button onClick={()=>view('changes')}>查看比较</button></div>}
        {mode==='library'&&<DatasetLibrary call={call} sessionId={sessionId} busy={busy} open={id=>run('open',{id})}/>}
        {mode==='save'&&!d&&<section className="box rd-manage">
          <h2>保存到本机数据集库</h2>
          <p>保存整批 {data.total} 组的索引、来源与人工决定。影像留在原目录，可在其他会话继续使用。</p>
          <NamedAction label="确认保存" initial={data.config.title} busy={busy} submit={name=>run('save',{name})}/>
        </section>}
        {mode==='changes'&&d&&<SourcePanel key={data.token} dataset={d} call={call} read={read} run={run} busy={busy||d.outdated}/>}
        {mode==='studies'&&d&&<StudiesPanel data={data} reading={busy} busy={busy||d.stale||d.outdated} run={run} read={read}/>}
        {mode==='results'&&d&&<ResultPanel data={data} targetResult={targetResult} busy={busy||d.stale||d.outdated} run={run} preview={preview}/>}
      </>
    }
