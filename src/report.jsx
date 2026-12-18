    const buckets={all:'全部',pass:'未见异常',miss:'有缺项',review:'待复核'}
    Object.assign(title,{complete_modalities:'必需序列均有',mask_foreground:'Mask 有前景',usable_mask:'有可叠加标注'})
    function filterLabel(f){
      return [f.status && f.status!=='all' && buckets[f.status],
        f.modality ? '未检出 '+f.modality : title[f.issue], f.query && '编号含 '+f.query].filter(Boolean).join(' · ')
    }

    function Report({sessionId,revision,call}){
      const [data,save]=state(null),[err,fail]=state(''),[chosen,select]=state(null)
      const [busy,spin]=state(false),[reload,retry]=state(0),[limit,more]=state(80)
      const pane=ref(null)
      effect(()=>{
        let current=true
        fail('');select(null);spin(true);more(80)
        call('sessionReport',{sessionId}).then(d=>{
          if(current){save(d);pane.current?.scrollTo(0,0)}
        }).catch(e=>{if(current){save(null);fail(fmt(e))}}).finally(()=>{if(current)spin(false)})
        return ()=>{current=false}
      },[sessionId,revision,reload])
      async function change(status){
        spin(true);fail('')
        try{
          await call('sessionFilter',{sessionId,revision:data.revision,status})
          retry(n=>n+1)
        }catch(e){fail(fmt(e));spin(false)}
      }
      function pick(i){select(i);pane.current?.scrollTo(0,0)}
      const active=data?.cases[chosen]
      return <div className="rd-root rd-report" ref={pane}>
        <style>{css}</style>
        {err&&<div className="error" role="alert">{err} <button onClick={()=>retry(n=>n+1)}>重试</button></div>}
        {!data&&!err&&<p className="empty">正在读取本次清单…</p>}
        {data&&active&&<CaseBrowser data={data} chosen={chosen} pick={pick}
          preview={(_,p)=>call('sessionPreview',{sessionId,...p})}/>}
        {data&&!active&&<Inventory data={data} change={change} pick={pick} busy={busy} limit={limit} more={more}/>}
      </div>
    }

    function CaseBrowser({data,chosen,pick,preview}){
      const r=data.cases[chosen]
      const [selected,setSeries]=state(null), [query,search]=state('')
      const linked=r.masks.find(m=>m.image)?.image
      const image=r.images.find(i=>selected?.id===r.id&&i.path===selected.path)
        ||r.images.find(i=>i.path===linked)||r.images.find(i=>i.format==='NIfTI')||r.images[0]
      const bound=r.masks.filter(m=>m.image&&m.image===image?.path)
      const selectedMask=selected?.id===r.id&&bound.find(m=>m.path===selected.mask)
      if(selectedMask)bound.unshift(...bound.splice(bound.indexOf(selectedMask),1))
      const missing=data.config.required.filter(m=>!r.images.some(i=>i.format==='NIfTI'&&i.modality===m))
      const options=data.cases.map((item,i)=>({item,i})).filter(({item})=>item.id.toLowerCase().includes(query.trim().toLowerCase()))
      const first=Math.max(0,options.findIndex(o=>o.i===chosen)-100)
      const list=options.slice(first,first+201)
      const nav=ref(null)
      effect(()=>{nav.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})},[chosen,query])
      return <div className="rd-explorer">
        <div className="rd-case-list" ref={nav}>
          <h2>病例 <small>{data.cases.length}</small></h2>
          <input type="search" aria-label="搜索病例" placeholder="查编号" value={query} onChange={e=>search(e.target.value)}/>
          {list.map(({item,i})=><button key={item.id} title={item.id+' · '+label(item)} aria-pressed={chosen===i} onClick={()=>pick(i)}>
            <i className={'rd-dot '+group(item)}/><span>{item.id}</span></button>)}
          {!list.length&&<p className="note">未找到编号</p>}
          {list.length<options.length&&<p className="note">输入编号查找其他病例</p>}
        </div>
        <div className="rd-sequences">
          <h2>模态 <small>{r.images.length}</small></h2>
          {r.images.map(s=><button key={s.path} title={s.path} aria-pressed={s.path===image?.path} onClick={()=>setSeries({id:r.id,path:s.path})}>
            <strong>{s.modality||'未知'}</strong>
            <small>{s.format==='DICOM'?s.fileCount+' 个文件':short(s.path).replace(/\.nii(\.gz)?$/i,'')===s.modality?'NIfTI':short(s.path).replace(/\.nii(\.gz)?$/i,'')}</small>
            {r.masks.some(m=>m.image===s.path)&&<span>Mask</span>}
          </button>)}
          {!r.absent&&missing.map(m=><button disabled key={m}>{m} 缺失</button>)}
          {!r.images.length&&<p className="note">未收到影像</p>}
        </div>
        <div className="rd-readout" key={r.id+':'+(image?.path||'')}>
          <Detail key={JSON.stringify([image?.path,selectedMask?.path])} seriesMode={true} r={{...r,images:image?[image]:[],masks:bound}}
            token={data.token} manual={{}} labelFields={data.labelFields} total={data.cases.length} at={chosen}
            move={delta=>pick(chosen+delta)} focusTable={()=>pick(null)} call={preview}/>
          <section className="box rd-masks"><h2>病例 Mask <small>{r.masks.length}</small></h2>
            {!r.masks.length&&<p className="note">本组未检出 Mask 文件</p>}
            {r.masks.map(m=><button key={m.path} disabled={!m.image} title={m.path}
              aria-pressed={m===bound[0]} onClick={()=>setSeries({id:r.id,path:m.image,mask:m.path})}>
              <span>{short(m.path)}</span><small>{caption[m.state]}{m.labels?.length?' · 非零值 '+m.labels.slice(0,12).join('、')+(m.labels.length>12?' 等 '+m.labels.length+' 种':''):''}</small>
            </button>)}
          </section>
        </div>
      </div>
    }

    function Inventory({data:d,change,pick,busy,limit,more}){
      const {config:cfg,totals:t,cases,filters,labelFields}=d
      const modalities=Object.entries(t.modalityCounts)
      const active=filters.length===0?'all':filters.length===1&&!filters[0].query&&!filters[0].issue?filters[0].status:null
      const rules=cfg.required.length?cfg.required.join('、')+(cfg.maskFor?' + '+cfg.maskFor+' 标注':''):'仅盘点 · 未指定必需序列'
      return <div className="rd-inventory" aria-busy={busy}>
        <header>
          <div><h1 title={cfg.title}>{cfg.title}</h1>
          <p>{cfg.source==='demo'?'合成示例':'本机只读'} · {d.expectedCount==null?'无应收名单':'应收 '+d.expectedCount+' 组'}</p></div>
          <button title="仅导出当前筛选结果" disabled={!cases.length||busy} onClick={()=>exportList(d,cfg,{})}><Icon n="upload" size={14}/>导出当前</button>
        </header>
        <section className="box rd-overview" aria-label="整批盘点">
          <div className="rd-totals">
            {[[d.received,'实收组'],[d.fileCount,'影像及标注文件'],[t.images,'NIfTI 影像'],[t.masks,'Mask 文件']].map(([v,n])=>
              <div key={n}><b>{v}</b><span>{n}</span></div>)}
          </div>
          <div className="rd-fact"><b>{modalities.length} 种序列</b><span>{modalities.map(([k,v])=>k+' '+v+' 组').join('　')||'无已识别的 NIfTI 序列'}{d.dicomSeries>0&&'　DICOM '+d.dicomSeries+' 套 '+d.dicomTypes.join('、')}</span></div>
          <div className="rd-fact"><b>Mask</b><span>{t.maskCases} 组有标注 · {t.usableMaskCases} 组可叠加 · {d.emptyMasks} 组空标注</span></div>
          <div className="rd-fact"><b>非零标签</b><span>{d.maskValues.length?d.maskValues.slice(0,12).join('、')+(d.maskValues.length>12?' 等 '+d.maskValues.length+' 种':'')+' · '+t.labelCases+' 组有前景':'未检出'}</span></div>
          <div className="rd-fact"><b>病例表</b><span>{cfg.manifest&&cfg.manifest+' · '}{labelFields.length?(d.labelCount?labelFields.map((f,j)=>f+' '+d.coverage[j]+'/'+d.labelCount).join('　')+' 已填':'未匹配到编号'):cfg.manifest?'未识别标签列，可指定列名':'未核对 · 可在对话中指定名单'}</span></div>
          <div className="rd-rules"><Icon n="list" size={14}/>{rules}{!!cfg.required.length&&' · '+d.completeModalities+' 组必需序列齐全'}</div>
        </section>
        {!!d.warnings.length&&<div className="hint">{d.warnings.join(' ')}</div>}
        <div className="tabs" aria-label="整批分组">{Object.entries(buckets).map(([k,name])=>
          <button key={k} className={k} disabled={busy} aria-pressed={k===active} onClick={()=>change(k)}>{name} <b>{k==='all'?d.total:t[k]}</b></button>)}</div>
        <div className="between rd-filter"><strong>当前 {cases.length} / {d.total} 组</strong><span>{filters.map(filterLabel).join(' + ')||'点击编号查看影像'}</span></div>
        <div className="box rd-items">
          {cases.slice(0,limit).map((r,i)=>{
            const seq=[...new Set(r.images.map(img=>img.modality||'未知'))]
            const mask=!r.masks.length?'无 Mask':r.masks.find(m=>m.state!=='ok')?
              caption[r.masks.find(m=>m.state!=='ok').state]:'Mask 可叠加'
            const table=r.tableLabels? r.tableLabels.every(Boolean)?'病例标签已填':'缺 '+labelFields.filter((_,j)=>!r.tableLabels[j]).join('、'):labelFields.length?'未匹配到表行':''
            const line=[r.absent?'未收到文件':seq.join(' / ')||'无影像',!r.absent&&mask,table].filter(Boolean).join(' · ')
            return <button className="rd-case" key={r.id} onClick={()=>pick(i)} disabled={busy}>
              <span><strong title={r.id}>{r.id}</strong><small title={line}>{line}</small></span>
              <span className={'tag '+group(r)}>{label(r)}</span><Icon n="next" size={14}/>
            </button>
          })}
          {!cases.length&&<div className="empty">{d.total?'没有符合条件的记录':'未找到可分组的资料'}{filters.length>0&&<p><button onClick={()=>change('all')}>显示全部</button></p>}</div>}
          {cases.length>limit&&<button className="rd-more" onClick={()=>more(limit+80)}>显示更多</button>}
        </div>
        <div className="note">按编号分组，未核实患者身份。{d.expectedCount==null?'没有应收名单，无法判断是否整例未收。':''}标签值与表格填写情况均需核实含义。</div>
      </div>
    }
