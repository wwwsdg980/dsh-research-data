// All paths are synthetic engine output. The catalog never touches the filesystem.
import assert from 'node:assert/strict'
import test from 'node:test'
import {createCatalog} from '../catalog.mjs'
import {registerCommands} from '../commands.mjs'

const ids = report => report.cases.map(c => c.id)
const labels = report => report.cases.map(c => c.directoryLabel || null)
const issue = code => ({code, message:'synthetic-only'})
function record(id, image=id+'/T2.nii.gz', mask=image.replace('.nii.gz','_mask.nii.gz')) {
  return {id, absent:false, issues:[],
    images:[{path:image, format:'NIfTI', modality:'T2', shape:[3,3,3]}],
    masks:mask ? [{path:mask,image,modality:'T2',state:'ok',labels:[1],nonzero:2}] : []}
}
function batch(cases, withTable=false) {
  return {cases, fileCount:cases.reduce((n,c)=>n+c.images.length+c.masks.length,0),
    warnings:[], isRoster:false, expectedCount:null,
    labelFields:withTable ? ['synthetic-only-outcome'] : [], labelCount:withTable ? 2 : 0,
    manifestName:withTable ? 'labels.csv' : ''}
}
function inventory(root) {
  if (root==='/demo') return batch([record('P001'),record('P002')])
  const cases = [
    record('HGG/P001'),record('LGG/P002'),
    record('HGG/P005','HGG/P005/T2.nii.gz',null),
    record('LGG/P006','LGG/P006_T2.nii.gz'),
    record('P007')
  ]
  for (const c of cases.slice(0,4)) c.folderGroup=c.id.split('/')[0]
  if (root==='/with-table') {
    cases[0].tableLabels=[false]
    cases[0].issues.push(issue('missing_label'))
    cases[4].tableLabels=[true]
  }
  return batch(cases,root==='/with-table')
}
function fixture(t, build=inventory) {
  const calls = []
  const service = createCatalog({async run({op,root}) {
    calls.push(op)
    return build(root)
  }}, async root=>root, '/demo')
  t.after(()=>service.close())
  let command
  registerCommands({commands:{register:def=>{command=def}}, workingDirectory:{}},service)
  function bind(sessionId) {
    const rpc = (method,args={}) => service.rpc(method,{sessionId,...args})
    const report = () => rpc('sessionReport')
    return {report,
      scan:(root='/synthetic-only')=>service.scan({sessionId,root}),
      describe:()=>service.describe({sessionId}),
      select:async args=>rpc('sessionFilter',{revision:(await report()).revision,...args}),
      issue:issue=>service.filter({sessionId,filter:{issue}}),
      command:rawInput=>command.handler({rawInput,agent:{session:{id:sessionId}}})}
  }
  return {calls,a:bind('synthetic-A'),b:bind('synthetic-B')}
}

test('scan automatically labels nested groups and cases with independent filename IDs', async t => {
  const {a,calls} = fixture(t)
  const summary = await a.scan()
  assert.deepEqual(summary,a.describe())
  assert.equal(summary.hasDirectoryLabels,true)
  assert.equal(summary.tableLabels,null)
  assert.deepEqual([summary.directoryLabels,summary.directoryClasses],[4,2])
  const report = await a.report()
  assert.equal(report.config.useDirectoryLabels,true)
  assert.deepEqual(labels(report),['HGG','LGG','HGG','LGG',null])
  assert.equal(report.directoryCoverage,4)
  assert.deepEqual(report.directoryOptions,[{value:'HGG',count:2},{value:'LGG',count:2}])
  assert.deepEqual([summary.pass,summary.miss,summary.review],[5,0,0])
  assert.doesNotMatch(JSON.stringify(summary),/P00\d|nii\.gz|synthetic-only/)
  assert.deepEqual(calls,['scan'])
})

test('single known groups and two distinct numeric or custom classes preserve raw strings locally', async t => {
  for (const groups of [['HGG'],['LGG'],['0','1'],['低风险组','高风险组']]) {
    const {a} = fixture(t,()=>batch(groups.flatMap(group=>[record(group+'/P003'),record(group+'/P004')])))
    const summary = await a.scan()
    assert.equal(summary.hasDirectoryLabels,true,groups.join('/'))
    assert.deepEqual([summary.directoryLabels,summary.directoryClasses],[groups.length*2,groups.length])
    assert.deepEqual(labels(await a.report()),groups.flatMap(g=>[g,g]))
    const filtered = await a.select({directoryLabel:groups[0],paired:['T2']})
    assert.deepEqual([filtered.shown,filtered.directoryLabels,filtered.directoryClasses],[2,2,1])
    assert.deepEqual(ids(await a.report()),[groups[0]+'/P003',groups[0]+'/P004'])
    assert.doesNotMatch(JSON.stringify([summary,filtered]),/风险组|P00\d|nii\.gz|synthetic-only/)
  }
})

