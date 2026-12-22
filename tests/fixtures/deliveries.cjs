// Three independent synthetic deliveries, derived only from the built-in demo.
const fs=require('node:fs'), path=require('node:path')
const demo=path.resolve(__dirname,'../../demo-data')
module.exports=function deliveries(base) {
  const roots=['初次交付','补交','处理结果'].map(dir=>path.join(base,dir))
  const [one,two,three]=roots
  function put(root,id,name,source,subject='P001') {
    const dir=path.join(root,id)
    fs.mkdirSync(dir,{recursive:true})
    const file=path.join(dir,name+'.nii.gz')
    fs.copyFileSync(path.join(demo,subject,(source||name)+'.nii.gz'),file)
    return file
  }
  const table=(root,rows)=>fs.writeFileSync(path.join(root,'labels.csv'),'case_id,outcome\n'+rows.join('\n')+'\n')
  for(const id of ['A001','A002','A003','A004']){
    put(one,id,'T1')
    if(id!=='A003')put(one,id,'T2')
  }
  put(one,'A001','T2_mask')
  table(one,['A001,1','A002,0','A003,1','A004,'])
  put(two,'A001','T2')
  for(const id of ['A003','A005']) {
    put(two,id,'T2')
    put(two,id,'T2_mask')
  }
  put(two,'A005','T1')
  table(two,['A004,0','A005,1'])
  for(const id of ['A001','A002','A004','A999'])put(three,id,'T2_pred','T2_mask',
    id==='A004'?'P004':'P002')
  return {one,two,three,put,table}
}
