// One structured offer presentation shared by preview and actual messaging.
function seatNames(names){
  const seats=names.map(name=>/^(\d+)排(\d+)(?:座|列)$/.exec(name));
  return seats.length&&seats.every(s=>s&&s[1]===seats[0][1])?`${seats[0][1]}排${seats.map(s=>s[2]).join('、')}座`:names.join('、');
}
export function offerReply(offer){
  const options=offer.options||[];
  const rows=options.map(o=>`${o.label==='selected'?'':o.label+'：'}${seatNames(o.names)}，${o.quantity}张${Number.isSafeInteger(o.total_price_cents)?'共'+(o.total_price_cents/100).toFixed(2)+'元。':'待核价'}`);
  const show=offer.show;
  if(show?.film_name&&Number.isFinite(show.start_time_ms)){
    const time=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(show.start_time_ms));
    rows.unshift(`${show.cinema_name?show.cinema_name+' ':''}《${show.film_name}》${time}${show.hall_name?' '+show.hall_name:''}`);
  }
  const definite=options.every(o=>Number.isSafeInteger(o.total_price_cents));
  const labels=options.map(o=>o.label==='selected'?'确认':o.label).join('/');
  if(!definite)rows.push(`回复${labels}先选座，核价后再确认金额。`);
  else if(options.length===1&&options[0].label!=='selected'){const count=['','一','两','三','四','五','六'][options[0].quantity]||options[0].quantity;rows.push(`这${count}张可以吗？`);}
  else if(options.length>1)rows.push('你看哪组位置合适？');
  return rows.join('\n');
}
