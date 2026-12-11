const code=new URLSearchParams(location.hash.slice(1)).get('code');
history.replaceState(null,'',location.pathname);
try{
  if(!code)throw Error('请先在鱼麦多插件中点击“在浏览器打开”，完成连接后即可直接使用独立网址。');
  const response=await fetch('api/browser-session/exchange',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code}),credentials:'same-origin',redirect:'error'});
  const result=await response.json();
  if(!response.ok||!result.ok)throw Error(result.error||'连接未完成，请从鱼麦多插件重新打开。');
  if(!/^\/agent-console\/web\/(?:shops|assistant|replies|qa|rules|quotes|orders|operations|features)$/.test(result.location))throw Error('连接目标无效，请重新打开。');
  location.replace(result.location);
}catch(error){document.querySelector('#title').textContent='当前浏览器尚未连接';document.querySelector('#status').textContent=error.message;}
