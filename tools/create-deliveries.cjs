// Generate local synthetic deliveries only. Never write into an existing folder.
const fs=require('node:fs'),path=require('node:path')
const create=require('../tests/fixtures/deliveries.cjs')
const dest=path.resolve(process.argv[2]||'v07-demo')
if(fs.existsSync(dest))throw Error('目标已存在，请使用新的目录。')
fs.mkdirSync(dest)
const {one,two,three}=create(dest)
for(const dir of [one,two,three])console.log(dir)
