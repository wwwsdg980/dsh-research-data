const path=require('node:path')
const {execFileSync}=require('node:child_process')

module.exports=function review(dir) {
  const root=path.join(dir,'review')
  execFileSync(process.env.DSH_RESEARCH_PYTHON || (process.platform==='win32'?'python.exe':'python3'),
    ['-I','-B',path.join(__dirname,'materialize.py'),root],{windowsHide:true})
  return n=>path.join(root,String(n).padStart(2,'0'))
}
