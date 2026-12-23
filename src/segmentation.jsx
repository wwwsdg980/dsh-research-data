    function SegmentationPanel({data,read,run,busy}){
      const plan=data.dataset.segmentation
      const [sequence,select]=state(plan?.sequence||''),[phase,setPhase]=state(plan?.phase||'')
      const [message,tell]=state(''),[downloading,wait]=state(false)
      const series=[...new Set([...Object.keys(data.totals.modalityCounts),...data.dicomTypes])].filter(t=>t&&!['SEG','RTSTRUCT'].includes(t))
      const activePhases=Object.keys(phases).filter(p=>data.cases.some(c=>c.images.some(i=>i.phase===p)))
      const disabled=busy||downloading||!data.cases.length
      const visible=plan&&sequence===plan.sequence&&phase===plan.phase
      async function download(){
        wait(true);tell('')
        try{
          const job=await read('segmentationInput',{planId:plan.id})
          datasetDownload(job)
          tell('已请求下载任务。输入清单包含本机影像路径和病例编号。')
        }catch(e){tell(fmt(e))}finally{wait(false)}
      }
      return <section className="box rd-manage rd-segmentation" aria-label="分割交接">
        <h2>分割交接</h2>
        <p>从当前候选中挑出底图明确、还没有对应标注的病例。每组最多一套，保留原始文件。</p>
        <div className="row">
          <select aria-label="分割目标序列" disabled={busy} value={sequence} onChange={e=>select(e.target.value)}>
            <option value="">仅唯一底图</option>
            {series.map(mod=><option key={mod}>{mod}</option>)}
          </select>
          {!!activePhases.length&&<select aria-label="分割目标期相" disabled={busy} value={phase} onChange={e=>setPhase(e.target.value)}>
            <option value="">不限期相</option>
            {activePhases.map(p=><option key={p} value={p}>{phases[p]}</option>)}
          </select>}
          <button disabled={disabled} onClick={()=>run('prepareSegmentation',{sequence,phase})}>准备分割任务</button>
        </div>
        {visible&&<>
          <div className="rd-diff"><span>可处理 <b>{plan.tasks.length} 组</b></span><span>跳过 <b>{plan.skipped.length} 组</b></span></div>
          <details><summary>核对输入和跳过原因</summary>
            <div className="rd-file-diff">
              {plan.tasks.map(t=><div key={t.caseId}><b>{t.caseId}</b> · {t.sequence} {phaseTitle(t)} · {t.image}</div>)}
              {plan.skipped.map(t=><div key={t.caseId}>{t.caseId} · {t.reason}</div>)}
            </div>
          </details>
          {plan.tasks.length>0&&<>
            <div className="row">
              <button onClick={download} disabled={disabled}>下载分割任务 JSON</button>
              {plan.configured&&<button className="accent" disabled={disabled} onClick={()=>run('runSegmentation',{planId:plan.id})}>运行本机分割工具</button>}
            </div>
            <p className="note">{plan.configured?'运行会调用本机已配置的适配器，在独立目录生成标注。结果需登记并人工确认。':
              '未配置本机适配器。可下载含本机路径的输入清单，在外部处理后从「更新」登记结果。'}</p>
          </>}
          {message&&<p role="status">{message}</p>}
        </>}
      </section>
    }
