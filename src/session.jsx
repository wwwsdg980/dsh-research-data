    // The right rail belongs to the foreground conversation. Both agent tools
    // and local commands publish to the same small, session-scoped status RPC.
    function registerSession(ctx,call,Report){
      const rail=ctx.sidebarRight, id='dsh-research-data/report', kind='researchData'
      const title=()=>'影像清单'
      const listeners=new Set(), reports=new Map()
      const subscribe=fn=>{ listeners.add(fn); return ()=>listeners.delete(fn) }
      const useStatus=sessionId=>React.useSyncExternalStore(subscribe,()=>reports.get(sessionId))

      function reveal(sessionId,revision){
        if(rail.mounted.getSnapshot()!==sessionId)return
        rail.openTab(kind,{params:{revision}})
      }

      function Tab({sessionId,useTabInfo}){
        const {tab}=useTabInfo()
        const status=useStatus(sessionId)
        const revision=status===undefined ? tab.navigation.params?.revision||'' : status?.revision||''
        if(!status && tab.navigation.params?.revision==='library')
          return <LibraryStart call={call} sessionId={sessionId}/>
        return <Report key={sessionId} call={call} sessionId={sessionId} revision={revision} progress={status?.progress}
          isForeground={()=>rail.mounted.getSnapshot()===sessionId&&!document.hidden}/>
      }

      function Reopen({sessionId}){
        const status=useStatus(sessionId)
        return <button type="button" aria-label={status?title():'本机数据集库'} title={!status?'打开本机数据集库':status.planning?'查看目录结构':status.loading?'正在本机检查影像':'打开影像清单 · 显示 '+status.shown+' / '+status.total+' 组'}
          style={{display:'inline-flex',alignItems:'center',justifyContent:'center',width:28,height:28,
            padding:0,border:0,borderRadius:7,color:'inherit',background:'transparent',cursor:'pointer'}}
          onClick={()=>reveal(sessionId,status?.revision||'library')}><Icon n="stack" size={17}/></button>
      }

      ctx.effect(()=>ctx.sidebarRightTabs.register({id,kind,title}))
      const body='sidebar.right.pane.tab', header='conversation.session.header.utilities'
      ctx.slots.inject(body,()=>ctx.slots.register({name:body,key:id},Tab))
      ctx.slots.inject(header,()=>ctx.slots.register({name:header,id,order:25},Reopen))

      function accept(sessionId,status){
        const previous=reports.get(sessionId)
        if(previous?.revision===status?.revision){
          if(JSON.stringify(previous?.progress)!==JSON.stringify(status?.progress)){
            reports.set(sessionId,status)
            for(const update of listeners)update()
          }
          return
        }
        if(status){
          // A closed tab stays closed until a *new* result, including on reload.
          // Never put a data path, case identifier or report in browser storage.
          const key=id+':shown:'+sessionId
          let seen=false
          try{ seen=sessionStorage.getItem(key)===status.revision }catch{}
          // If already visible, update the mounted body without stealing focus.
          if(!seen && !(rail.isExpanded() && rail.active()?.kind===kind)){
            reveal(sessionId,status.revision)
          }
          try{ sessionStorage.setItem(key,status.revision) }catch{}
        }
        reports.set(sessionId,status)
        for(const update of listeners)update()
      }

      ctx.effect(()=>{
        let timer, generation=0
        function follow(){
          clearTimeout(timer)
          const epoch=++generation, sessionId=rail.mounted.getSnapshot()
          if(!sessionId || document.hidden)return
          const current=()=>epoch===generation && !document.hidden && rail.mounted.getSnapshot()===sessionId
          let delay=1200
          async function refresh(){
            if(!current())return
            try{
              const status=await call('sessionStatus',{sessionId})
              if(!current())return
              accept(sessionId,status)
              delay=1200
            }catch{
              // Retain the last known result across brief Host disconnects.
              delay=Math.min(delay*2,12000)
            }
            if(current())timer=setTimeout(refresh,delay)
          }
          // Defer until DSH has committed the selected session's rail surface.
          timer=setTimeout(refresh,0)
        }
        const unsubscribe=rail.mounted.subscribe(follow)
        document.addEventListener('visibilitychange',follow)
        follow()
        return ()=>{
          generation++
          clearTimeout(timer)
          unsubscribe()
          document.removeEventListener('visibilitychange',follow)
        }
      })
    }
