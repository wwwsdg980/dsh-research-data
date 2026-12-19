// Same DSH Web fixture as dsh-chat.cjs. Only the model's tool choices are scripted.
const assert=require('node:assert/strict')
const path=require('node:path')
const review=require('./fixtures/review.cjs')

module.exports=async function corrections({page,ask,turns,workspace,downloadCsv,run}) {
  const sample=review(workspace)
  const pane=page.locator('.rd-report')
  const step=(prompt,reply,shown,extra={})=>ask(turns.push({prompt,reply,shown,total:shown,...extra})-1)
  const organize=(prompt,reply,plan={},n=2)=>step(prompt,reply,n,{
    name:'probe_imaging_layout',args:{},organize:()=>({caseLevel:1,labelLevel:0,...plan})})
  const open=(i,plan,n)=>organize('帮我整理一下 '+sample(i)+' 这个文件夹，在右侧展示。','已盘点样本'+i+'。',plan,n)
  const basis=async text=>{
    await pane.locator('.rd-basis').filter({hasText:text}).waitFor({state:'attached'})
    const details=pane.locator('.rd-breakdown')
    if(!await details.evaluate(el=>el.open))await details.locator('summary').click()
    await pane.locator('.rd-basis').filter({hasText:text}).waitFor()
  }
  const start=await open(8)
  assert.equal(start.maskCandidates,4)
  await pane.getByText('当前 2 / 2 组',{exact:true}).waitFor()
  const a=await organize('仅动脉期的瘤体算作标注，其他先保留待定。','只确认两份动脉期标注。',{
    roleRules:[{phase:'arterial',word:'瘤体',role:'mask'}]})
  assert.deepEqual([a.maskCandidates,a.masks,a.arterialPairGroups,a.venousPairGroups],[2,2,2,0])
  await basis('动脉期 瘤体 → Mask')
  await page.screenshot({path:path.join(run,'scope-064.png')})
  const undo=await organize('撤销刚才的用途纠正。','已恢复四份待确认。',{undoCorrection:true})
  assert.deepEqual([undo.masks,undo.maskCandidates],[0,4])
  await pane.locator('.rd-basis').filter({hasText:'瘤体 → Mask'}).waitFor({state:'detached'})
  const b=await open(9)
  assert.equal(b.branchesPerCase,3)
  assert.equal(b.phaseGroups,0)
  const c=await organize('A 平扫，B 动脉，C 静脉。','已按项目期相重新盘点。',{
    phaseRules:['plain','arterial','venous'].map((phase,i)=>({level:2,folder:'ABC'[i],phase}))})
  assert.deepEqual([c.arterialGroups,c.venousGroups,c.dualPhaseGroups,c.pendingStudyGroups],[2,2,0,2])
  await basis(/A → 平扫.*B → 动脉期.*C → 静脉期/)
  const hypothetical=await step('如果要求同次检查双期呢？','试算零组，清单保持不变。',0,{
    name:'simulate_imaging_data',args:{phase:'dual'},total:2})
  assert.equal(hypothetical.currentShown,2)
  assert.equal((await downloadCsv(page,'trial.csv')).trim().split(/\r?\n/).length,3)
  const d=await open(10,{},3)
  assert.deepEqual([d.received,d.tableMatched,d.tableFilled,d.tableUnmatched,d.tableBlank],[3,2,2,1,0])
  await pane.locator('.rd-table').filter({hasText:/匹配 2 组.*未匹配 1 组.*未填 0 组.*已填 2\/3/s}).waitFor()
  await step('只保留没匹配到病例表的，还有多少组？','当前清单剩一组。',1,{
    name:'filter_imaging_data',args:{issue:'unmatched_table'},total:3})
  const csv=await downloadCsv(page,'unmatched.csv')
  assert.match(csv,/P003/)
  assert.doesNotMatch(csv,/P001|P002/)
  await pane.getByText('当前 1 / 3 组',{exact:true}).waitFor()
  console.log('PASS DSH Web scoped correction, undo, phase aliases, read-only trial, coverage and immediate export')
}
