// Real DSH Web, synthetic CT data and scripted model decisions.
const assert=require('node:assert/strict')
const path=require('node:path')
const {execFileSync}=require('node:child_process')

module.exports=async function large({page,ask,turns,firstRequest,run,workspace,downloadCsv,hashFiles}){
  const base=path.join(workspace,'批次归档')
  execFileSync(process.env.DSH_RESEARCH_PYTHON||'python',['-B',path.join(__dirname,'dsh_large_fixture.py'),base,'4100'])
  const original=hashFiles(base)
  const pane=page.locator('.rd-report:visible')
  const button=name=>pane.getByRole('button',{name,exact:true})
  const current=n=>pane.getByText('当前 '+n+' / 4 组',{exact:true}).waitFor()
  const step=async(name,prompt,args,shown,reply,extra={})=>{
    const i=turns.push({name,prompt,args,shown,total:4,reply,...extra})-1
    const result=await ask(i)
    assert.ok(firstRequest[i].injected&&!firstRequest[i].tools.includes('pwsh'))
    assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC-|H5_|1\.2\.840|\.nii|slice1\.dcm/)
    return result
  }
  const first=await step('probe_imaging_layout',base+' 帮我整理一下数据',{},4,
    '整理了四组，一组全空，一组部分为空。两组标注编号待核。',{
      organize:p=>{
        assert.deepEqual([p.files,p.dicom,p.nifti,p.emptyDicom,p.emptyNifti],[4114,4110,4,4101,1])
        const l=p.levels[0]
        assert.deepEqual([l.groups,l.partialZeroGroups,l.zeroOnlyGroups],[4,1,1])
        assert.equal(p.levels[1].uidHints,4114)
        assert.doesNotMatch(JSON.stringify(p),/1\.2\.840|H5_split|slice1|SYNTHETIC-/)
        return {caseLevel:1,labelLevel:0,sequenceLevel:0}
      }})
  assert.deepEqual([first.dicomReviewMasks,first.dicomReviewGroups,first.confirmedPairGroups,
    first.dicomOverlayMasks,first.usableImageGroups],[2,2,0,0,2])
  await current(4)
  const empty=pane.locator('.rd-empty-files')
  await empty.filter({hasText:'零字节 4,102 个'}).waitFor()
  await pane.screenshot({path:path.join(run,'inventory-large.png')})
  await empty.locator('[data-value=zero_only]').click()
  await current(1)
  assert.match(await pane.locator('.rd-case strong').innerText(),/4_Site/)
  await empty.locator('[data-value=partial_zero]').click()
  await pane.locator('.rd-case strong').filter({hasText:'3_Site'}).waitFor()
  const partial=await step('describe_imaging_data','右侧现在显示的资料有几组？',{},1,'当前显示部分为空的一组。')
  assert.deepEqual([partial.emptyDicom,partial.emptyNifti,partial.usableImageGroups],[1,0,0])
  await empty.locator('[data-value=partial_zero]').click()
  await current(4)
  await empty.locator('[data-value=usable_image]').click()
  await current(2)
  await empty.locator('[data-value=usable_image]').click()
  await current(4)
  await step('filter_imaging_data','只看编号归属待核的标注。',{issue:'dicom_review',action:'replace'},2,
    '两组可以在右侧试叠加。')
  await current(2)
  const initial=await downloadCsv(page,'before-trial.csv')
  const [header,...rows]=initial.trim().split(/\r?\n/).map(line=>
    Array.from(line.matchAll(/"((?:[^"]|"")*)"/g),m=>m[1].replaceAll('""','"')))
  assert.equal(rows.length,2)
  for(const row of rows){
    assert.match(row[header.indexOf('标注 → 影像')],/→ 未指定（试叠加，归属待核）$/)
    assert.match(row[header.indexOf('DICOM 代表文件（相对路径）')],/slice1\.dcm/)
  }
  await button('查看试叠加').click()
  const viewer=pane.locator('.inspector .viewer')
  const toggle=pane.getByRole('switch',{name:'试叠加'})
  await viewer.locator('img:not(.overlay)').waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'),'false')
  assert.equal(await viewer.locator('img.overlay').count(),0)
  await toggle.click()
  await viewer.locator('img.overlay').waitFor()
  await viewer.getByText('试叠加 · 归属待核').waitFor()
  await pane.screenshot({path:path.join(run,'uncertain-trial.png')})
  await viewer.hover()
  await page.mouse.wheel(0,130)
  await viewer.locator('.v1').filter({hasText:'Z 3'}).waitFor()
  assert.equal(await pane.locator('.rd-manual,.inspector .undo').count(),0)
  assert.equal(await pane.getByRole('button',{name:/确认.*标注|设为主 ROI/}).count(),0)
  await pane.getByText('返回',{exact:true}).click()
  await current(2)
  assert.equal(await downloadCsv(page,'after-trial.csv'),initial)
  const summary=await step('describe_imaging_data','刚才的试叠加已经计入配对了吗？',{},2,'核对位置不会把它们算进配对。')
  assert.deepEqual([summary.dicomReviewMasks,summary.confirmedPairGroups],[2,0])
  assert.deepEqual(hashFiles(base),original)
  console.log('PASS weighted DICOM inventory, empty and partial filters, trial overlay, wheel, Agent, unchanged CSV and source hashes')
}
