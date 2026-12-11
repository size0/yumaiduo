// Cross-source membership evidence is display-only. Supplier seat availability
// and supplier seat IDs remain untouched and cannot authorize a purchase.
import {normalizeShows,normalizeSeats} from '../ticketing.mjs';

const label=s=>s.name||`${s.row}排${s.column}座`;
const clean=s=>String(s||'').normalize('NFKC').replace(/\s+/g,'');
const fresh=e=>e?.http_status===200&&e.stale!==true&&Number.isFinite(Date.parse(e.captured_at))&&Math.abs(Date.now()-Date.parse(e.captured_at))<120000;

export async function readMemberInventory(gateway,cinema,show,seats,signal=AbortSignal.timeout(3000)){
  if(!cinema?.id||!cinema.source_city_id||!show?.movieName||!show.hallName||!Number.isFinite(Date.parse(show.startTime)))return {status:'unverified'};
  try{
    const mapped=await gateway.read('/api/cinema/wanda-lookup',{cityId:cinema.source_city_id,cinemaId:cinema.id},signal),m=mapped.data;
    if(!fresh(mapped.evidence)||m.mapped!==true||!m.wandaCinemaId||clean(m.sourceCinemaName)!==clean(cinema.name))return {status:'unverified'};
    const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(show.startTime));
    const directory=await gateway.read('/api/showtime/by-cinema',{cinemaId:m.wandaCinemaId,showDate:date},signal);
    if(!fresh(directory.evidence))return {status:'unverified'};
    const matches=normalizeShows(directory.data,date).filter(s=>clean(s.film_name)===clean(show.movieName)&&s.start_time_ms===Date.parse(show.startTime)&&clean(s.hall_name)===clean(show.hallName));
    if(matches.length!==1)return {status:'unverified'};
    const actual=matches[0],result=await gateway.read('/api/showtime/seats',{showtimeId:actual.showtime_id},signal);
    if(!fresh(result.evidence))return {status:'unverified'};
    const all=normalizeSeats(result.data).flatMap(a=>a.seats),names=seats.map(s=>s.seatNo),official=all.map(label);
    if(!names.length||names.length!==all.length||new Set(names).size!==names.length||new Set(official).size!==official.length||names.some(n=>!official.includes(n)))return {status:'unverified'};
    return {status:'verified',cinema_id:String(m.wandaCinemaId),cinema_name:m.wandaCinemaName,
      show:actual,captured_at:result.evidence.captured_at,source:'wanda_member_inventory',
      seats:all.map(s=>({name:label(s),member:s.wplus_only===true,status:s.status,seat_id:s.seat_id})),
      summary:'会员标识及会员库存已由准确映射的同一场次核实。原购票方式的不可选不代表会员区占用；会员座须切换到已核实的会员场次重新核价，不混用两边座位ID或报价。'};
  }catch{return {status:'unverified'};}
}

export function liangpiaoSeatResult(result){
  const inventory=result.member_inventory,verified=inventory?.status==='verified';
  return {provider:'liangpiao',membership_verified:verified,member_inventory:verified?inventory:null,status:result.graph_reliable===false?'geometry_unverified':'verified',
    showtime:{showtime_id:String(result.show.showId||result.show.id),hall_name:result.hall_name},
    all_seats:(result.seats||[]).map(s=>{
      const official=verified?inventory.seats.find(p=>p.name===s.seatNo):null;
      return {seat_id:JSON.stringify([s.rowNo,s.colNo,String(s.areaId??'')]),name:s.seatNo,row:String(s.rowLabel||s.seatNo?.match(/^(\d+)排/)?.[1]||s.rowNo),column:String(s.colLabel||s.colNo),coordx:s.graphCol,coordy:s.graphRow,
        status:s.status==='AVAILABLE'?1:s.status==='SOLD'?2:0,type:s.loveStatus?2:1,
        wplus_only:official?official.member:null,member_inventory_status:official?.member?official.status:null};
    }),area_prices:[],evidence:[{captured_at:new Date().toISOString()}]};
}
