const seatLabel=s=>s.name||`${s.row}排${s.column}座`;
const xml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function seatMapLines(value,maxUnits){
  const lines=[];let line='',units=0;
  for(const c of String(value??'')){const size=/[\u0020-\u007e]/.test(c)?0.55:1;if(line&&units+size>maxUnits){lines.push(line);line='';units=0;}line+=c;units+=size;}
  if(line)lines.push(line);return lines;
}
export function createSeatMap(result,request,cinema,id=crypto.randomUUID()){
  const all=result?.all_seats||[],valid=all.filter(s=>Number.isFinite(s.coordx)&&Number.isFinite(s.coordy)&&s.coordx>=0&&s.coordy>=0&&s.coordx<=300&&s.coordy<=300);
  const seats=valid.map(s=>({seat_id:s.seat_id,name:seatLabel(s),row:s.row,column:s.column,x:s.coordx,y:s.coordy,status:s.status,member:s.wplus_only,member_inventory_status:s.member_inventory_status,type:s.type}));
  const unique=new Set(seats.map(s=>`${s.x},${s.y}`)).size===seats.length&&new Set(seats.map(s=>s.seat_id)).size===seats.length;
  const complete=all.length>0&&valid.length===all.length&&unique&&seats.every(s=>s.seat_id);
  const ys=[...new Set(seats.map(s=>s.y))].sort((a,b)=>a-b);
  const rowOrder=ys.map(y=>[...new Set(seats.filter(s=>s.y===y).map(s=>s.row))]);
  const numbered=rowOrder.length>1&&rowOrder.every(r=>r.length===1&&/^\d+$/.test(r[0]));
  const increasing=numbered&&rowOrder.every((r,i)=>i===0||Number(r[0])>Number(rowOrder[i-1][0]));
  const decreasing=numbered&&rowOrder.every((r,i)=>i===0||Number(r[0])<Number(rowOrder[i-1][0]));
  const gaps=[];for(const y of ys){const xs=seats.filter(s=>s.y===y).map(s=>s.x).sort((a,b)=>a-b);for(let i=1;i<xs.length;i++)if(xs[i]>xs[i-1])gaps.push(xs[i]-xs[i-1]);}
  const frequencies=new Map();for(const gap of gaps)frequencies.set(gap,(frequencies.get(gap)||0)+1);
  const pitch=[...frequencies].sort((a,b)=>b[1]-a[1]||a[0]-b[0])[0]?.[0]||1;
  const front=increasing?'min_y':decreasing?'max_y':null;
  const captured=result?.evidence?.at(-1)?.captured_at||new Date().toISOString();
  const map={id,showtime_id:result?.showtime?.showtime_id,cinema_id:cinema?.wanda_cinema_id||cinema?.cinema_id,cinema_name:cinema?.wanda_cinema_name||cinema?.cinema_name||request.cinema_name,movie:request.movie,date:request.date,time:request.time,hall:result?.showtime?.hall_name,captured_at:captured,expires_at:new Date(Date.parse(captured)+120000).toISOString(),status:result?.status==='verified'&&complete?'verified':'incomplete',front,pitch,seats,options:[],quantity:request.quantity??null,selected_ids:[],candidate_ids:[],orientation_note:front?'前后方向按票面排号与绘图坐标的严格顺序校验；特殊影厅需另行核实':'银幕方向未核实，停用前后定位'};
  map.inventory_provider=result?.provider||'wanda';map.membership_verified=result?.membership_verified;
  if(map.status!=='verified'||!front||!Number.isInteger(map.quantity)||map.quantity<1||map.quantity>6)return map;
  const cx=(Math.min(...seats.map(s=>s.x))+Math.max(...seats.map(s=>s.x)))/2,cy=(ys[0]+ys.at(-1))/2;
  const groups=[];
  for(const y of ys){const row=seats.filter(s=>s.y===y).sort((a,b)=>a.x-b.x);
    for(let i=0;i<=row.length-map.quantity;i++){
      const group=row.slice(i,i+map.quantity);
      if(group.some((s,j)=>(request.seat_preference!=='any'&&!s.member)||(request.requested_row&&s.row!==request.requested_row)||s.status!==1||s.type!==1||j>0&&Math.abs(s.x-group[j-1].x-pitch)>0.001))continue;
      groups.push({seats:group,score:Math.abs(group.reduce((n,s)=>n+s.x,0)/group.length-cx)+Math.abs(y-cy)*0.2});
    }
  }
  groups.sort((a,b)=>a.score-b.score||a.seats[0].y-b.seats[0].y||a.seats[0].x-b.seats[0].x);
  const used=new Set();for(const g of groups){if(g.seats.some(s=>used.has(s.seat_id)))continue;map.options.push({label:String.fromCharCode(65+map.options.length),seat_ids:g.seats.map(s=>s.seat_id),names:g.seats.map(seatLabel)});g.seats.forEach(s=>used.add(s.seat_id));if(map.options.length===3)break;}
  return map;
}
export function resolveMapPosition(map,anchor,direction,steps=1){
  const fail=reason=>({status:'needs_confirmation',reason,candidates:[]});
  if(map?.status!=='verified'||Date.parse(map.expires_at)<=Date.now())return fail('座位图缺少坐标或已过期，请刷新后再定位');
  if(!['front','behind','left','right'].includes(direction)||!Number.isInteger(steps)||steps<1||steps>5)return fail('方向或步数无效');
  const anchors=map.seats.filter(s=>s.seat_id===anchor||s.name===anchor);if(anchors.length!==1)return fail('请先在图中明确参照座位');
  const a=anchors[0];let candidates=[];
  if(['front','behind'].includes(direction)){
    if(!map.front)return fail('银幕方向未核实，不能判断前后');
    const ys=[...new Set(map.seats.map(s=>s.y))].sort((a,b)=>a-b);
    const sign=(direction==='front'?-1:1)*(map.front==='min_y'?1:-1),target=ys[ys.indexOf(a.y)+sign*steps];
    if(target==null)return fail('该方向已经没有下一排座位');
    const row=map.seats.filter(s=>s.y===target).sort((s,t)=>Math.abs(s.x-a.x)-Math.abs(t.x-a.x));
    const exact=row.filter(s=>Math.abs(s.x-a.x)<0.001);
    candidates=exact.length?exact:row.filter(s=>Math.abs(s.x-a.x)<=map.pitch*0.8).slice(0,2);
  }else{
    const sign=direction==='left'?-1:1;
    const path=Array.from({length:steps},(_,i)=>map.seats.filter(s=>s.y===a.y&&Math.abs(s.x-(a.x+sign*(i+1)*map.pitch))<0.001));
    candidates=path.every(p=>p.length===1)?path.at(-1):[];
  }
  if(!candidates.length)return fail('该位置前方或旁边是空隙，不能猜成某个座位');
  return {status:'candidate_confirmation',anchor:a,direction,steps,candidates:candidates.map((s,i)=>({...s,label:String(i+1)})),reason:candidates.length>1?'前排存在错位，已标出两个候选，请买家确认':'已按坐标标出候选，请确认后再选座；未自动锁座'};
}
export function seatMapPresentation(map){
  // Also normalize older saved maps that contain every overlay at once.
  const position=!!map.anchor_id||!!map.candidate_ids?.length;
  const mode=map.reference_only?'reference':position?'position':map.selected_ids?.length?'selected':'overview';
  const names=ids=>(ids||[]).map(id=>map.seats.find(s=>s.seat_id===id)?.name).filter(Boolean);
  const noOptions=map.inventory_provider==='liangpiao'
    ?map.seats.some(s=>s.member&&s.member_inventory_status===1)?'会员区有可选座位，需另行核价':'当前方式暂无符合条件座位，会员区需另行核实'
    :map.quantity===1?'暂无符合条件的会员座位':'暂无符合条件的连座方案';
  const unitReference=map.reference_only===true&&map.quantity===1&&Number.isSafeInteger(map.unit_reference?.unit_price_cents)&&map.unit_reference.unit_price_cents>0
    ?`1张参考价：${(map.unit_reference.unit_price_cents/100).toFixed(2)}元/张；张数待确认，非总价或购买确认`:null;
  return {mode,selected_ids:mode==='selected'?map.selected_ids:[],candidate_ids:mode==='position'?(map.candidate_ids||[]):[],anchor_id:mode==='position'?map.anchor_id:null,options:['overview','reference'].includes(mode)?(map.options||[]):[],
    caption:mode==='reference'?(unitReference||(map.inquiry_price?'同类型座位核价 · 金色描边为原选位置；未更换座位，出票以实际下单结果为准':'选座参考 · 金色描边为原意向，底色保留实时库存；备选尚未核价')):mode==='position'?`本轮待确认：${names(map.candidate_ids).join('、')||'暂无候选'}；原位置：${names([map.anchor_id]).join('')||'待明确'}`:mode==='selected'?`本轮已选：${names(map.selected_ids).join('、')}`:map.options?.length?`选好后，直接回复 ${map.options.map(o=>o.label).join(' / ')} 即可。`:map.quantity==null?'请告知需要几张，再推荐座位':noOptions};
}
export function renderSeatMapSvg(map){
  const supplierOnly=map.inventory_provider==='liangpiao',unavailableLabel=supplierOnly?'当前方式不可选':'占用/锁定';
  const membershipLabel=supplierOnly?(map.membership_verified?'会员座 · 青色另行核价':'会员标识待核实'):'会员专享 · 座号保留';
  const seats=map?.seats||[],maxX=Math.max(1,...seats.map(s=>s.x)),minX=Math.min(0,...seats.map(s=>s.x)),maxY=Math.max(1,...seats.map(s=>s.y)),minY=seats.length?Math.min(...seats.map(s=>s.y)):0;
  const view=seatMapPresentation(map);
  const yLevels=[...new Set(seats.map(s=>s.y))].sort((a,b)=>a-b),minRowGap=yLevels.length>1?Math.min(...yLevels.slice(1).map((y,i)=>y-yLevels[i])):1;
  const cell=Math.min(42,1050/Math.max(1,maxX-minX+2)),rowPitch=cell/minRowGap,width=Math.max(650,64+(maxX-minX)*cell+cell*.74+24),checkX=width-268,leftWidth=checkX-48;
  const titleLines=seatMapLines(`${map.cinema_name} · ${map.hall}`,leftWidth/19),movieLines=seatMapLines(map.movie,leftWidth/14);
  let headerY=35,header='';for(const line of titleLines){header+=`<text x="24" y="${headerY}" fill="#f8fafc" font-size="19">${xml(line)}</text>`;headerY+=24;}
  headerY+=4;for(const line of movieLines){header+=`<text x="24" y="${headerY}" fill="#ccd9e9" font-size="14">${xml(line)}</text>`;headerY+=20;}
  header+=`<text x="24" y="${headerY+3}" fill="#ccd9e9" font-size="14">${xml(map.date)} ${xml(map.time)}</text>`;headerY+=25;
  header+=`<text x="24" y="${headerY}" fill="#97abc1" font-size="11">图 ${xml(map.id.slice(0,8))} · 查询 ${xml(new Date(map.captured_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}))}</text>`;
  const upperScreen=Math.max(150,headerY+34),legendY=upperScreen+38,top=legendY+52,px=x=>64+(x-minX)*cell,py=y=>top+(y-minY)*rowPitch;
  const rowsBottom=py(maxY)+cell*.74,footerTop=rowsBottom+(map.front==='max_y'?100:36),height=Math.max(440,footerTop+view.options.length*28+90);
  const optionById=new Map();for(const option of view.options)option.seat_ids.forEach(id=>optionById.set(id,option.label));
  const selected=new Set(view.selected_ids),candidate=new Set(view.candidate_ids);
  let out=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" rx="18" fill="#101a2a"/><g font-family="Microsoft YaHei, sans-serif">${header}<g transform="translate(${checkX} 20)"><rect width="244" height="104" rx="10" fill="#1c343e" stroke="#386372"/><text x="16" y="28" fill="#eff8f6" font-size="15" font-weight="bold">请先核对左侧信息</text><text x="16" y="55" fill="#c9dfdf" font-size="12">影院、电影、日期、时间、影厅</text><text x="16" y="80" fill="#9ee0cd" font-size="13">有误请直接告诉我</text></g>`;
  const screenY=map.front==='max_y'?rowsBottom+35:upperScreen;
  out+=`<path d="M ${width*.26} ${screenY} Q ${width*.5} ${screenY-14} ${width*.74} ${screenY}" fill="none" stroke="#ffcb89" stroke-width="4"/><text x="${width/2}" y="${screenY+22}" fill="#ffcb89" font-size="13" text-anchor="middle">${map.front?'银幕方向（按排号顺序核验）':'银幕方向待核实'}</text>`;
  out+=`<g transform="translate(0 ${legendY-160})"><rect x="24" y="160" width="${width-48}" height="28" rx="7" fill="#252d3a"/><rect x="36" y="168" width="12" height="12" rx="2" fill="#68717d"/><text x="54" y="178" font-size="11" fill="#c2ccda">可选</text><rect x="108" y="168" width="12" height="12" rx="2" fill="#9bce72"/><text x="126" y="178" font-size="11" fill="#c2ccda">已选</text><rect x="180" y="168" width="12" height="12" rx="2" fill="#ce5369"/><text x="198" y="178" font-size="11" fill="#c2ccda">${unavailableLabel}</text><rect x="298" y="168" width="22" height="12" rx="2" fill="#0b9ed2"/><text x="309" y="177" text-anchor="middle" font-size="9" fill="#ffe486">W+</text><text x="328" y="178" font-size="11" fill="#c2ccda">${membershipLabel}</text></g>`;
  const rowLabels=new Set();for(const s of seats){const x=px(s.x),y=py(s.y),w=cell*.74;let fill=supplierOnly&&s.member&&s.member_inventory_status===1&&s.status!==1?'#216b78':s.status===1?'#68717d':s.status===2?'#ce5369':'#454853',stroke=s.member?'#39c5cd':'#9eabbc';
    if(selected.has(s.seat_id)&&s.status===1){fill='#9bce72';stroke='#d0f3b6';}else if(candidate.has(s.seat_id)){stroke='#ffbd66';}else if(s.seat_id===view.anchor_id){stroke='#e1e7ef';}else if(optionById.has(s.seat_id)&&s.status===1){fill='#315b50';stroke='#8cf1aa';}
    if(map.reference_only&&map.requested_ids?.includes(s.seat_id))stroke='#ffbd66';
    const optionLabel=optionById.get(s.seat_id),display=optionLabel||s.column,valueSize=optionLabel?Math.min(16,w*(s.member?0.43:0.65)):Math.max(8,cell*.25);
    out+=`<g data-seat-id="${xml(s.seat_id)}" ${optionLabel?`data-option-label="${xml(optionLabel)}"`:''}><title>${xml(s.name)} · ${s.member?'会员座':s.member===false?'普通座':'会员属性待核实'} · ${supplierOnly&&s.member&&s.member_inventory_status===1&&s.status!==1?'会员可选，需另行核价':s.status===1?'查询时可售':supplierOnly?'当前方式不可选，不能判断会员库存':'占用或未知'}</title><rect x="${x}" y="${y}" width="${w}" height="${w}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="${candidate.has(s.seat_id)?3:1}" ${s.seat_id===view.anchor_id?'stroke-dasharray="3 2"':''}/><text class="seat-value" x="${x+w/2}" y="${y+w*(optionLabel?(s.member?0.88:0.72):(s.member?0.82:0.65))}" text-anchor="middle" fill="${selected.has(s.seat_id)?'#17351c':'#f8fafc'}" font-weight="${optionLabel?'bold':'normal'}" font-size="${valueSize}">${xml(display)}</text>`;
    if(s.member)out+=`<rect x="${x+2}" y="${y+2}" width="${w-4}" height="${w*.3}" rx="2" fill="#0b9ed2"/><text x="${x+w/2}" y="${y+w*.3}" text-anchor="middle" font-weight="bold" font-size="${Math.max(6,cell*.18)}" fill="#ffe486">W+</text>`;
    out+='</g>';if(!rowLabels.has(s.y)){rowLabels.add(s.y);out+=`<text x="12" y="${y+cell*.55}" fill="#c6d2e2" font-size="12">${xml(s.row)}排</text>`;}
  }
  for(const [i,option]of view.options.entries()){
    const group=seats.filter(s=>option.seat_ids.includes(s.seat_id));if(!group.length)continue;
    const left=Math.min(...group.map(s=>px(s.x))),right=Math.max(...group.map(s=>px(s.x)+cell*.74)),y=py(group[0].y);
    out+=`<g data-option="${xml(option.label)}"><rect x="${left-3}" y="${y-3}" width="${right-left+6}" height="${cell*.74+6}" rx="5" fill="none" stroke="#8cf1aa" stroke-width="2"/></g>`;
    out+=`<g transform="translate(24 ${footerTop+i*28})"><rect width="25" height="21" rx="4" fill="#8cf1aa"/><text x="12.5" y="16" text-anchor="middle" fill="#102a21" font-size="14" font-weight="bold">${xml(option.label)}</text><text x="37" y="16" fill="#e2e8f0" font-size="14">${xml(group.map(seatLabel).join('、'))}</text></g>`;
  }
  const captionY=footerTop+view.options.length*28+18;
  out+=`<text x="24" y="${captionY}" fill="#e2e8f0" font-size="15" font-weight="bold">${xml(view.caption)}</text><text x="24" y="${captionY+25}" fill="#82e9d8" font-size="13">W+角标：会员座${supplierOnly&&map.membership_verified?'，青色需另行核价':''}　${view.mode==='position'?'橙框：本轮待确认　虚线框：原位置':view.mode==='selected'?'绿色：本轮已选座位':map.quantity==null?'':map.proposal_layout==='grouped'?'分组方案：实际排座按字母标注核对':map.quantity===1?'方案框：单座':`方案框：${xml(map.quantity)}人连座`}</text><text x="24" y="${captionY+47}" fill="#a4b3c7" font-size="12">${view.mode==='overview'&&view.options.length?'字母为候选方案，其余数字为实际座号':'左侧是排号，格内是实际座号'}</text></g></svg>`;
  return out;
}
