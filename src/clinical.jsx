    const clinicalMessage=({kind,reset})=>kind==='label'?(reset?'已撤销标签修改':'已保存病例标签'):
      kind==='role'?(reset?'已撤销单份标注确认':'已确认这份标注的用途'):
      kind==='primary'?(reset?'已取消主 ROI':'已选定主 ROI'):(reset?'已撤销核阅':'已标记核阅')
    function ClinicalEvent({item}) {
      return <div className="rd-history">
        <b>{item.caseId}</b> · {clinicalMessage(item)}
        {item.kind==='label'&&<p>{item.field}　{item.previous??'空'} → {item.value??'空'}</p>}
        {['primary','role'].includes(item.kind)&&<p>{item.mask||item.previous}</p>}
        {item.note&&<p>备注　{item.note}</p>}
      </div>
    }
    function LabelChoices({data:d,busy,change}){
      return d.binaryLabels?.map((counts,j)=>{
        if(!counts)return null
        const field=d.labelFields[j]
        const pick=k=>{
          const value=String(k)
          const index=d.filters.findIndex(f=>f.labelEquals?.field===field && f.labelEquals.value===value)
          return <button className="rd-label-choice" disabled={busy} aria-pressed={index>=0}
            aria-label={'筛选 '+field+' 为 '+value}
            onClick={()=>change(index>=0?{action:'remove',index}:{action:'add',filter:{labelEquals:{field,value}}})}>
            {value} 有 {counts[k]} 组</button>
        }
        return <div className="rd-binary" key={field}>{field} {pick(0)} · {pick(1)}</div>
      })
    }
    function ClinicalOverview({data:d,control}) {
      const g=d.clinical
      const [more,expand]=state(false)
      if(!g)return null
      const chips=[
        ['clinical_changed','修改待重核',g.staleClinicalGroups],['needs_primary','待选主 ROI',g.needsPrimaryGroups],
        ['manual_label','已改标签',g.manualLabelGroups],['label_conflict','取值冲突',d.totals.tableConflicts],
        ['reviewed','已核阅',g.reviewedGroups],['unreviewed','未核阅',d.dataset?d.received-g.reviewedGroups:0]
      ].filter(row=>row[2]>0)
      return <div className="rd-clinic-summary">
        {g.centerCount>0&&<section className="rd-centers" aria-label="中心构成">
          <div className="rd-center-head"><strong>中心 · {g.centerCount}</strong><span>实收</span><span>影像</span><span>Mask</span><span>配对</span><span>标签全</span></div>
          {g.centers.slice(0,more?g.centerCount:5).map(bin=>
            <button key={bin.name} {...control('center',bin.name)} title={bin.name+' · 选择该中心'}>
              <strong>{bin.name}</strong><span>{bin.groups}</span><span>{bin.images}</span><span>{bin.masks}</span>
              <span>{bin.paired}</span><span>{d.labelFields.length?bin.completeLabels:'—'}</span>
            </button>)}
          {g.centerCount>5&&<button className="rd-more" onClick={()=>expand(!more)}>{more?'收起中心':'展开所有中心'}</button>}
          <p>影像按卷或序列计，Mask 按份计，其余按组计。{g.centerUnknownGroups?'另有 '+g.centerUnknownGroups+' 组未识别中心。':''}</p>
        </section>}
        {g.modalities.length>0&&<div className="rd-clinic-row">
          <b>模态</b><div className="rd-chips">{g.modalities.map(m=>
            <button key={m.name} {...control('imagingType',m.name)} title={'DICOM '+m.dicom+' 套 · NIfTI '+m.nifti+' 卷'}>
              {m.name} <b>{m.groups} 组</b>
            </button>)}
          </div></div>}
        {!!g.series.length&&<details className="rd-clinic-series"><summary>序列分布 · {g.series.length} 种名称</summary>
          <div className="rd-chips">{g.series.map(s=><button key={s.name} {...control('series',s.name)} title={s.name+' · '+s.images+' 套'}>
            <span>{s.name}</span> <b>{s.groups} 组</b>
          </button>)}</div>
          <p>DICOM 使用头信息，NIfTI 按已识别的序列名推定模态。同一组可能有多种序列。</p>
        </details>}
        {!!chips.length&&<div className="rd-clinic-row"><b>核阅</b><div className="rd-chips">
          {chips.map(([issue,name,n])=><button key={issue} {...control('issue',issue)}>{name} <b>{n} 组</b></button>)}
        </div></div>}
        {g.clinicalTables>0&&g.sourceRows!=null&&<p>整批 {g.clinicalTables} 张表共 {g.sourceRows} 行，{g.sourceRowsMatchedToReceived} 行匹配实收病例，{g.sourceRowsWithoutReceived} 行未匹配。</p>}
        {g.unmatchedTableRows>0&&<p className="rd-warn">{g.unmatchedTableRows} 行表格未能匹配病例，请核对中心、编号和访视。</p>}
        {g.manualLabelGroups>0&&<p>含人工修订，当前整批有 {g.effectiveLabelGroups} 组标签填写完整。</p>}
      </div>
    }
    function LabelExport({busy,read}) {
      const [waiting,wait]=state(false),[message,tell]=state('')
      async function download(){
        wait(true);tell('')
        try{
          const {fields,version,rows}=await read('labelExport')
          const lines=[['case_id','center',...fields,'manual_fields','reviewed_at','dataset_version'],
            ...rows.map(row=>[row.id,row.center,...row.values,row.manual.join(' | '),row.reviewedAt,version])]
          const csv='\uFEFF'+lines.map(row=>row.map(csvCell).join(',')).join('\r\n')
          const link=document.createElement('a')
          link.download='clinical-v'+version+'.csv'
          link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}))
          document.body.append(link);link.click();link.remove()
          setTimeout(()=>URL.revokeObjectURL(link.href),30000)
          tell('已请求下载 '+rows.length+' 组的标签表。')
        }catch(e){tell(fmt(e))}finally{wait(false)}
      }
      return <div className="rd-label-export">
        <button disabled={busy||waiting} onClick={download}>导出标签表</button>
        <span>{message||'含当前候选的病例编号、中心及实际标签值。'}</span>
      </div>
    }
    function MaskRole({mask,image,busy,saved,submit,seen}) {
      const reset=!!mask.confirmedRoleAt
      return <div className="rd-primary-choice rd-layer-action">
        <span>{reset?'这份标注的用途已人工确认。':!saved?'保存数据集后，可在此逐份确认标注。':
          '请核对来源和叠加位置。只确认当前文件，其他候选保留。'}
          {mask.overLimit&&' 超出整卷上限，不计入实验配对。'}</span>
        {saved&&<button disabled={busy||(!seen&&!reset)} onClick={()=>submit({kind:'role',image:image.path,mask:mask.path,reset})}>
          {reset?'撤销用途确认':'确认这份是标注'}</button>}
      </div>
    }
    function PrimaryChoice({mask,image,busy,saved,submit,seen}) {
      return <div className="rd-primary-choice">
        <span>{mask.primary?'已选作本底图的主 ROI':saved?'核对叠加后选择实验主 ROI，其他层保留。':'保存数据集后可指定主 ROI。'}</span>
        {saved&&<button disabled={busy||(!seen&&!mask.primary)}
          onClick={()=>submit({kind:'primary',mask:mask.path,image:image.path,reset:!!mask.primary})}>
          {mask.primary?'取消主 ROI':'设为主 ROI'}
        </button>}
      </div>
    }
    const joinMethod=source=>({dicom:'按 DICOM PatientID 匹配',center:'按中心和编号匹配',table_center:'按完整编号匹配，中心来自表格',id:'按完整编号匹配'})[source.basis]
    function ClinicalField({item:f,submit,busy,canEdit}) {
      const [value,type]=state(f.value??''),[note,write]=state('')
      const disabled=busy||!canEdit
      const unchanged=(value.trim()||null)===f.value&&!f.manual?.stale&&!f.conflict
      const input={kind:'label',field:f.field}
      return <form className="rd-field" onSubmit={e=>{
        e.preventDefault()
        if(!disabled&&!unchanged)submit({...input,value:value.trim()||null,note:note.trim()},true)
      }}>
        <div className="rd-clinic-line"><label>{f.field}</label>
          <span>{f.conflict?'来源冲突':f.manual?.stale?'旧修改已停用':f.manual?'人工修订':f.value===null?'未填':'原始记录'}</span></div>
        {!!f.evidence.length&&<div className="rd-evidence">
          {f.evidence.map((e,j)=><div key={j}>
            <span>{e.path}{e.sheet?' · '+e.sheet:''} · 第 {e.row} 行{joinMethod(e)&&<small>{joinMethod(e)}</small>}</span><b>{e.value??'空'}</b>
          </div>)}
        </div>}
        {!f.evidence.length&&<p>本组没有匹配的原始单元格。</p>}
        {f.manual&&<p className={f.manual.stale?'rd-warn':''}>
          {f.manual.stale?'来源已变动，上次修改已停用':'人工修改'} · {f.manual.value??'空'} · {formatTime(f.manual.at)}
          {f.manual.note&&' · '+f.manual.note}</p>}
        <div className={'rd-value-line'+(f.binary?'':' rd-free-value')}>
          <input aria-label={f.field+' 标签值'} placeholder="输入新值，留空表示未填" maxLength={128}
            disabled={disabled} value={value} onChange={e=>type(e.target.value)}/>
          {f.binary&&['0','1'].map(v=><button key={v} type="button" disabled={disabled} aria-label={f.field+' 填入 '+v}
            aria-pressed={value===v} onClick={()=>type(v)}>{v}</button>)}
        </div>
        {!unchanged&&<input aria-label={f.field+' 备注'} value={note} placeholder="修改依据（可选，仅本机）" disabled={disabled}
          maxLength={240} onChange={e=>write(e.target.value)}/>}
        <div className="rd-clinic-line">
          <button className="accent" disabled={disabled||unchanged} type="submit">{!unchanged&&!value.trim()?'确认留空':'保存标签'}</button>
          {f.manual&&<button type="button" disabled={busy} onClick={()=>submit({...input,reset:true},true)}>
            {f.manual.stale?'放弃旧修改':'撤销修改'}</button>}
        </div>
      </form>
    }
    function ClinicalEditor({data,row:r,busy,read,submit,save,initial}){
      const [open,expand]=state(!!initial),[detail,show]=state(null),[error,fail]=state('')
      const d=data.dataset
      effect(()=>{
        if(!open)return
        let active=true
        fail('');show(null)
        read('clinicalDetail',{caseId:r.id}).then(value=>{if(active)show(value)})
          .catch(e=>{if(active)fail(fmt(e))})
        return ()=>{active=false}
      },[data.revision,r.id,open])
      const blocked=r.identityConflict||r.sourceConflict||r.clinicalStale||r.needsPrimary||r.labelConflicts?.length>0
      return <section className={'rd-clinical'+(open?' rd-editing':'')} aria-label="病例核阅">
        <div className="rd-clinic-line">
          <div>{r.reviewedAt?<span className="rd-checked">已核阅</span>:r.needsPrimary?'待选主 ROI':r.clinicalStale?'需重核':
            r.manualFields?.length?'标签已修改':r.center||'病例标签'}</div>
          <button aria-expanded={open} disabled={busy} onClick={()=>expand(!open)}>
            {open?'收起标签':d?'编辑标签':'查看与修改标签'}
          </button>
          {d&&<button className="rd-mark" disabled={busy||!r.reviewedAt&&!!blocked}
            title={blocked?'请先处理冲突、旧修改或待选主 ROI':'记录人工核阅时间，保留原有检查结果'}
            onClick={()=>submit({kind:'review',reset:!!r.reviewedAt})}>
            {r.reviewedAt?'撤销核阅':'标记已核阅'}
          </button>}
        </div>
        {open&&<div className="rd-local-form">
          {error&&<p className="error">{error}</p>}
          {detail&&!d&&<>
            {detail.fields.map(f=><div key={f.field} className="rd-clinic-line">
              <b>{f.field}</b><span>{f.conflict?'取值冲突':f.value??'未填'}</span></div>)}
            <p>保存在本机后可修改标签、核阅和选主 ROI。原始资料保持不变。</p>
            <NamedAction initial={data.config.title} label="保存并编辑" submit={save} busy={busy}/>
          </>}
          {detail&&d&&<>
            <p>仅修改本机数据集，动态队列会重算。原表和已固定的快照保持不变。</p>
            {detail.fields.map(f=><ClinicalField key={f.field} item={f} submit={submit} busy={busy} canEdit={detail.canEdit}/>)}
            {detail.retired.map(f=><div key={f.field} className="rd-clinic-line">
              <span>{f.field} 已移除，旧值 {f.value??'空'}</span>
              <button disabled={busy} onClick={()=>submit({kind:'label',field:f.field,reset:true},true)}>放弃旧修改</button>
            </div>)}
            {detail.retiredRoles?.map(mask=><div className="rd-clinic-line" key={mask}>
              <span>标注确认已停用 · {short(mask)}</span>
              <button disabled={busy} onClick={()=>submit({kind:'role',mask,reset:true},true)}>放弃旧用途确认</button>
            </div>)}
            {detail.primary.filter(p=>p.stale).map(p=><div className="rd-clinic-line" key={p.image}>
              <span>主 ROI 已停用 · {short(p.mask)}</span>
              <button disabled={busy} onClick={()=>submit({kind:'primary',image:p.image,reset:true},true)}>放弃旧指定</button>
            </div>)}
            {detail.reviewedAt&&<p>已核阅 · {formatTime(detail.reviewedAt)}</p>}
          </>}
        </div>}
      </section>
    }
