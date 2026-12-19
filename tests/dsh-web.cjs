const {chromium}=require('playwright-core')
const {spawn}=require('node:child_process')
const path=require('node:path'),fs=require('node:fs')
const assert=require('node:assert/strict')
const base=path.resolve(process.env.DSH_RESEARCH_HOME||'')
const folder=[
  process.env.DSH_RESEARCH_INSTALL,
  process.env.DSH_RESEARCH_CLI && path.resolve(path.dirname(process.env.DSH_RESEARCH_CLI),'../../../..'),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'Programs','DeepSeek Harness'),
  process.env.ProgramFiles && path.join(process.env.ProgramFiles,'DeepSeek Harness'),
  'D:/Programs/DeepSeek Harness'
].find(d=>d && fs.existsSync(path.join(d,'DeepSeek Harness.exe')))
if(!folder)throw Error('Set DSH_RESEARCH_INSTALL to the folder containing DeepSeek Harness.exe.')
const exe=path.join(folder,'DeepSeek Harness.exe')
if(!process.env.DSH_RESEARCH_HOME||!fs.existsSync(path.join(base,'profiles/web/package.json')) ||
   path.resolve(require('node:os').homedir(),'.dsh')===base) throw Error('Prepare an isolated profile with Start-DSH.cmd --verify first.')
process.env.DSH_HOME=base
process.chdir(base)
const server=spawn(exe,['--expose-internals',path.join(folder,'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'),'web','--host','127.0.0.1','--port','0','--no-open'],{
  cwd:base,windowsHide:true,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}})
function clean(t){return String(t).replace(/([?&]token=)[^&\s"']+/g,'$1[redacted]').slice(0,670)}
server.stderr.on('data',s=>{if(!String(s).includes('token='))console.log(clean(s))})
async function go(){
  let browser
  try{
    const url=await new Promise((done,err)=>{
      const timer=setTimeout(()=>err(Error('no local URL received')),40000)
      server.once('error',e=>{clearTimeout(timer);err(e)})
      const detect=s=>{const match=String(s).match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+/);if(match){clearTimeout(timer);done(match[0])}}
      server.stdout.on('data',detect);server.stderr.on('data',detect)
    })
    browser=await chromium.launch({channel:'chrome',headless:true})
    const page=await browser.newPage({viewport:{width:1440,height:920},acceptDownloads:true})
    page.setDefaultTimeout(8500)
    page.on('pageerror',e=>console.log('ui error',clean(e.message)))
    page.on('console',m=>{if(['error','warning'].includes(m.type())&&!m.text().includes('token='))console.log('web',clean(m.text()).slice(0,180))})
    await page.route('**/*',r=>r.request().url().startsWith(new URL(url).origin+'/')||r.request().url().startsWith('data:')?r.continue():r.abort())
    await page.goto(url,{waitUntil:'domcontentloaded'})
    const find=t=>page.getByText(t,{exact:true})
    // A cold isolated profile can mount the preview notice after the sidebar.
    // Only the initial presence check is optional on subsequent launches.
    const appeared=(item,timeout)=>item.waitFor({timeout}).then(()=>true,e=>{
      if(e.name==='TimeoutError')return false
      throw e
    })
    const proceed=find('继续'), start=find('开始使用')
    if(await appeared(proceed,12000)){
      await proceed.click()
      await proceed.waitFor({state:'hidden'})
    }
    if(await appeared(start,2500)){
      await page.keyboard.press('Escape')
      await start.waitFor({state:'hidden'})
    }
    await page.getByText('影像数据集盘点',{exact:true}).first().click()
    const scope=page.locator('.rd-root')
    await scope.getByRole('heading',{name:'影像数据集盘点',exact:true}).waitFor()
    await scope.locator('.rd-independent').filter({hasText:'独立复核页'}).waitFor()
    await scope.locator('tbody tr').first().waitFor()
    await scope.locator('img.overlay').waitFor()
    await page.screenshot({path:'dsh-main.png'})
    const initial=page.waitForEvent('download')
    await find('导出清单').click()
    await (await initial).saveAs(path.join(base,'initial.csv'))
    console.log('opened',await scope.locator('tbody tr').count(),(await scope.locator('.tabs').innerText()).replace(/\s+/g,' '))
    assert.equal(await scope.locator('tbody tr').count(),9)
    const item=id=>scope.getByText(id,{exact:true}).first().click()
    await scope.getByRole('switch').click()
    assert.equal(await scope.locator('img.overlay').count(),0)
    await scope.locator('input[type=range]').fill('8')
    await scope.getByText('8 / 25',{exact:true}).waitFor()
    await item('P004')
    await scope.getByText(/11\.5 mm/).waitFor()
    await scope.locator('.viewer img').first().waitFor()
    assert.equal(await scope.getByRole('switch').isDisabled(),true)
    await page.screenshot({path:'dsh-grid.png'})
    await item('P006')
    assert.equal(await scope.locator('#rd-choose option').count(),3)
    await scope.locator('#rd-choose').selectOption('P006/T2_b.nii.gz')
    await scope.locator('.viewer img').first().waitFor()
    await page.screenshot({path:'dsh-pair.png'})
    await item('确认并复查')
    await scope.getByText(/人工指定）/).waitFor()
    await scope.locator('img.overlay').waitFor()
    assert.equal(await scope.locator('.tabs .pass b').innerText(),'4')
    const dl=page.waitForEvent('download')
    await item('导出清单')
    const dest=path.join(base,'export.csv')
    await (await dl).saveAs(dest)
    const csv=fs.readFileSync(dest,'utf8')
    assert.ok(csv.includes('P006/T2_b.nii.gz')&&csv.includes('P009'))
    await item('撤销人工指定')
    await scope.locator('#rd-choose').waitFor()
    await scope.locator('.tabs .miss').click()
    assert.equal(await scope.locator('tbody tr').count(),3)
    await scope.locator('input[type=search]').fill('P009')
    assert.equal(await scope.locator('tbody tr').count(),1)
    await item('选择数据')
    await scope.locator('#rd-src').waitFor()
    await page.screenshot({path:'dsh-options.png'})
    await scope.locator('#rd-name').fill('not-found.csv')
    await item('开始检查')
    await scope.getByRole('alert').waitFor()
    await scope.locator('#rd-name').fill('')
    await item('开始检查')
    await scope.getByText('无应收名单',{exact:true}).waitFor()
    assert.equal(await scope.locator('tbody tr').count(),8)
    await item('选择数据')
    await scope.locator('#rd-name').fill('expected.csv')
    await item('开始检查')
    await scope.locator('img.overlay').waitFor()
    await page.setViewportSize({width:1024,height:760})
    await page.screenshot({path:'dsh-small.png'})
    console.log('PASS: DSH sidebar, real RPC, overlay, slice, grid, manual selection, CSV, undo, filter, settings, rescan')
  }catch(e){
    console.log('FAILED:',clean(e.message))
    const page=browser?.contexts()[0]?.pages()[0]
    if(page){
      console.log(clean(await page.locator('body').innerText()))
      await page.screenshot({path:'dsh-debug.png'})
    }
    process.exitCode=1
  }finally{
    await browser?.close()
    server.kill()
  }
}
go()
