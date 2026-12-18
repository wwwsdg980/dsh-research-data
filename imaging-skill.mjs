import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'

const resource = new URL('./skills/imaging-curation/SKILL.md',import.meta.url)
const entry = {
  name:'imaging-curation',provider:'research-data-imaging',source:'bundled',
  description:'在 DSH 中理解科研影像目录和命名，按病例、分类标签、序列与 Mask 建立本地只读清单，并用对话复核和筛选。',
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
