export async function mountManualSessions(api){
  await window.consoleContext?.ready;
  const host=document.createElement('section');host.className='card';host.id='agent-manual-sessions';
  const heading=document.createElement('div');heading.className='card-head';heading.textContent='会话人工接管';
  const body=document.createElement('div');body.className='card-body';
  const reload=document.createElement('button');reload.className='btn';reload.textContent='刷新会话';reload.type='button';
  const note=document.createElement('p');note.setAttribute('role','status');note.textContent='接管后暂停新的 Agent 操作，已提交操作继续收集回执。0小时表示等待手动恢复。';
  const list=document.createElement('div');body.append(reload,note,list);host.append(heading,body);document.querySelector('main').append(host);
  async function refresh(){
    reload.disabled=true;
    try{
      const result=await api.read(await api.call('manual-sessions'));list.replaceChildren();
      if(!result.sessions.length){list.textContent='当前店铺暂无 Agent 会话。';return;}
      for(const session of result.sessions){
        const row=document.createElement('div');row.className='row';const label=document.createElement('span');
        label.textContent='买家 '+session.buyer_id+' · '+(session.human?'人工接管':'Agent 接待')+(session.human&&session.expires_at?' · '+new Date(session.expires_at).toLocaleString('zh-CN')+' 恢复':'');
        const action=document.createElement('button');action.className='btn';action.type='button';action.textContent=session.human?'恢复 Agent':'人工接管';
        action.onclick=async()=>{action.disabled=true;try{await api.read(await api.call('manual-sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({session_scope:session.scope,human:!session.human})}));note.textContent='操作已保存。';await refresh();}catch(error){note.textContent=error.message+'；请刷新核对，未自动重试。';}};
        row.append(label,action);list.append(row);
      }
    }catch(error){list.textContent='会话读取失败：'+error.message;}finally{reload.disabled=false;}
  }
  reload.onclick=refresh;await refresh();
}
