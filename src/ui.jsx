window.__ModuleLoader__.load({
  id: 'dsh-research-data',
  factory(require) {
    const React = require('react')
    const {useState: state, useEffect: effect, useRef: ref} = React
    const css = CSS_PLACEHOLDER
    const pluginTitle = '影像数据集盘点'
    const demo = {source:'demo',title:'内置合成示例',required:['T1','T2'],maskFor:'T2',manifest:'expected.csv',sub:''}
    const paths = {
      stack:'M3 7l9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4',
      folder:'M3 18V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0-8h18',
      upload:'M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3M12 4v11m-4-4 4 4 4-4',
      reload:'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
      check:'m5 12 4 4L19 6', warn:'M12 8v5m0 3v.3M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18',
      cross:'m6 6 12 12M6 18 18 6', search:'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13m5 11.5L21 21',
      back:'m15 6-6 6 6 6', next:'m9 6 6 6-6 6', copy:'M9 9h11v12H9zM15 6V3H4v12h2',
      list:'M5 5h14v15H5zm4 5h6m-6 5h6', down:'m6 9 6 6 6-6'
    }
    function Icon({n='stack',size=16}){return <svg aria-hidden="true" width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[n]}/></svg>}
    const caption={ok:'可叠加',empty:'空标注',invalid:'读取异常',grid:'网格不符',ambiguous:'多候选',unmatched:'未配对'}
    const title={missing_modality:'缺模态',missing_mask:'缺标注',grid_mismatch:'网格不符',empty_mask:'空标注',ambiguous_mask:'配对待定',absent_case:'整例未收',unmatched_mask:'未配对',multiple_images:'多套影像',multiple_masks:'多份标注',extra_case:'名单之外',unknown_modality:'模态待定',dicom_inventory:'DICOM 清点'}
    Object.assign(title,{missing_label:'缺病例标签',has_label:'病例标签已填',has_mask:'有标注',no_mask:'无标注',invalid_mask:'标注异常',invalid_image:'影像异常',invalid_dicom:'序列头异常',zero_byte:'零字节文件',unclassified:'未分组'})
    const fmt = e=>e?.message||'操作失败，请重试。'
    const short = s=>s.split('/').pop()
    const isDicom = i=>i?.format==='DICOM'
    const phases={arterial:'动脉期',venous:'静脉期',portal:'门静脉期',plain:'平扫',delayed:'延迟期'}
    const splitNames={train:'训练集',validation:'验证集',test:'测试集'}
    const phaseTitle=i=>phases[i?.phase]||''
    const splitTitle=r=>splitNames[r.split]||''
    const patientId=r=>r.identityConflict?'':r.patientId||''
    const matchesId=(item,q)=>[item.id,patientId(item)].some(s=>s.toLowerCase().includes(q.trim().toLowerCase()))
    // Ordinals only apply within this case. No DICOM UID or surrogate key
    // appears in the presentation or in the exported study description.
    const studiesOf=r=>[...new Set(r.images.map(i=>i.studyKey).filter(Boolean))]
    const studyTitle=(studies,i)=>i?.studyKey&&studies.includes(i.studyKey)?'检查 '+(studies.indexOf(i.studyKey)+1):'检查待核'
    const unknownRole=i=>!!(i?.maskCandidate||i?.roleUnknown)
    const seriesTitle=i=>unknownRole(i)?'用途待确认':i.modality||i.format
    const candidateReason=i=>({name:'命名线索',binary:'二值体素',both:'命名线索及二值体素',copy:'与标注前景相同',header:'文件头声明为标签'})[i.candidateBasis]||'用途待核'
    const phaseCheck=r=>r.phaseChecks?.dual_paired?'同次双期配对':r.phaseChecks?.dual?'同次双期影像':
      r.phaseChecks?.pendingStudy?'同次检查待核':r.phaseChecks?.separateStudies?'双期分属不同检查':''
    const studyRisks=r=>[r.identityConflict&&'编号冲突',r.repeatedPatient&&'患者编号跨组',
      r.splitOverlap&&!r.issuerKnown&&'身份未核实',
      r.splitOverlap&&('跨集合重复'+(r.overlapReasons?.length?'（'+r.overlapReasons.join('、')+'）':''))].filter(Boolean).join(' · ')
    Object.assign(title,{zero_only:'仅零字节',partial_zero:'部分零字节',volume_limit:'整卷未检查'})
    Object.assign(title,{identity_conflict:'编号冲突',phase_conflict:'期相冲突',mask_candidate:'用途待确认',sidecar:'疑似辅助文件',repeated_patient:'患者跨组',
      split_overlap:'跨集合重复',pending_study:'同次检查待核',usable_image:'有可读影像',verified_pair:'有已核配对'})
    caption.limit='超限未做整卷检查'
    function maskStatus(m){
      if(m.maskCandidate)return '候选叠加 · 用途待确认'
      if(m.dicomTrial&&m.partialReview)return '试叠加 · 序列不完整'+(m.studyDateConflict?' · 日期待核':'')
      if(m.dicomTrial)return (m.studyDateConflict&&m.roiCode?'试叠加 · 日期待核':'试叠加 · 归属待核')+(m.overLimit?' · 整卷未检查':'')
      if(!m.dicomImage)return caption[m.state]||'待核对'
      return 'DICOM 几何通过'+(m.state==='limit'||m.overLimit?' · 整卷未检查':m.state==='empty'?' · 空标注':'')
    }
    const namedValues=m=>(m?.labelNames||[]).map(l=>l.value+' = '+l.name).join('、')
    function AnnotationNames({layer:m}){
      if(!m||(!m.annotationName&&!m.labelNames?.length))return null
      return <div className="rd-annotation-names">
        {m.annotationName&&<div>{m.nameSource==='roi_code'?'标注编号':'文件名线索'}　<b>{m.annotationName}</b></div>}
        {!!m.labelNames?.length&&<div>文件内标签表　{namedValues(m)}</div>}
      </div>
    }
    const maskTarget=m=>m?.image||m?.dicomImage||m?.dicomTrial
    const isCandidateOverlay=i=>i.maskCandidate&&!!i.dicomImage
    // Overlay candidates live in images, never in the research Mask list.
    // The host alone grants a link after checking the physical coordinates.
    function overlaysFor(r,path){
      const bound=r.masks.filter(m=>maskTarget(m)===path)
      for(const i of r.images)if(isCandidateOverlay(i)&&i.dicomImage===path)
        bound.push({...i,labels:i.candidateLabels,nonzero:i.candidateNonzero})
      return bound
    }
    const nearbyFor=(r,path)=>[...r.masks,...r.images.filter(i=>i.maskCandidate)]
      .filter(m=>!maskTarget(m)&&m.dicomFolderHint&&m.dicomFolderHint===path)
    const defaultImage=r=>r.masks.find(m=>m.dicomImage)?.dicomImage||r.images.find(isCandidateOverlay)?.dicomImage||
      r.masks.find(m=>m.state==='ok'&&m.image)?.image||r.masks.find(m=>m.dicomTrial)?.dicomTrial||
      r.masks.find(m=>m.image)?.image||r.images.find(i=>i.usable)?.path||
      r.images.find(i=>!unknownRole(i)&&!isDicom(i)&&!i.overLimit&&i.shape?.length)?.path||
      r.images.find(i=>i.previewable)?.path||r.images.find(i=>!unknownRole(i))?.path||r.images[0]?.path
    const zeroFiles = p=>(p?.emptyDicom||0)+(p?.emptyNifti||0)
    function fileProblemText(p){
      return [zeroFiles(p)&&'零字节 '+zeroFiles(p)+' 个',p?.invalidDicom&&'DICOM 头异常 '+p.invalidDicom+' 个'].filter(Boolean).join(' · ')
    }
    function dicomName(s,index){
      return (s.modality||'DICOM')+' · '+(s.seriesNumber?'序列 '+s.seriesNumber:'第 '+(index+1)+' 套')
    }
    // Only locally supplied binary values can be rendered. CSV and tool
    // responses continue to describe whether each field was populated.
    function localValue(r,j){
      const v=r.tableValues?.[j]
      return r.tableLabels?.[j]&&(v==='0'||v==='1')?v:null
    }
    const fieldStatus=(row,field,j)=>row.labelConflicts?.includes(field)?'取值冲突':
      !row.tableLabels?'未匹配到表行':row.tableLabels[j]?'已填':'未填写'
    function LocalLabels({row,fields=[]}){
      const text=fields.map((f,j)=>localValue(row,j)!==null?f+' '+localValue(row,j):'').filter(Boolean).join(' · ')
      return text?<small className="rd-local-label" title={text}>{text}</small>:null
    }
    // Standalone scans may lack the session's computed status. A routine
    // DICOM inventory entry is useful for filtering, never a review task.
    const concerns=r=>r.issues.filter(i=>i.code!=='dicom_inventory')
    Object.assign(title,{clinical_changed:'人工判断需重核',source_conflict:'补交文件冲突',label_conflict:'表格取值冲突',pending_result:'外部结果待复核',unmatched_table:'病例表未匹配',missing_label:'字段未填',unknown_role:'用途待确认'})
    function group(r){
      if(r.status)return r.status
      const issues=concerns(r)
      if(!issues.length)return r.needsPrimary?'review':'pass'
      return issues.some(x=>['missing_modality','missing_mask','absent_case','missing_label','unmatched_table'].includes(x.code))?'miss':'review'
    }
    function label(r){
      const issues=concerns(r)
      if(r.needsPrimary&&!issues.length)return '待选主 ROI'
      return (title[issues[0]?.code]||(issues.length?'需复核':'未见异常'))+(issues.length>1?' +'+(issues.length-1):'')
    }
    function summaries(d){return {all:d.cases.length,pass:d.cases.filter(c=>group(c)==='pass').length,miss:d.cases.filter(c=>group(c)==='miss').length,review:d.cases.filter(c=>group(c)==='review').length}}
    function csvCell(v){
      let s=String(v??'')
      if (/^[\s\x00-\x1f]*[=+@\-＝＋＠－]/.test(s))s="'"+s
      return '"'+s.replaceAll('"','""')+'"'
    }
    const directoryTitle=level=>level>1?'第 '+level+' 层目录':'一级目录'
    function exportTarget(m){
      if(!m.dicomTrial)return maskTarget(m)||'未指定'
      if(m.partialReview)return '未指定（'+maskStatus(m)+'）'
      return m.studyDateConflict&&m.roiCode?'未指定（试叠加，日期待核）':'未指定（试叠加，归属待核）'
    }
    function exportList(d,cfg,choices={}){
      const sequences=Object.keys(d.totals?.modalityCounts||{}).sort()
      const criteria=d.filters?.map((f,i)=>d.steps?.[i]?.label||filterLabel(f)).join(' + ')||'全部'
      const flow=d.steps?.map(s=>s.label+' '+s.before+' → '+s.remaining+'（排除 '+s.excluded+' 组）').join(' | ')||'未筛选'
      const dicom=d.cases.some(c=>c.images.some(isDicom)||c.fileProblems?.emptyDicom||c.fileProblems?.invalidDicom)
      const problems=d.cases.some(c=>zeroFiles(c.fileProblems)||c.fileProblems?.invalidDicom)
      const lines=[['研究编号','清点结果','待办详情','应收模态','标注目标',dicom?'NIfTI 影像（相对路径）':'实收影像（相对路径）','标注 → 影像','标注检查','人工指定对应','批次提示','Mask 非零标签值',...(d.labelFields||[]).map(f=>f+' 填写情况')]]
      if(d.totals)lines[0].push(cfg.useDirectoryLabels?'病例标签（'+directoryTitle(cfg.layout?.labelLevel)+'）':'目录分组（未核实）','当前条件','整批组数','当前候选组数','筛选过程',
        ...sequences.flatMap(m=>['影像数','标注数','唯一影像可读','标注非零体素数','有标注','标注非空','空间一致','配对候选'].map(name=>m+' '+name)),'人工复核意见')
      for(const row of d.cases)lines.push([row.id,label(row),concerns(row).map(x=>x.message).join(' | '),cfg.required?.join('、'),cfg.maskFor,
        row.images.filter(m=>!isDicom(m)&&!unknownRole(m)).map(m=>m.path).join(' | '),row.masks.map(m=>(m.originalPath||m.path)+' → '+exportTarget(m)).join(' | '),
          row.masks.map(m=>m.cropOffset?'疑似裁剪，待核偏移 '+m.cropOffset.join(','):maskStatus(m)).join(' | '),row.masks.filter(m=>choices[m.path]).map(m=>m.path+' → '+choices[m.path]).join(' | '),d.warnings.join(' | '),
        row.masks.map(m=>(m.labels||[]).join('、')||'—').join(' | '),...(d.labelFields||[]).map((f,j)=>fieldStatus(row,f,j))])
      if(d.totals)d.cases.forEach((row,i)=>lines[i+1].push(cfg.useDirectoryLabels?row.directoryLabel||'':row.folderGroup||'',criteria,d.total,d.cases.length,flow,...sequences.flatMap(m=>{
        const a=row.sequences[m]
        return [a?.images||0,a?.masks||0,Number(!!a?.readable),a?.nonzero??'',
          Number(!!a?.annotated),Number(!!a?.nonempty),Number(!!a?.aligned),Number(!!a?.paired)]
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
      const studyColumns=dicom||d.cases.some(c=>c.split||c.sidecarCount||c.splitOverlap||c.images.some(i=>i.phase||unknownRole(i)||i.usable===false))
      if(studyColumns){
        lines[0].push('数据划分','编号核对','重复与冲突','同次检查','检查及期相 → 影像','用途待确认（相对路径）','判断线索','疑似辅助文件数')
        d.cases.forEach((row,i)=>{
          const studies=studiesOf(row)
          const files=row.images.filter(s=>!unknownRole(s)).map(s=>
            [studyTitle(studies,s),phaseTitle(s),s.format,s.usable===false&&'未计为底图'].filter(Boolean).join(' · ')+' → '+s.path)
          // Local search can use PatientID, but exports keep the original study
          // row ID and the evidence source, not an additional patient identifier.
          const candidates=row.images.filter(unknownRole)
          lines[i+1].push(splitTitle(row),row.identityConflict?'编号冲突':patientId(row)?'有 DICOM 编号':'',
            studyRisks(row),phaseCheck(row),files.join(' | '),candidates.map(s=>s.path).join(' | '),candidates.map(candidateReason).join(' | '),
            row.sidecarCount||0)
        })
      }
      if(d.dataset) {
        lines[0].push('数据集','数据集版本','外部结果与来源')
        d.cases.forEach((row,i)=>lines[i+1].push(d.dataset.name,d.dataset.version,
          (row.results||[]).map(l=>[l.originalPath,l.method,l.modelVersion,l.state].join(' · ')).join(' | ')))
      }
      if(d.clinical && (d.clinical.centerCount || d.dataset)){
        lines[0].push('中心','医生核阅时间','人工修改字段','人工选定主 ROI（相对路径）','人工确认标注用途（相对路径）')
        d.cases.forEach((row,i)=>lines[i+1].push(row.center||'',row.reviewedAt||'',
          (row.manualFields||[]).join(' | '),row.masks.filter(m=>m.primary).map(m=>m.originalPath||m.path).join(' | '),
          row.masks.filter(m=>m.confirmedRoleAt).map(m=>m.path).join(' | ')))
      }
      if(d.cases.some(c=>c.masks.some(m=>m.nameSource==='roi_code'||m.labelNames?.length))){
        lines[0].push('用户确认的标注编号','文件内标签表（实测非零值）')
        d.cases.forEach((row,i)=>lines[i+1].push(
          row.masks.filter(m=>m.nameSource==='roi_code').map(m=>m.annotationName).join(' | '),
          row.masks.filter(m=>m.labelNames?.length).map(m=>short(m.originalPath||m.path)+' · '+namedValues(m)).join(' | ')))
      }
      if(d.cases.some(r=>r.masks.some(m=>m.roiCode))){
        lines[0].push('编号标注核对（仅供查看）')
        d.cases.forEach((row,i)=>lines[i+1].push(row.masks.filter(m=>m.roiCode).map(m=>{
          const {name,series,status,focus}=numberedLayer(row,m)
          const hint=focus.blocked&&focus.path?'同目录 · ':''
          return [name,hint+series,status].join(' · ')
        }).join(' | ')))
      }
      if(cfg.layout)lines.forEach((row,i)=>row.push(i?layoutText(cfg.layout):'整理规则'))
      const blob=new Blob(['\uFEFF'+lines.map(l=>l.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'})
      const el=document.createElement('a')
      el.href=URL.createObjectURL(blob)
      el.download=pluginTitle+'_'+(cfg.source==='demo'?'合成示例_':'')+new Date().toISOString().slice(0,10)+'.csv'
      document.body.append(el);el.click();el.remove();setTimeout(()=>URL.revokeObjectURL(el.href),30000)
    }
    function DirectoryPicker({call,close,submit,busy,err,delivery}){
      const [sources,update]=state(null),[error,fail]=state(''),[picking,setPicking]=state(false)
      const [source,choose]=state(''),[sub,setSub]=state('')
      const workspace=sources?.items.find(w=>w.id===source)
      const locked=busy||picking
      effect(()=>{call('sources').then(update).catch(e=>fail(fmt(e)))},[])
      // A local directory never inherits the demo's roster or study requirements.
      const inventory=(dir,relative='')=>submit({source:dir.id,title:dir.title,sub:relative})
      async function browse(){
        setPicking(true)
        try{
          fail('')
          const dir=await call('pick')
          if(dir)await inventory(dir)
        }catch(e){fail(fmt(e))}
        finally{setPicking(false)}
      }
      const form=<form className="dialog" aria-labelledby="rd-pick-title" onSubmit={e=>{
        e.preventDefault()
        if(workspace&&!locked)inventory(workspace,sub.trim())
      }}>
        <div className="between">
          <h2 id="rd-pick-title">{delivery?'选择新增来源':'选择影像目录'}</h2>
          {close&&<button type="button" disabled={locked} onClick={close} aria-label="取消"><Icon n="cross"/></button>}
        </div>
        <p className="note">{delivery?'先对比变化。原文件保持不动，应用后才会更新数据集。':'只读盘点影像、标注和可识别的病例表。课题要求可在会话中说明。'}</p>
        {sources?.native&&<button type="button" className="accent rd-pick" disabled={locked} onClick={browse}><Icon n="folder"/>{delivery?'选择文件夹并比较':'选文件夹并盘点'}</button>}
        {!!sources?.items.length&&<>
          <label htmlFor="rd-src">{sources.native?'或选择 DSH 工作区':'DSH 工作区'}</label>
          <select id="rd-src" value={source} disabled={locked} onChange={e=>{choose(e.target.value);setSub('')}}>
            <option value="" disabled>请选择数据所在的工作区</option>
            {sources.items.map(w=><option key={w.id} value={w.id}>{w.title} · {w.path}</option>)}
          </select>
          {workspace&&<>
            <label htmlFor="rd-sub">工作区内的子目录（可选）</label>
            <input id="rd-sub" disabled={locked} placeholder="例如 影像/第一批，留空盘点整个工作区" value={sub} onChange={e=>setSub(e.target.value)}/>
          </>}
        </>}
        {sources&&!sources.native&&!sources.items.length&&<p className="hint">请先在 DSH 添加数据工作区，再打开本页。</p>}
        {(error||err)&&<p className="error" role="alert">{error||err}</p>}
        <div className="row foot">
          {!delivery&&<button type="button" disabled={locked} onClick={()=>submit(demo)}>试用合成示例</button>}
          {busy?<span role="status">正在盘点…</span>:!!sources?.items.length&&<button type="submit" className="accent" disabled={locked||!workspace}>{delivery?'比较变化':'开始盘点'}</button>}
        </div>
      </form>
      return close?<div className="veil" role="dialog" aria-modal="true" aria-labelledby="rd-pick-title"
        onKeyDown={e=>e.key==='Escape'&&!locked&&close()}>{form}</div>:form
    }
    // Remount on series, mask or crop changes. Keep the requested slice
    // separate from the last response so a late frame can never be mislabelled.
    function SliceViewer({base,id,token,call,mask,locating,heading,trial,candidate,uncertain,dateReview,partial,onOverlay,layerJump,layer}){
      const [visible,show]=state(!trial&&(!uncertain||dateReview||!!partial)),[transparency,setTransparency]=state(34)
      const [frame,draw]=state(null),[ix,seek]=state(null),[err,fail]=state(''),[attempt,retry]=state(0)
      const viewer=ref(null)
      const [labelValue,setLabel]=state(null)
      const canChooseLabel=mask&&!trial&&!locating&&!candidate&&layer?.labels?.length>1
      function chooseLabel(value){
        // A change of label needs a fresh foreground index and starting
        // slice. Do not reuse the previous layer, even for a single frame.
        draw(null);seek(null);fail('');setLabel(value);show(true)
      }
      const depth=frame?.depth||base.shape?.[2]||1
      const sel=ix??frame?.index??Math.floor(depth/2)
      const actual=frame?.index===sel?frame:null
      const dicom=isDicom(base)
      const canSeek=!!frame||!!(dicom&&err)
      const canOverlay=!!mask&&!frame?.overlayIssue&&(!trial||!!frame?.overlay)
      effect(()=>{
        fail('')
        if(actual)return
        let active=true
        const timeout=setTimeout(async()=>{
          try{
            const request={token,image:base.path,mask,index:ix,reviewCrop:locating}
            if(canChooseLabel&&labelValue!==null)request.labelValue=labelValue
            let next
            if(trial){
              // Check this candidate before enabling confirmation. The first
              // view shows only the base image until the user tries the mask.
              try{
                next=await call('preview',{...request,trial:true})
              }catch(e){
                if(!active)return
                trial.checked(false)
                next={...await call('preview',{...request,mask:''}),overlayIssue:fmt(e)}
              }
              if(!active)return
              trial.checked(!!next.overlay&&!next.overlayIssue)
            }else next=await call('preview',request)
            if(active && labelValue===null && next.overlay && next.foreground!==false && !next.overlayIssue)onOverlay?.()
            if(active)draw(prev=>({...next,markedIndices:next.markedIndices??prev?.markedIndices}))
          }catch(e){if(active){trial?.checked(false);fail(fmt(e))}}
        },ix===null?0:60)
        return ()=>{active=false;clearTimeout(timeout)}
      },[ix,attempt,labelValue])
      effect(()=>{
        const node=viewer.current
        if(!node||depth<2||!canSeek)return
        const unavailable=new Set(frame?.unavailableIndices)
        // React's delegated wheel listener can be passive in the desktop host.
        function scroll(e){
          if(e.ctrlKey||e.metaKey||!e.deltaY||Math.abs(e.deltaX)>Math.abs(e.deltaY))return
          e.preventDefault()
          const step=Math.sign(e.deltaY)
          seek(v=>{
            let target=(v??frame?.index??Math.floor(depth/2))+step
            while(unavailable.has(target))target+=step
            return target<0||target>=depth?v:target
          })
        }
        node.addEventListener('wheel',scroll,{passive:false})
        return ()=>node.removeEventListener('wheel',scroll)
      },[depth,frame?.index,canSeek])
      function seekReadable(index){
        const step=index<sel?-1:1
        const unavailable=new Set(frame?.unavailableIndices)
        while(unavailable.has(index))index+=step
        if(index<0||index>=depth){
          index=index<0?0:depth-1
          while(unavailable.has(index))index-=step
        }
        if(index>=0&&index<depth)seek(index)
      }
      const marks=mask?frame?.markedIndices:null
      const previous=marks?.findLast(i=>i<sel),next=marks?.find(i=>i>sel)
      const ratio=(base.shape[0]*base.spacing[0])/(base.shape[1]*base.spacing[1])
      const foreground=actual?.foreground!==false
      return <>
        <div className="between subhead">{heading}
          <button className={'switch'+(trial||candidate||uncertain?' rd-trial-toggle':'')} disabled={!canOverlay} role="switch" aria-checked={canOverlay&&visible} onClick={()=>show(!visible)}><i/>{trial||uncertain?'试叠加':candidate?'候选叠加':'标注叠加'}</button>
        </div>
        {layerJump}
        {canChooseLabel&&<LabelPicker layer={layer} value={labelValue} choose={chooseLabel}/>}
        <div className={'viewer'+(dicom?' rd-dicom-view':'')} ref={viewer} title={depth>1?'滚动鼠标滚轮切换切片':''}>
          {err?<div role="alert">{err} <button onClick={()=>retry(v=>v+1)}>重试</button></div>:actual?<><div key={actual.index} className="slice" style={{'--ratio':ratio}}>
            <img alt={id+' 切片'} src={'data:image/png;base64,'+actual.png}/>
            {actual.overlay&&visible&&canOverlay&&foreground&&<img alt={trial||uncertain?'未确认的试叠加层':candidate?'用途待确认的候选层':'标注叠加层'} className="overlay" style={{opacity:(100-transparency)/100}} src={'data:image/png;base64,'+actual.overlay}/>}
          </div>
          <span className="v1">{base.modality||base.format} · Z {actual.index+1}</span>
          {canOverlay&&visible&&(trial?<span className="v2 rd-trial-label">试叠加 · 未确认</span>:
            uncertain?<span className="v2 rd-trial-label">{foreground?partial?'试叠加 · 序列不完整':dateReview?'试叠加 · 日期待核':'试叠加 · 归属待核':'本层无试叠加前景'}</span>:
            candidate?<span className="v2 rd-candidate-label">{foreground?'候选叠加 · 用途待确认':'本层无候选前景'}</span>:
            <span className="v2">{!foreground?(labelValue===null?'本层无标注':'本层无所选标签'):locating?'● 裁剪位置待核':labelValue===null?'● Mask':'● 标签 '+labelValue}</span>)}
          </>:<span>{ix===null?'正在读取切片…':'正在读取第 '+(sel+1)+' 层…'}</span>}
        </div>
        {partial&&actual?.maskIndex!=null&&<div className="note rd-native-index">
          收到的第 {actual.index+1} / {actual.depth} 张 · 标注原层 {actual.maskIndex+1} / {actual.maskDepth}
          {actual.maskDepth>actual.depth?' · 仅按原坐标显示，未补层':''}
        </div>}
        {actual?.overlayIssue&&<div className="hint">{actual.overlayIssue}</div>}
        {dicom&&base.previewIssue&&<div className="hint">{base.previewIssue}</div>}
        {!!base.unavailableCount&&<div className="hint">{base.unavailableCount} 层像素不完整，滚轮和滑块跳过这些层，保留原层号。</div>}
        <div className="row slider"><span>切片</span><input aria-label="切片" type="range" disabled={!canSeek||depth<2} min="1" max={depth} value={sel+1} onChange={e=>seekReadable(+e.target.value-1)}/><span>{canSeek?(sel+1)+' / '+depth:'—'}</span></div>
        {canOverlay&&visible&&<div className="row slider"><span>{candidate?'候选透明度':'标注透明度'}</span><input aria-label={candidate?'候选透明度':'标注透明度'} type="range" min="0" max="100" value={transparency} onChange={e=>setTransparency(+e.target.value)}/><span>{transparency}%</span></div>}
        {!!marks?.length&&<div className="row rd-marks">
          <button aria-label="上一标注层" disabled={previous==null} onClick={()=>seek(previous)}><Icon n="back" size={13}/>上一标注层</button>
          <span>{partial?'可核 '+marks.length+' / '+(frame.markedTotal??partial.total)+' 层':marks.length+' 层有'+(candidate?'候选前景':labelValue===null?'标注':'所选标签')}</span>
          <button aria-label="下一标注层" disabled={next==null} onClick={()=>seek(next)}>下一标注层<Icon n="next" size={13}/></button>
        </div>}
      </>
    }
    function AssignMask({mask,paths,choice,choose,assign,busy,ready=true}){
      return <div className="assign">
        <label htmlFor="rd-choose">指定标注对应的影像</label>
        <div className="row">
          <select id="rd-choose" disabled={busy} value={choice} onChange={e=>choose(e.target.value)}>
            <option value="">请选择候选影像预览</option>
            {paths.map(path=><option key={path} value={path}>{path}</option>)}
          </select>
          <button disabled={!choice||busy||!ready} className="accent" onClick={()=>assign(mask.path,choice)}>确认并复查</button>
        </div>
      </div>
    }
    function Detail({r,token,call,manual,assign,busy,move,total,at,focusTable,labelFields=[],seriesMode=false,labelLevel,dicomIndex,maskPicker,caseRow=r,blockedLayer,layerJump,reviewPanel,trial,excluded,clinicalPanel,onOverlay,primaryPanel}) {
      const dicom=r.images.filter(isDicom)
      const studies=studiesOf(caseRow)
      const [chosenImage,pick]=state(()=>defaultImage(r))
      const which=seriesMode?r.images[0]?.path:chosenImage
      const [selectedMask,setMask]=state('')
      const base=r.images.find(a=>a.path===which)
      const dcm=isDicom(base)
      const masks=dcm?overlaysFor(r,which):r.masks.filter(i=>!i.dicomImage&&!i.dicomFolderHint)
      const m=unknownRole(base)?null:masks.find(i=>i.path===selectedMask)||masks.find(i=>maskTarget(i)===which)||masks[0]
      const candidate=!!m?.maskCandidate
      const [reviewCrop,locate]=state('')
      const canLocate=seriesMode&&m?.cropOffset&&m.image===which
      const locating=!!canLocate&&reviewCrop===m.path
      const mask=trial?.path||(m&&(dcm?maskTarget(m)===which:(m.state==='ok'||locating)&&m.image===which)?m.path:'')
      const eligible=r.images.filter(i=>!isDicom(i)&&!unknownRole(i)&&m?.eligible?.includes(i.path))
      const canAssign=!seriesMode&&assign&&m&&['unmatched','ambiguous'].includes(m.state)&&eligible.length>0&&r.id!=='未分组'
      const [choice,choose]=state('')
      function selectImage(path){
        pick(path);setMask('');locate(false);choose('')
      }
      function selectMask(path){
        const target=masks.find(i=>i.path===path)
        setMask(path);pick(maskTarget(target)||r.images.find(i=>!isDicom(i)&&!unknownRole(i))?.path||which)
        locate(false);choose('')
      }
      const heading=base&&(seriesMode?<strong className="rd-current" title={which}>{dcm?dicomName(base,dicomIndex):(seriesTitle(base)+' · '+short(which))}</strong>:
        <select aria-label="预览影像" value={which} onChange={e=>selectImage(e.target.value)}>{r.images.map(a=><option key={a.path} value={a.path}>
          {[a.studyKey&&studyTitle(studies,a),phaseTitle(a),isDicom(a)?dicomName(a,dicom.indexOf(a)):short(a.path)+' · '+seriesTitle(a)].filter(Boolean).join(' · ')}</option>)}</select>)
      const blocked=dcm?!base.previewable:base&&(base.overLimit||!base.shape?.length)
      const issues=concerns(r).filter(i=>{
        if(!seriesMode||!dcm)return true
        if(i.file===which&&i.message===base.previewIssue)return false
        return !(m?.dicomTrial&&i.file===m.path&&i.message===m.dicomReason)
      })
      const alerts=issues.length>0&&<div className={'alerts '+group(caseRow)}>{[...new Set(issues.map(item=>item.message))].map(message=><div key={message}>{message}</div>)}</div>
      const imageState=dcm?(blocked?'仅序列头':'可逐层预览'):base?.overLimit?'整卷未检查':base?.shape?.length?'可读取':'读取异常'
      const source=[patientId(r)&&'PatientID '+patientId(r),studyRisks(r),splitTitle(r),phaseCheck(r),r.sidecarCount&&'已排除 '+r.sidecarCount+' 个疑似辅助文件'].filter(Boolean)
      return <section className="box inspector">
        <div className="between"><div className="row"><button className={excluded?'rd-cancel':'mobile'} disabled={busy} onClick={focusTable}><Icon n="back"/>{excluded?'返回筛选过程':'返回'}</button><h2 title={r.id}>{r.id}</h2>
          <span className={'rd-group-status tag '+group(caseRow)}>{seriesMode?'整组 · ':''}{label(caseRow)}</span></div>
          {!excluded&&<div className="row"><button aria-label="上一例" disabled={busy||at<1} onClick={()=>move(-1)}><Icon n="back"/></button><button aria-label="下一例" disabled={busy||at+1>=total} onClick={()=>move(1)}><Icon n="next"/></button></div>}</div>
        <div className="detailBody">
        {excluded&&<div className="rd-origin"><b>已排除 · {excluded.label}</b><span>{excluded.reason}</span></div>}
        {!!source.length&&<div className="note">{source.join('　')}</div>}
        {r.directoryLabel!==undefined?<div className="note">病例标签　<strong className="rd-class">{r.directoryLabel||'未识别'}</strong> · 来自{directoryTitle(labelLevel)}</div>:
          r.folderGroup&&<div className="note">目录分组　{r.folderGroup}</div>}
        {!!labelFields.length&&<div className="note rd-table-detail">病例表　{r.tableLabels?labelFields.map((f,j)=>f+' '+(localValue(r,j)??fieldStatus(r,f,j))).join('　'):'未匹配到表行'}</div>}
        {blockedLayer}
        {clinicalPanel}
        {seriesMode&&base&&!blockedLayer&&<div className="rd-series-state">
          <span>{[base.studyKey&&studyTitle(studies,base),phaseTitle(base),seriesTitle(base)+' '+imageState].filter(Boolean).join(' · ')}</span>
          {!unknownRole(base)&&<span>{trial?'候选标注 · 未确认':m?.dicomTrial?maskStatus(m):base.usable===false?'未计为实验底图':candidate?'候选不计入科研配对':m?'当前标注 · '+maskStatus(m):'本序列暂无对应标注'}</span>}
        </div>}
        {unknownRole(base)&&<div className="hint">{candidateReason(base)}。可在对话中说明文件用途，当前不作为底图或 Mask 参与配对。
          {base.candidateNonzero!=null&&<div>{base.candidateNonzero} 个非零体素
            {!!base.candidateLabels?.length&&' · 非零值 '+base.candidateLabels.slice(0,8).join('、')}</div>}</div>}
        {!dcm&&alerts}
        {reviewPanel}
        {!seriesMode&&!!masks.length&&(masks.length>1||!m||candidate)&&<select aria-label="选择标注" value={m?.path||''} onChange={e=>selectMask(e.target.value)}>
          {!m&&<option value="" disabled>当前序列无对应标注</option>}{masks.map(a=><option key={a.path} value={a.path}>{a.maskCandidate?'候选 · ':''}{a.path}</option>)}</select>}
        {!seriesMode&&dcm&&nearbyFor(r,which).map(i=><div className="note" key={i.path}>{short(i.path)} · {i.dicomReason||'空间对应未经核实，不能叠加。'}</div>)}
        {maskPicker}
        {!trial&&<AnnotationNames layer={unknownRole(base)?base:m}/>}
        {primaryPanel}
        {canAssign&&<AssignMask mask={m} paths={eligible.map(i=>i.path)} choice={choice}
          choose={path=>{choose(path);if(path)pick(path)}} assign={assign} busy={busy}/>}
          {canLocate&&<div className="rd-crop">
            <strong>疑似裁剪 · 待人工复核</strong>
            <p>按文件头定位，体素偏移 ({m.cropOffset.join(', ')})。橙色仅示意标注位置，不会改写文件或计入已配对。</p>
            <button aria-pressed={locating} onClick={()=>locate(locating?'':m.path)}>{locating?'关闭定位预览':'预览裁剪位置'}</button>
          </div>}
        {base?<>{blocked?<>{heading}<div className="hint">{dcm?base.previewIssue||'当前 DICOM 序列仅支持查看序列头。':base.overLimit?'超过单体积读取上限，未做整卷检查。':'文件读取异常，暂不能预览。'}</div></>:
          <SliceViewer key={JSON.stringify([token,which,mask,locating,!!trial])} base={base} id={r.id} token={token} call={call} mask={mask} locating={locating} heading={heading} trial={trial} candidate={candidate} uncertain={!!m?.dicomTrial} dateReview={!!(m?.roiCode&&m?.studyDateConflict)} partial={m?.partialReview} layer={m} onOverlay={onOverlay} layerJump={layerJump}/>}
          <div className={'meta'+(dcm?' rd-dicom':'')}>
            {dcm?<><div>DICOM</div><b>{dicomName(base,dicomIndex??dicom.indexOf(base))}</b>
              <div>序列描述</div><b>{base.seriesDescription||'未提供'}</b>
              <div>文件数</div><b>{base.fileCount} 个读头成功</b>
              <div>代表文件</div><b>{which}</b></>:<><div>{unknownRole(base)?'待确认文件':'影像'}</div><b>{which}</b></>}
            {!!base.shape?.length&&<><div>体素矩阵</div><b>{base.shape.join(' × ')}</b></>}
            {!!base.spacing?.length&&<><div>{base.irregularSpacing?'层内间距':'间距'}</div>
              <b>{(base.irregularSpacing?base.spacing.slice(0,2):base.spacing).map(n=>Number(n.toFixed(3))).join(' × ')} {dcm?'mm':base.unit==='unknown'?'单位未注明':base.unit}{base.irregularSpacing&&' · 层距未核实'}</b></>}
            {!unknownRole(base)&&<><div>{candidate?'候选文件':'标注'}</div><b>{trial?trial.path+'（候选，未确认）':m?.path||(seriesMode?'当前序列无已配对标注':'未检测到对应标注')}</b></>}
            {m&&<>{!dcm&&<><div>对应关系</div><b>{m.image||'待确认'} {manual[m.path]?'（人工指定）':m.image?'（候选）':''}</b></>}
              <div>{candidate?'用途核对':'标注检查'}</div><b>{dcm&&!mask?m.dicomReason||'仅在相同目录下，未验证空间对应关系':maskStatus(m)}{m.labels?.length?' · 标签 '+m.labels.slice(0,8).join('、'):''}{m.nonzero!=null?' · '+m.nonzero+' 个非零体素':''}</b></>}
          </div>
          {m&&manual[m.path]&&<button className="undo" onClick={()=>assign(m.path,'')} disabled={busy}>撤销人工指定</button>}
          {dcm?<><p className="note">序列描述仅在本机显示，不随 CSV 导出。{!blocked&&'按需读取单层像素。可叠加仅表示几何匹配，仍需确认部位、时间点和标注含义。'}</p>{alerts}</>:
            <p className="note">按文件原始体素轴预览。{!unknownRole(base)&&'可叠加只表示网格相容，仍需核对部位、时间点和标注含义。'}</p>}
        </>:!blockedLayer&&<p className="empty">{r.absent?'名单内尚未收到对应资料':fileProblemText(r.fileProblems)?'无可读影像 · '+fileProblemText(r.fileProblems):'此组没有可预览的影像'}</p>}
        {!base&&r.masks.map(m=><p key={m.path} className="note">{m.path} · {maskStatus(m)}</p>)}
        </div>
      </section>
    }

    function Page({call}){
      const [cfg,setConfig]=state(null),[data,save]=state(null),[manual,record]=state({})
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
      effect(()=>()=>{last.current++;clearTimeout(life.current)},[])
      const assign=(mask,image)=>{
        const next={...manual};if(image)next[mask]=image;else delete next[mask]
        run(cfg,next,true)
      }
      const select=k=>{focus(k);go(true)}
      const counts=data?summaries(data):{}
      // Columns describe what is present. Never use them as a missing-data rule.
      const detected=[...new Set((data?.cases||[]).flatMap(r=>r.images.filter(i=>!unknownRole(i)).map(i=>i.modality||'未知')))].sort()
      const columns=detected.length<=4?detected:[]
      const rows=(data?.cases||[]).filter(r=>(filter==='all'||group(r)===filter)&&matchesId(r,query))
      const at=Math.max(0,rows.findIndex(r=>r.id===selected))
      const current=rows[at]
      const pickFilter=k=>{filterBy(k);focus('');go(false)}
      async function copy(){
        const info=(cfg.source==='demo'?'合成示例 · ':'')+'共 '+counts.all+' 组，未见异常 '+counts.pass+'，缺项 '+counts.miss+'，待复核 '+counts.review+'。'
        const issues=data.cases.filter(c=>concerns(c).length).map(c=>c.id+'　'+concerns(c).map(x=>x.message).join(' '))
        try{await navigator.clipboard.writeText([info,...issues,...data.warnings].join('\n'));toast('问题清单已复制，分享前请核对编号与路径。')}
        catch{toast('无法使用剪贴板，请导出 CSV 查看。')}
      }
      const hdr=['all','pass','miss','review']
      const text=['全部','未见异常','有缺项','待复核']
      return <div className="rd-root">
        <style>{css}</style>
        <div className={'rd-frame '+(onRight?'right':'')}>
          <header><div className="row brand"><span className="logo"><Icon size={23}/></span><div><h1>{pluginTitle}</h1><div className="strap">IMAGING DATASET INVENTORY</div></div></div>
            {data&&<div className="row buttons">
             <button onClick={()=>{fail('');open(true)}} disabled={busy}><Icon n="folder"/>选择数据</button>
             <button className="accent" onClick={()=>exportList(data,cfg,manual)} disabled={busy||!data.cases.length}><Icon n="upload"/>导出清单</button>
            </div>}
          </header>
          <div className="note rd-independent">独立复核页 · 本页的人工指定仅在这里生效，导出包含整批数据。要让对话使用复核结果，请在该会话右侧的「影像清单」中操作。</div>
          {data&&<div className="source between">
            <div className="row small"><span className="sourceLabel">{cfg.source==='demo'?'合成示例':'本地只读'}</span>
            {cfg.source!=='demo'&&<strong title={cfg.title}>{cfg.title}{cfg.sub?'/'+cfg.sub:''}</strong>}
            <span>{data.fileCount} 个文件</span><i/>
            {!!detected.length&&<span title={detected.join('、')}>{detected.length} 种序列</span>}
            <span>{data.expectedCount!=null?'应收 '+data.expectedCount+' 组':'未核对应收名单'}</span></div>
            <button title="重新扫描当前目录，保留本页人工选择" disabled={busy} onClick={()=>run(cfg,manual,true)} aria-label="重新扫描"><Icon n="reload"/></button>
          </div>}
          {error&&data&&!dialog&&<div role="alert" className="error">{error}</div>}
          {data?.warnings?.length>0&&<div className="hint">{data.warnings.join(' ')}</div>}
          {data&&<main>
            <section className="box roster">
              <div className="between"><h2>病例清单</h2><button disabled={!data.cases.length} onClick={copy} title="复制全部问题，含编号及相对路径"><Icon n="copy" size={14}/>复制问题</button></div>
              <div className="tools">
                <div className="tabs">{hdr.map((k,i)=><button key={k} className={k} aria-pressed={filter===k} onClick={()=>pickFilter(k)}>{text[i]} <b>{counts[k]}</b></button>)}</div>
                <div className="q"><Icon n="search"/><input placeholder="查编号" type="search" value={query} onChange={e=>{search(e.target.value);focus('');go(false)}}/></div>
              </div>
              <div className="scroller">
                <table><thead><tr><th>研究编号</th>{columns.length?columns.map(m=><th key={m}>{m}</th>):<th>影像</th>}<th>Mask</th><th>检查结果</th><th/></tr></thead>
                <tbody>{rows.map(r=><tr key={r.id} tabIndex={0} aria-selected={r===current} onClick={()=>select(r.id)} onKeyDown={e=>{if(e.key==='Enter')select(r.id)}}>
                  <td title={r.id}>{r.id}{patientId(r)&&<div className="note">PatientID {patientId(r)}</div>}<LocalLabels row={r} fields={data.labelFields}/></td>
                  {columns.length?columns.map(m=>{
                    const imgs=r.images.filter(i=>!unknownRole(i)&&(i.modality||'未知')===m)
                    return <td key={m} title={imgs.map(i=>i.path).join(' , ')||'未检出'}>{!imgs.length?<span className="dash">—</span>:imgs.some(i=>!isDicom(i)&&!i.shape?.length)?<span className="multi"><Icon n="warn"/></span>:imgs.length>1?<span className="multi">{imgs.length} 套</span>:<Icon n="check"/>}</td>
                  }):<td>{r.images.filter(i=>!unknownRole(i)).length}</td>}
                  <td>{!r.masks.length?r.images.some(i=>i.maskCandidate)?<span className="multi">候选</span>:<span className="dash">—</span>:r.masks.some(m=>m.state!=='ok'&&m.state!=='dicom')?<span className="multi"><Icon n="warn"/></span>:<Icon n="check"/>}</td>
                  <td><span className={'tag '+group(r)}>{label(r)}</span></td><td><Icon n="next" size={13}/></td>
                </tr>)}</tbody></table>
                {!rows.length&&<p className="empty">没有符合条件的记录</p>}
              </div>
              <footer>显示 {rows.length} / {data.cases.length} 组　·　按目录与文件名推断，需人工核对</footer>
            </section>
            {current?<Detail key={data.token+current.id} r={current} labelFields={data.labelFields} token={data.token} call={call} manual={manual} busy={busy} assign={assign} move={step=>select(rows[at+step].id)} at={at} total={rows.length} focusTable={()=>go(false)}/>:<div className="box empty">选择病例查看原图与标注</div>}
          </main>}
          {busy&&data&&!dialog&&<div className="toast" role="status">正在整理并核对文件…</div>}
          {notice&&!busy&&<div className="toast" role="status">{notice}</div>}
          {(!data||dialog)&&<DirectoryPicker busy={busy} err={error} call={call} close={dialog?()=>{open(false);fail('')}:null} submit={c=>run(c)}/>}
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
        ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id,order:28,label:()=>pluginTitle},()=> <Icon size={18}/>))
      }
    }
  }
})
