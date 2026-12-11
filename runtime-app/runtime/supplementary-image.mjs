// Carry demand only between images of the same actual show. This never carries a price,
// offer, purchase confirmation, order binding, inventory or execution authority.
const sceneHeld=s=>s.human||['bound_order','order_context','order_lookup','order_notice','after_sale_context','confirmation','confirmed_purchase'].some(k=>s[k])
 ||Object.values(s.operations||{}).some(o=>!['failed','cancelled'].includes(o.status))
 ||[s.price_probe,...(s.probe_history||[])].some(p=>p&&!['failed','cancelled','released','resolved','not_started','not_submitted'].includes(p.status));
export function captureSupplementaryScene(state,message,blocked,now=Date.now()){
 const q=state.request,show=state.verified_show,at=Date.parse(state.updated_at);
 if(!message.image||message.text?.trim()||blocked||sceneHeld(state)||state.source?.provider!=='wanda'||!state.task_image?.message_id||state.task_image.task_id!==state.task_id
  ||!q?.city_name||!q.cinema_name||!q.movie||!q.date||!q.time||!show?.showtime_id||!Number.isFinite(show.start_time_ms)||show.start_time_ms<=now
  ||q.date!==show.date||q.time!==show.time||q.movie!==show.film_name
  ||!Number.isFinite(at)||at>now+2000||now-at>120000||String(show.cinema_id)!==String(state.source.cinema_id)
  ||state.offers?.some(o=>o.task_id===state.task_id&&['draft','queued','delivered'].includes(o.status)))return null;
 return structuredClone({task_id:state.task_id,source_image_id:state.task_image.message_id,request:q,captured_at:now});
}
export function restoreSupplementaryScene(state,prior,value,now=Date.now()){
 const f=value?.facts,q=prior?.request,n=v=>String(v||'').normalize('NFKC').replace(/[\s（）()]/gu,''),r=state.request;
 if(!q||sceneHeld(state)||now-prior.captured_at>120000||prior.captured_at>now+2000||value.selection_intent_schema_version!==1||value.selection_intent
  ||!f||f.date||f.time||f.hall||f.quantity!=null||!Array.isArray(f.seats)||f.seats.length||r.date||r.time||r.selected_seats?.length
  ||n(f.city)!==n(q.city_name)||n(f.cinema)!==n(q.cinema_name)||n(f.movie)!==n(q.movie)
  ||r.city_name&&n(r.city_name)!==n(q.city_name)||r.cinema_name&&n(r.cinema_name)!==n(q.cinema_name)||r.movie&&n(r.movie)!==n(q.movie))return false;
 const raw=String(f.raw_text||''),parts=q.date.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
 const dates=[...raw.matchAll(/(?<!\d)(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/gu)];
 if(!parts||!dates.some(d=>(!d[1]||d[1]===parts[1])&&Number(d[2])===Number(parts[2])&&Number(d[3])===Number(parts[3]))
  ||[...raw.matchAll(/(?<!\d)(\d{4})(?:年|[-/])/gu)].some(d=>d[1]!==parts[1])
  ||!raw.includes('散场')||(raw.match(/\d{1,2}:\d{2}/gu)||[]).length<3)return false;
 for(const field of ['city_name','cinema_name','movie','date','time','hall']){
  r[field]=q[field];state.provenance[field]={source:'prior_verified_show_demand',task_id:state.task_id,source_task_id:prior.task_id,source_image_id:prior.source_image_id,value:q[field]};
 }
 // Only scene demand is restored. Require a fresh directory/seat/price read.
 state.source=null;state.mapping=null;state.verified_show=null;state.quote=null;state.seat_result=null;state.seat_map=null;
 state.supplementary_scene_context={task_id:state.task_id,source_task_id:prior.task_id,source_image_id:prior.source_image_id,date:q.date,time:q.time,transactions_authorized:false};
 state.requirement_version++;return true;
}
export function captureImageSelection(state,message,blocked,now=Date.now()){
 const r=state.request,show=state.verified_show;
 if(!message.image||message.text?.trim()||blocked||state.source?.provider!=='wanda'
  ||!Number.isInteger(r?.quantity)||r.quantity<1||r.quantity>6||!Array.isArray(r.selected_seats)||r.selected_seats.length!==r.quantity
  ||new Set(r.selected_seats).size!==r.quantity||r.selected_seats.some(n=>typeof n!=='string'||!/^\d{1,3}排\d{1,3}[座列]$/.test(n))
  ||!state.source.cinema_id||!show?.showtime_id||!Number.isFinite(show.start_time_ms)||!r.movie||!r.date||!r.time
  ||!state.provenance?.selected_seats?.source)return null;
 return structuredClone({task_id:state.task_id,request:r,show,cinema_id:String(state.source.cinema_id),provenance:state.provenance,source_image_id:state.task_image?.message_id});
}

export function restoreImageSelection(state,prior,selectionEdited=false){
 const r=state.request,show=state.verified_show;
 if(!prior||selectionEdited||r.selected_seats?.length||state.source?.provider!=='wanda'
  ||state.bound_order||state.order_context?.order_id||state.confirmation?.purchase_confirmed
  ||(state.related_orders||[]).some(o=>o.paid&&o.buyer_verified)
  ||(state.operations||[]).some(o=>['pending','running','unknown'].includes(o.status))
  ||['pending','unknown','price_ready'].includes(state.price_probe?.status)
  ||String(state.source.cinema_id)!==prior.cinema_id||String(show?.cinema_id)!==prior.cinema_id
  ||String(show?.showtime_id)!==String(prior.show.showtime_id)||show.start_time_ms!==prior.show.start_time_ms
  ||r.date!==prior.request.date||r.time!==prior.request.time||r.movie!==prior.request.movie
  ||prior.show.film_id&&show.film_id!==prior.show.film_id
  ||r.quantity!=null&&r.quantity!==prior.request.quantity||r.relative_direction||r.anchor_seat
  ||r.requested_row&&r.requested_row!==prior.request.requested_row)return false;
 r.quantity=prior.request.quantity;r.selected_seats=[...prior.request.selected_seats];state.requirement_version++;
 state.provenance={...state.provenance,quantity:{...prior.provenance.quantity,source:'same_show_supplementary_image',source_task_id:prior.task_id},selected_seats:{...prior.provenance.selected_seats,source:'same_show_supplementary_image',source_task_id:prior.task_id}};
 state.supplementary_selection={source_task_id:prior.task_id,source_image_id:prior.source_image_id,task_id:state.task_id,transactions_authorized:false};
 return true;
}


// Preserve demand across a verified cinema-detail supplement, never a quote or
// purchase authority. A different scene image still starts a fresh inquiry.
export function captureCinemaDetailContext(state,message,blocked,now=Date.now()){
 const q=state.request,r=state.recognition,age=now-Date.parse(state.updated_at);
 if(!message.image||blocked||sceneHeld(state)||state.manual_terms_boundary?.task_id===state.task_id
  ||!state.task_image||r?.match_level!=='EXACT'||!r.cinema?.id||!r.cinema?.city
  ||!q?.city_name||!q.cinema_name||!q.movie||!q.date||!q.time||!Number.isFinite(age)||age< -2000||age>900000
  ||(state.offers||[]).some(o=>o.task_id===state.task_id))return null;
 return structuredClone({request:q,recognition:r,image:state.task_image,provenance:state.provenance,at:now});
}
export function restoreCinemaDetailContext(state,prior,value,now=Date.now()){
 const f=value?.facts,q=prior?.request,normalize=v=>String(v||'').normalize('NFKC').replace(/[\s（）()_]/gu,'');
 if(!q||sceneHeld(state)||now-prior.at>900000||!f||f.movie||f.date||f.time||f.hall||f.quantity!=null||f.seats?.length||value.selection_intent
  ||!/(?:影院详情|影城详情|影院服务)/u.test(f.raw_text||''))return false;
 const visible=normalize(f.cinema).replace(/(?:\.{2,}|…+).*$/u,''),full=normalize(q.cinema_name),actualCity=String(prior.recognition.cinema.city).replace(/市$/u,'');
 const branch=v=>normalize(v).replace(/横店电影城|万达影城|IMAX|CINITY|激光|巨幕|PRIME/giu,'').replace(/店$/u,'');
 const branchName=branch(visible);
 if(branchName.length<2||branchName!==branch(full)||visible.length<8||!full.startsWith(visible)||!f.city||String(f.city).replace(/市$/u,'')!==actualCity
  ||String(q.city_name).replace(/市$/u,'')!==actualCity)return false;
 // Never roll back a new buyer correction or a patch already made this turn.
 const current=state.request||{};
 for(const field of ['city_name','cinema_name','movie','date','time','hall'])if(current[field]&&normalize(current[field])!==normalize(q[field]))return false;
 if(current.quantity!=null&&current.quantity!==q.quantity||current.selected_seats?.length&&JSON.stringify(current.selected_seats)!==JSON.stringify(q.selected_seats))return false;
 state.request=structuredClone(q);state.recognition=structuredClone(prior.recognition);state.recognition_superseded=false;
 state.task_image={...prior.image,task_id:state.task_id};state.provenance=structuredClone(prior.provenance||{});
 for(const proof of Object.values(state.provenance))if(proof&&typeof proof==='object')proof.task_id=state.task_id;
 state.supplementary_cinema_detail={task_id:state.task_id,source_image_id:prior.image.message_id,transactions_authorized:false};
 state.requirement_version++;return true;
}
