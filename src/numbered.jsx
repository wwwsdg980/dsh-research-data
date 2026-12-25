    // Project the current report into local, per-layer navigation. A unique
    // directory match can identify a CT to inspect, never an overlay grant.
    const parentOf=path=>path.slice(0,path.lastIndexOf('/')+1)
    const seriesBeside=(r,m)=>r.images.filter(i=>isDicom(i)&&parentOf(i.path)===parentOf(m.path))
    function blockedLayerReason(r,m,local=seriesBeside(r,m)){
      if(m.image)return maskStatus(m)
      if(m.dicomReason)return m.dicomReason.replace(/[。.]$/,'')
      if(m.state==='empty')return '标注没有前景'
      if(m.state==='invalid')return '标注读取或标签检查未通过'
      if(m.overLimit)return '标注超过读取上限'
      if(r.identityConflict||r.sourceConflict)return '患者或来源归属冲突'
      if(!local.length)return '同目录没有可核对的 DICOM 序列'
      if(local.length>1)return '同目录有多套序列，标注归属待核'
      const [i]=local
      if(i.unreadableMembers)return '同目录序列含空文件或不可读切片'
      if(i.unavailableCount)return '同目录序列有像素不完整的切片'
      if(i.previewIssue)return '同目录序列 · '+i.previewIssue.replace(/[。.]$/,'')
      if(i.seriesConflict||i.phaseConflict||m.phaseConflict)return '序列信息或期相有冲突'
      return '原序列或标注归属未核实'
    }
    function numberedLayer(r,m){
      const target=m.dicomTrial||m.dicomImage||(m.state==='ok'&&m.image)
      const local=seriesBeside(r,m)
      const base=target?r.images.find(i=>i.path===target):
        !r.identityConflict&&!r.sourceConflict&&local.length===1?local[0]:null
      const kind=m.dicomTrial?'trial':target?'overlay':'blocked'
      const name=m.annotationName||short(m.originalPath||m.path)
      const number=base&&r.images.filter(isDicom).indexOf(base)+1
      const series=!base?'序列待核':number?(base.modality||'DICOM')+' · 第 '+number+' 套':base.modality||base.format
      const reason=target?'':blockedLayerReason(r,m,local)
      const coverage=m.partialReview
      const status=kind==='blocked'?reason:maskStatus(m)+(coverage?' · 可核 '+coverage.visible+' / '+coverage.total+' 层':'')
      const seriesHint=number?[dicomName(base,number-1),base.seriesDescription,phaseTitle(base)].filter(Boolean).join(' · '):''
      return {kind,name,series,seriesHint,reason,status,
        focus:{id:r.id,path:base?.path,mask:m.path,blocked:!target}}
    }
    function groupNumbered(rows){
      const groups=new Map()
      for(const [index,r] of rows.entries()){
        const seen=new Set()
        for(const m of r.masks){
          if(!m.roiCode)continue
          const code=m.roiCode.toUpperCase()
          const g=groups.get(code)||{groups:0,all:[],trial:[],partial:[],hidden:[],overlay:[],blocked:[],reasons:new Map()}
          if(!seen.has(code)){g.groups++;seen.add(code)}
          const entry={row:r,index,...numberedLayer(r,m)}
          g.all.push(entry)
          g[entry.kind].push(entry)
          if(m.dicomTrial&&m.partialReview){
            g.partial.push(entry)
            if(m.partialReview.visible<m.partialReview.total)g.hidden.push(entry)
          }
          if(entry.reason){
            const bucket=g.reasons.get(entry.reason)||[]
            bucket.push(entry)
            g.reasons.set(entry.reason,bucket)
          }
          groups.set(code,g)
        }
      }
      return groups
    }
    function LayerMatches({entries,code,busy,pick}){
      const [query,search]=state(''),[limit,more]=state(30)
      const term=query.trim().toLowerCase()
      const matches=term?entries.filter(({row,name,series,seriesHint,focus})=>matchesId(row,query)||
        [name,series,seriesHint,short(focus.mask)].some(s=>s.toLowerCase().includes(term))):entries
      return <div className="rd-layer-matches">
        <div className="rd-layer-tools">
          <input type="search" aria-label={'查找 '+code+' 标注明细'} placeholder="查病例、序列或标注名"
            value={query} onChange={e=>{search(e.target.value);more(30)}}/>
          <span>{matches.length} / {entries.length} 份</span>
        </div>
        <div className="rd-layer-hits">
          {matches.slice(0,limit).map(({row,index,name,focus,series,seriesHint,kind,status})=>
            <button key={JSON.stringify([row.id,focus.mask])} className="rd-layer-hit" disabled={busy} title={focus.mask}
              onClick={e=>pick(index,focus,e.currentTarget)}>
              <span><b>{name}</b><small title={seriesHint}>{kind==='blocked'&&focus.path?'同目录 · ':''}{series}</small></span>
              <span><small title={row.id}>{patientId(row)||row.id}</small><small>{status}</small></span>
              <Icon n="next" size={14}/>
            </button>)}
          {!matches.length&&<p>当前明细没有匹配项，清单未变。</p>}
          {matches.length>limit&&<button onClick={()=>more(n=>n+30)}>查看更多标注</button>}
        </div>
      </div>
    }
    function NumberedGroup({code,group:g,busy,pick}){
      const [which,choose]=state('')
      const entries=g.reasons.get(which)||g[which]
      const toggle=key=>()=>choose(which===key?'':key)
      const part=(key,label)=>g[key].length?
        <button className="rd-count-link" aria-pressed={which===key} onClick={toggle(key)}
          aria-label={code+' '+label+' '+g[key].length+' 份'}>{label} {g[key].length} 份</button>:
        <span>{label} 0 份</span>
      return <div>
        <b>{code} · {g.groups} 组 · {g.all.length} 份</b>
        <p>{part('overlay','可叠加')} · {part('trial','试叠加')} · {part('blocked','暂不能叠加')}</p>
        {!!g.partial.length&&<p>试叠加中，{part('partial','序列不完整')}，{part('hidden','仍有前景层不可见')}</p>}
        {[...g.reasons].map(([reason,layers])=><button key={reason} className="rd-block-reason"
          aria-pressed={which===reason} onClick={toggle(reason)}>
          <span>{layers.length} 份 · {reason}</span><Icon n={which===reason?'down':'next'} size={12}/>
        </button>)}
        {entries&&<LayerMatches key={which} {...{entries,code,busy,pick}}/>}
      </div>
    }
    function NumberedMasks({rows,revision,busy,pick}){
      const groups=React.useMemo(()=>groupNumbered(rows),[rows])
      if(!groups.size)return null
      return <details className="rd-ordinal">
        <summary>当前清单 · 按标注编号看叠加情况</summary>
        {[...groups].map(([code,group])=><NumberedGroup key={revision+'-'+code} {...{code,group,busy,pick}}/>)}
        <p>点份数或原因查看明细。仅在本机定位，不改变筛选和导出。试叠加不计入实验配对。</p>
      </details>
    }
    // A voxel value is local to one file. Names must come from that file's
    // measured label table, never from a dataset class or an organ template.
    function LabelPicker({layer,value,choose}){
      const [query,search]=state('')
      const names=React.useMemo(()=>new Map((layer.labelNames||[]).map(v=>[v.value,v.name])),[layer])
      const title=n=>names.has(n)?n+' · '+names.get(n):String(n)
      const options=React.useMemo(()=>{
        const q=query.trim().toLowerCase()
        const filtered=q?layer.labels.filter(n=>title(n).toLowerCase().includes(q)):layer.labels
        const values=new Set(filtered.slice(0,80))
        if(value!==null)values.add(value)
        if(q&&filtered.includes(Number(q)))values.add(Number(q))
        return {values:[...values],more:filtered.length>80,empty:!filtered.length}
      },[layer,names,value,query])
      return <div className="rd-voxel-labels">
        {layer.labels.length>80&&<input type="search" aria-label="查找标注标签值" value={query}
          placeholder="查数值或文件内名称" onChange={e=>search(e.target.value)}/>}
        <label>显示标签
          <select aria-label="显示标注标签" value={value??''} onChange={e=>choose(e.target.value===''?null:Number(e.target.value))}>
            <option value="">全部非零标签（{layer.labels.length} 种）</option>
            {options.values.map(n=><option value={n} key={n}>{title(n)}</option>)}
          </select>
        </label>
        {value!==null&&<small>仅改变显示。主 ROI 和导出仍按整份标注处理。</small>}
        {options.more&&<small>列出前 80 项，可输入完整标签值查找。</small>}
        {options.empty&&<small>未找到标签，当前显示未变。</small>}
      </div>
    }
    function LayerJump({layers,index,choose,busy}){
      const current=layers[index]
      return <div className="rd-layer-jump">
        <button aria-label="上一份标注" disabled={busy||!index} onClick={()=>choose(layers[index-1])}>
          <Icon n="back" size={13}/>上一份
        </button>
        <span title={current.path}><b>{current.annotationName||short(current.originalPath||current.path)}</b>
          <small>{index+1} / {layers.length}</small>
        </span>
        <button aria-label="下一份标注" disabled={busy||index===layers.length-1} onClick={()=>choose(layers[index+1])}>
          下一份<Icon n="next" size={13}/>
        </button>
      </div>
    }
    function BlockedLayer({row,mask,image}){
      return <div className="hint rd-blocked-layer" role="status">
        <strong>{mask.annotationName||short(mask.path)} · 暂不能叠加</strong>
        <p>{blockedLayerReason(row,mask)}。</p>
        <p>{image?image.previewable?'下方仅查看同目录序列，未加载任何标注。':'下方仅有同目录序列信息，无法查看切片。':'暂不能确定对应序列，请核实原文件和采集记录。'}</p>
      </div>
    }
