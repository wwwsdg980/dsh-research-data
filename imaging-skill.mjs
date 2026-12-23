import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'

const resource = new URL('./skills/imaging-curation/SKILL.md',import.meta.url)
const entry = {
  name:'imaging-curation',provider:'research-data-imaging',source:'bundled',
  description:'理解多中心科研影像目录、病例、检查、期相、标签、标注与数据划分，在右栏核对影像组学和深度学习实验前的数据。支持纠正、试算、筛选、复核后追问及导出。',
  invocation:{modelInvocable:true,userInvocable:true},
  resourceBase:{kind:'directory',path:fileURLToPath(new URL('.',resource))}
}

export function registerImagingSkill(ctx) {
  ctx.skills.registerProvider(()=>({
    name:entry.provider,
    async list(){ return [{...entry,rank:600,locator:resource}] },
    async get(){
      const raw=await readFile(resource,'utf8')
      return {...entry,content:raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,'').trim()}
    }
  }))
}
