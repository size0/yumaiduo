import {calendarConflict} from './inquiry-bundle.mjs';

const seatName=value=>typeof value==='string'&&/^\d{1,3}排\d{1,3}[座列]$/.test(value.trim())?value.trim().replace(/列$/,'座'):null;
const text=value=>typeof value==='string'?value.trim():'';
const sceneKey=value=>text(value).normalize('NFKC').replace(/[\s"'“”‘’（）()·]|银幕|屏幕/gu,'');

export function screenshotSceneHints(recognition,request) {
 const ocr=recognition?.ocr;
 if(recognition?.provider!=='liangpiao_original'||!['NONE','CANDIDATE'].includes(recognition.match_level)
    ||ocr?.isSeatSelection!==true)return null;
 const cinema=text(ocr.cinema),city=text(ocr.city),movie=text(ocr.film),hall=text(ocr.hall);
 const stamp=/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?$/.exec(text(ocr.showtime));
 if(!/万达|寰映/u.test(cinema)||/\.{2,}|…/u.test(cinema)||!city||!movie||!hall||!stamp)return null;
 // Keep buyer corrections and the current request authoritative over a previous image.
 if(sceneKey(request.cinema_name)!==sceneKey(cinema)||sceneKey(request.movie)!==sceneKey(movie)
    ||(request.city_name&&sceneKey(request.city_name).replace(/市$/u,'')!==sceneKey(city).replace(/市$/u,''))
    ||(request.hall&&sceneKey(request.hall)!==sceneKey(hall))
    ||request.date!==stamp[1]||request.time!==stamp[2])return null;
 return {city,cinema,movie,hall,showtime:stamp[1]+' '+stamp[2]};
}
// Screenshot selection is demand evidence only. It never confirms a purchase,
// asserts availability or grants transaction authority.
export function recognizedSelection(r){
 return r?.match_level==='EXACT'?screenshotSeatNames(r):null;
}

export function explicitBuyerSeatList(message,{allowInquiry=false}={}){
 if(message?.kind||message?.origin||message?.order_id||message?.direction==='outbound')return null;
 let value=String(message?.text||'').normalize('NFKC').trim().replace(/[。！!]+$/u,'');
 if(allowInquiry)value=value.replace(/(?:\s*的)?(?:还有吗|有吗|有没有|多少钱|什么价|能选吗|可以吗|能买到吗)[?？\s]*$/u,'').trim();
 const row=/^(?:(?:我)?(?:选|要|就要|选的是|说的是|坐|改成|换成)\s*)?第?(\d{1,3})\s*排\s*(.+)$/u.exec(value);
 if(!row||Number(row[1])<=0)return null;
 const list=/^\d{1,3}(?:号|座|列)?(?:[\s、,和及]+\d{1,3}(?:号|座|列)?)*$/u;
 if(!list.test(row[2]))return null;
 const numbers=[...row[2].matchAll(/\d{1,3}/gu)].map(match=>Number(match[0]));
 if(numbers.length>6||numbers.some(n=>n<1)||new Set(numbers).size!==numbers.length)return null;
 return numbers.map(n=>`${Number(row[1])}排${n}座`);
}

const localDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
export function buyerShowDate(message,now=Date.now()){
 if(message?.kind||message?.origin||message?.order_id||message?.direction==='outbound')return null;
 const source=text(message?.text).normalize('NFKC');
 const dates=[...source.matchAll(/(?<![\d.])(?:(\d{4})[-年/.])?(\d{1,2})(?:月|[-/.])(\d{1,2})(?!\d)(?:日|号|(?=\s|$))/gu)];
 if(dates.length!==1||/不要|不是|不选|或者|可能是|之前|之前的|已买|退款|退票|取票/u.test(source))return null;
 const [,year,m,d]=dates[0],current=Number(localDate.format(new Date(now)).slice(0,4));
 const candidates=(year?[Number(year)]:[current,current+1]).map(y=>[y,m.padStart(2,'0'),d.padStart(2,'0')].join('-'));
 return candidates.find(date=>!calendarConflict(date,source,now))||null;
}

export function screenshotShowDate(state,message,now=Date.now()){
 if(!message?.image||state.recognition_superseded||state.task_image?.task_id!==state.task_id||state.task_image.message_id!==message.id)return null;
 const reads=(state.extractions||[]).filter(r=>r.message_id===message.id&&r.status==='success');
 const ocr=reads.some(r=>r.kind==='liangpiao')&&state.recognition?.ocr?.showtime;
 const clues=[ocr,...reads.filter(r=>r.kind==='vision').map(r=>r.result?.facts?.date||r.result?.facts?.showtime)];
 const absolute=/^(\d{4}-\d{2}-\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/u;
 const dates=new Set(clues.map(cue=>absolute.exec(text(cue))?.[1]).filter(Boolean));
 if(dates.size!==1)return null;
 const [date]=dates;
 return calendarConflict(date,date,now)?null:date;
}

export function verifiedScreenshotSeatList(recognition,vision){
 const recognized=recognizedSelection(recognition);
 if(recognized)return recognized;
 const facts=vision?.facts;
 if(vision?.selection_intent?.kind==='marked_region'||!Array.isArray(facts?.seats)||!Number.isInteger(facts?.quantity)||
  facts.quantity<1||facts.quantity>6||facts.seats.length!==facts.quantity)return null;
 const names=facts.seats.map(seatName);
 return names.every(Boolean)&&new Set(names).size===names.length?names:null;
}
export function screenshotSeatNames(r){
 if(r?.provider!=='liangpiao_original'||r.ocr?.isSeatSelection!==true||!Array.isArray(r.seats)||!Array.isArray(r.ocr.seat)||r.seats.length<1||r.seats.length>6)return null;
 const names=r.seats.map(s=>seatName(s?.seatName||s?.seatNo)),ocr=r.ocr.seat.map(s=>seatName(s?.seatName));
 if(names.some(n=>!n)||ocr.some(n=>!n)||new Set(names).size!==names.length||new Set(ocr).size!==ocr.length||JSON.stringify([...names].sort())!==JSON.stringify([...ocr].sort()))return null;
 return names;
}
