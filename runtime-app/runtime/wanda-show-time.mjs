// API timestamps are authoritative; the model never needs millisecond arithmetic.
export function wandaLocalTime(start){
 if(!Number.isFinite(start)||!Number.isFinite(new Date(start).getTime()))return null;
 const parts=Object.fromEntries(new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(start)).map(p=>[p.type,p.value]));
 const date=`${parts.year}-${parts.month}-${parts.day}`,time=`${parts.hour}:${parts.minute}`;
 return {date,time,local_datetime:`${date} ${time}`,time_zone:'Asia/Shanghai'};
}

export function canonicalWandaRequest(request){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(request?.date||'')||!/^\d{2}:\d{2}$/.test(request?.time||''))return null;
 const stamp=Date.parse(`${request.date}T${request.time}:00+08:00`),actual=wandaLocalTime(stamp);
 return actual?.date===request.date&&actual.time===request.time?{date:request.date,time:request.time,start_time_ms:stamp}:{date:request.date,time:request.time,invalid:true};
}

export function resolveWandaShowTime(request,selected,directory,now=Date.now()){
 const wanted=canonicalWandaRequest(request);
 if(!wanted)return {status:'unrestricted',show:selected};
 if(wanted.invalid)return {status:'mismatch',requested:wanted,selected,candidates:[]};
 const matches=s=>{const p=wandaLocalTime(s?.start_time_ms);return p?.date===wanted.date&&p.time===wanted.time;};
 if(matches(selected))return {status:'matched',show:selected,requested:wanted};
 const candidates=selected?.film_id&&selected?.hall_name?(directory||[]).filter(s=>String(s.film_id)===String(selected.film_id)&&s.hall_name===selected.hall_name&&matches(s)&&s.start_time_ms>now):[];
 if(candidates.length===1)return {status:'corrected',show:candidates[0],previous:selected,requested:wanted};
 return {status:'mismatch',requested:wanted,selected,candidates:candidates.map(s=>({...s,...wandaLocalTime(s.start_time_ms)}))};
}