test('conflicting top-level paths, absent rows and unclassified rows get no class', async t => {
  const {a} = fixture(t,()=>{
    const conflict = record('HGG/P008','HGG/P008/T2.nii.gz','LGG/P008/T2_mask.nii.gz')
    const absent = {id:'LGG/P009',absent:true,issues:[issue('absent_case')],images:[],masks:[]}
    const unknown = record('未分组','HGG/P010/T2.nii.gz')
    unknown.issues.push(issue('unclassified'))
    return batch([...inventory().cases,conflict,absent,unknown])
  })
  await a.scan()
  assert.deepEqual(labels(await a.report()).slice(-4),[null,null,null,null])
  assert.deepEqual([a.describe().directoryLabels,a.describe().directoryClasses],[4,2])
})

test('ordinary case, visit, center and split folders are not class labels', async t => {
  for (const paths of [
    ['P001','P002'],['P001/visit1','P002/visit1'],['中心A/P001','中心B/P002'],
    ['center1/P001','center2/P002'],['train/P001','test/P002'],['训练集/P001','验证集/P002'],
    ['低风险组/P001','低风险组/P002']
  ]) {
    const {a} = fixture(t,()=>batch(paths.map(id=>record(id))))
    const summary = await a.scan()
    assert.equal(summary.hasDirectoryLabels,false,paths.join(', '))
    const before = await a.report()
    assert.equal(before.config.useDirectoryLabels,false)
    assert.deepEqual(labels(before),[null,null])
    await assert.rejects(a.select({directoryLabel:paths[0].split('/')[0]}))
    assert.deepEqual(await a.report(),before)
  }
})

test('sessionFilter intersects class with verified pairs and clearing filters restores all groups', async t => {
  const {a,calls} = fixture(t)
  await a.scan()
  await a.select({paired:['T2']})
  assert.deepEqual(ids(await a.report()),['HGG/P001','LGG/P002','LGG/P006','P007'])
  await a.select({directoryLabel:'HGG'})
  assert.deepEqual(ids(await a.report()),['HGG/P001','HGG/P005'])
  const selected = await a.select({directoryLabel:'HGG',paired:['T2']})
  assert.deepEqual(ids(await a.report()),['HGG/P001'])
  assert.deepEqual([selected.shown,selected.directoryLabels,selected.directoryClasses],[1,1,1])
  assert.equal((await a.report()).directoryCoverage,4)
  await assert.rejects(a.select({directoryLabel:'unknown',paired:['T2']}))
  assert.deepEqual(ids(await a.report()),['HGG/P001'])
  await a.select({status:'all'})
  assert.deepEqual(labels(await a.report()),['HGG','LGG','HGG','LGG',null])
  assert.deepEqual(calls,['scan'])
})

test('has_label and missing_label use directory labels only in the absence of table fields', async t => {
  const {a} = fixture(t)
  await a.scan()
  assert.equal((await a.issue('has_label')).shown,4)
  await a.issue('missing_label')
  assert.deepEqual(ids(await a.report()),['P007'])

  const next = await a.scan('/with-table')
  assert.equal(next.hasDirectoryLabels,true)
  assert.deepEqual([next.shown,next.tableLabels,next.directoryLabels],[5,1,4])
  const report = await a.report()
  assert.deepEqual([report.labelCount,report.coverage,report.missingLabels],[2,[1],1])
  await a.issue('has_label')
  assert.deepEqual(ids(await a.report()),['P007'])
  await a.issue('missing_label')
  assert.deepEqual(ids(await a.report()),['HGG/P001'])
  await a.select({status:'all'})
  assert.equal(a.describe().tableLabels,1)
  assert.deepEqual((await a.report()).cases.map(c=>c.tableLabels),[[false],undefined,undefined,undefined,[true]])
})

test('a new batch redetects classes and rejects stale or foreign revisions without affecting other sessions', async t => {
  const {a,b} = fixture(t)
  await a.scan()
  await b.scan()
  const old = (await a.report()).revision
  await a.select({directoryLabel:'HGG'})
  const current = (await a.report()).revision
  assert.notEqual(current,old)
  await assert.rejects(a.select({revision:old,directoryLabel:'LGG'}))
  await assert.rejects(b.select({revision:current,directoryLabel:'HGG'}))
  assert.equal(b.describe().shown,5)
  assert.equal(a.describe().shown,2)
  await b.select({directoryLabel:'LGG'})
  const next = await a.scan('/demo')
  assert.equal(next.hasDirectoryLabels,false)
  assert.deepEqual(labels(await a.report()),[null,null])
  assert.deepEqual((await a.report()).filters,[])
  await assert.rejects(a.select({directoryLabel:'HGG'}))
  assert.deepEqual(ids(await b.report()),['LGG/P002','LGG/P006'])
  assert.equal(b.describe().hasDirectoryLabels,true)
})

test('/imaging 标签 HGG selects existing labels without rescanning', async t => {
  const {a,calls} = fixture(t)
  await a.scan()
  const response = await a.command('标签 HGG')
  assert.equal(response.kind,'success')
  assert.doesNotMatch(response.text,/P00\d|nii\.gz/)
  assert.deepEqual(ids(await a.report()),['HGG/P001','HGG/P005'])
  assert.equal((await a.command('标签 unknown')).kind,'error')
  assert.equal(a.describe().shown,2)
  assert.deepEqual(calls,['scan'])
})
