import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'

const resource = new URL('./skills/imaging-curation/SKILL.md',import.meta.url)
const entry = {
  name:'imaging-curation',provider:'research-data-imaging',source:'bundled',
  description:'理解和纠正科研影像目录、病例、序列、标注和标签，在右栏盘点。支持查询、假设试算、明确筛选、复核后追问及导出。',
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
