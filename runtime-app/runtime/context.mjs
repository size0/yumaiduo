// Compact observations for the model; durable state and full read_current_request stay intact.
export function agentTaskView(view){
  const compact=structuredClone(view);
  compact.extractions=(compact.extractions||[]).map(({result,...record})=>({...record,has_saved_result:!!result}));
  if(compact.recognition?.provider==='liangpiao_original'){
    // Keep every recognized seat (including >4 demands), but avoid sending
    // duplicate final_results and large candidate addresses every turn.
    const r=compact.recognition;delete r.final_results;
    if(r.candidates){r.candidate_counts=Object.fromEntries(Object.entries(r.candidates).filter(([,items])=>Array.isArray(items)).map(([kind,items])=>[kind,items.length]));r.candidate_preview_only=Object.values(r.candidate_counts).some(n=>n>5);r.candidates=Object.fromEntries(Object.entries(r.candidates).map(([kind,items])=>[kind,Array.isArray(items)?items.slice(0,5).map(item=>Object.fromEntries(Object.entries(item).filter(([key])=>key!=='address'))):items]));}
    if(Array.isArray(r.ocr?.seat))r.ocr.seat=r.ocr.seat.map(seat=>seat&&typeof seat==='object'?Object.fromEntries(Object.entries(seat).filter(([key])=>key!=='seatPrice')):seat);
  }
  compact.offers=(compact.offers||[]).map(o=>({...o,options:o.options.map(({quote,...option})=>option)}));
  compact.detail_tool='read_current_request';
  return compact;
}
export function wandaSeatObservation(state){
  return {status:state.seat_result.status,task_id:state.task_id,requirement_version:state.requirement_version,request:state.request,source:state.source,show:state.verified_show,
    quote:state.quote,seat_map:state.seat_map?{id:state.seat_map.id,status:state.seat_map.status,expires_at:state.seat_map.expires_at,options:state.seat_map.options}:null,
    position_resolution:state.position_resolution,area_prices:state.seat_result.area_prices.map(({card_price_cents,...area})=>area),
    member_seat_evidence:wandaMemberEvidence(state),
    inventory_captured_at:state.seat_result.evidence.at(-1)?.captured_at,
    detail_tool:'read_current_request'};
}

// Membership and availability are independent; preserve observed facts and age.
export function wandaMemberEvidence(state){
 const r=state.seat_result,show=state.verified_show;
 if(state.source?.provider!=='wanda'||!r||!show?.showtime_id||!show.cinema_id||String(r.showtime?.showtime_id)!==String(show.showtime_id)||String(r.showtime?.cinema_id)!==String(show.cinema_id)||String(state.source.cinema_id)!==String(show.cinema_id))return null;
 const members=(r.all_seats||[]).filter(s=>s.wplus_only===true),at=r.evidence?.at(-1)?.captured_at,age=Date.now()-Date.parse(at);
 return {status:r.status,captured_at:at,fresh:r.status==='verified'&&Number.isFinite(age)&&age>=0&&age<=120000,member_count:members.length,available_member_count:members.filter(s=>s.status===1).length,unavailable_member_count:members.filter(s=>s.status===2).length,unverified_member_count:members.filter(s=>![1,2].includes(s.status)).length,seat_preview:members.slice(0,24).map(s=>({name:s.name,member:true,availability:s.status===1?'available':s.status===2?'unavailable':'unverified'})),meaning:'会员属性与是否已售独立；不能凭黑色或深色判断已售，以上仅为本场次查询快照，不是锁座或出票承诺。'};
}
