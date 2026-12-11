
// Apply the saved global theme before the first paint; theme.js mounts the picker later.
(function(){
 var key='mist',color='#5b7cfa',presets=['mist','sky','mint','rose','paper','ink','plain'];
 try{key=localStorage.getItem('ticket-theme')||key;color=localStorage.getItem('ticket-theme-custom')||color;}catch(_){}
 var query=new URLSearchParams(location.search).get('theme');
 if(query){if(query.charAt(0)==='#'){key='custom';if(/^#[0-9a-fA-F]{6}$/.test(query))color=query;}else if(presets.indexOf(query)!==-1)key=query;}
 if(key!=='custom'&&presets.indexOf(key)===-1)key='mist';
 document.documentElement.setAttribute('data-theme',key);
 if(key==='custom'){if(!/^#[0-9a-fA-F]{6}$/.test(color))color='#5b7cfa';document.documentElement.style.setProperty('--bg-accent',color);document.documentElement.style.setProperty('--bg-base','color-mix(in oklab, '+color+' 5%, #f6f7f9)');}
})();
