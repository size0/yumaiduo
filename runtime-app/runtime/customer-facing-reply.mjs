// Deterministic presentation filter only. No state, price, or trade authorization.
export function withoutUnsupportedHumanProgress(value){
 if(typeof value!=='string')return value;
 // Chat history proves what a seller said, not that a human work item exists
 // or is currently progressing. Do not convert that observation into a claim.
 return value.split(/(?<=[。！？!?\n])/u).filter(part=>!/(?:人工|店家|客服).{0,16}(?:已经|正在|还在|在帮|已转|已接手|会帮).{0,14}(?:核对|核实|处理|跟进|办理|退款|退票)|(?:已|已经)(?:为您|帮您)?(?:转交|转给|提交给).{0,8}(?:人工|店家|客服)/u.test(part)).join('').trim();
}
export function customerFacingReply(value,{state,currentOffer}={}){
 if(typeof value!=='string'||!value)return {text:value,changed:false};
 const supported=withoutUnsupportedHumanProgress(value);
 if(!supported)return {text:'',changed:true};
 let text=supported.replace(/<(?:think|analysis|reasoning)\b[^>]*>[\s\S]*?<\/(?:think|analysis|reasoning)>/giu,'');
 // An unclosed analysis block has no demonstrably customer-facing suffix.
 text=text.replace(/<(?:think|analysis|reasoning)\b[^>]*>[\s\S]*$/giu,'');
 // Third-person reference to the buyer is internal narration. A customer-facing
 // sentence addresses the buyer as 您/你, so it never opens by narrating the
 // buyer as a subject ("买家觉得…", "买家问的是…").
 const buyerSubject=/^(?:买家|用户|顾客|客人|对方)(?![，,]?\s*(?:您好|你好|好[，,！!？?。])|\s*(?:协议|条款|服务|中心|手册|指南|画像|昵称|名))/u;
  // A customer-facing sentence addresses the buyer as 您/你, so it never mentions
  // the buyer in third person ("买家尚未选定…", "请买家确认…").
  const buyerMention=/(?:买家|用户|顾客|客人|对方)(?![，,]?\s*(?:您好|你好|好[，,！!？?。])|\s*(?:协议|条款|服务|中心|手册|指南|画像|昵称|名))/u;
 const internalState=/^(?:当前|本轮|这次|本次)(?:需求|任务|轮次)/u;
 const internal=paragraph=>/^(?:#{1,6}\s*)?(?:内部(?:分析|说明|思考)|分析过程|思考过程|推理过程|analysis|reasoning)\s*[:：]/iu.test(paragraph)
  ||buyerSubject.test(paragraph)
  ||internalState.test(paragraph)
  ||buyerMention.test(paragraph)&&!/[您你]/u.test(paragraph)
  ||/^(?:买家|用户)(?:说|回复|表示|提到|问|发来|发了)[“"'：:]/u.test(paragraph)
  ||/核出来|不是算错|没有算错/u.test(paragraph)
  ||/我(?:需|需要|应该|应当|应|将)(?:先|再|仅|只)?(?:短回复|简短回复|回复买家|请买家|引导买家|调用工具)/u.test(paragraph)
  ||/^并非选定(?:座位|场次)/u.test(paragraph)
  // 自述式推理：描述“没有信息/没有历史、意思不明确、我先澄清”这类内部判断，
  // 且整段没有对买家说话（无 您/你）时，按内部叙述丢弃。
  ||(!/[您你]/u.test(paragraph)&&/(?:没有之前的对话记录|意思不明确|我(?:先|再)(?:简短)?(?:澄清|引导|说明|确认一下))/u.test(paragraph))
  ||/^(?:买家|用户)(?:只是|仅(?:仅)?|已经|已|刚刚|刚|现在|当前|本轮|这次|是在|是想|还没|尚未|需要|想要|希望|明确|说了|回复了|确认了)/u.test(paragraph)
  &&/(?:确认|核实|方案|选择|选[A-Z]|回复|回应|致谢|询问|工具|接口|状态|应该|需要|不要|继续|等待|等买家|等用户)/u.test(paragraph);
 // A paragraph that opens with internal narration is analysis throughout; drop
 // it unless the same paragraph already addresses the buyer with facts.
 const customerFacing=/[您你]|\d+(?:\.\d{1,2})?\s*元|\d+排|\d+座|场次|取票|拍下|图片/u;
 // Internal narration sometimes introduces the real question after a colon
 // ("买家这句话不太清楚，我理解一下：您是想问…？"). Keep that tail.
 const salvage=s=>{
  if(!internal(s))return s;
  for(const part of s.split(/[：:]/u).slice(1)){
   const tail=part.trim();
   if(tail&&customerFacing.test(tail)&&tail.length>=6)return tail;
  }
  return '';
 };
 text=text.split(/\n\s*\n/u).map(p=>{
  const sentences=p.split('\n').flatMap(line=>line.split(/(?<=[。！？!?])/u)).map(s=>s.trim()).filter(Boolean);
  if(!sentences.length)return '';
  if(internal(sentences[0])&&!customerFacing.test(sentences.join('')))return '';
  return p.split('\n').map(line=>line.split(/(?<=[。！？!?])/u).map(s=>s.trim()).filter(Boolean).map(salvage).join('')).filter(Boolean).join('\n').trim();
 }).filter(Boolean).join('\n\n').trim();
 const currentQuotes=(state?.offers||[]).filter(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version);
 const priorPrice=currentQuotes.findLast(o=>o.status==='delivered'&&Number.isFinite(Date.parse(o.delivered_at)));
 const amounts=[...text.matchAll(/(\d+(?:\.\d{1,2})?)\s*元/gu)].map(m=>Math.round(Number(m[1])*100));
 if(!priorPrice||amounts.some(amount=>!priorPrice.options?.some(option=>option.total_price_cents===amount))){
  const priorClaim=/(?:[，,；;]\s*)?(?:(?:这次|这回|本次)(?:的)?(?:票价|价格|金额)\s*)?(?:和|跟|与)(?:我|我们|这边)?(?:刚才|之前|前面|上次)(?:给您|给你)?(?:报(?:过|的价(?:格)?|价)|报的)(?:一样|相同|一致)(?=[。！!？?；;，,\s]|$)/gu;
  const neutral=text.replace(priorClaim,'').replace(/(?:^|\n)[。！!？?；;，,\s]+(?=$|\n)/gu,'').trim();
  if(neutral!==text)text=neutral||'本次价格还需核实，请先不要付款。';
 }
 const offers=currentQuotes.filter(o=>o.options?.length>1);
 const undelivered=!currentOffer&&offers.some(o=>['draft','queued','failed'].includes(o.status))&&!offers.some(o=>o.status==='delivered'&&o.delivered_at);
 if(undelivered&&/(?:图(?:片)?(?:已|已经)(?:发送|送达)|方案(?:已|已经)送达|(?:看|参考|上方|上面).{0,6}(?:图|[A-C])|(?:选|选择).{0,8}[A-C]|[A-C](?:是|：|:).{0,10}(?:排|座))/u.test(text))text='方案图尚未确认送达，目前请先不要按文字选择座位或付款。';
 const request=state?.request,latest=state?.current_message?.text||'';
 const centerPair=/(?:虚线|中线|中间).{0,8}(?:左右|两边|两侧)|(?:左右|两边|两侧).{0,8}(?:虚线|中线)/u.test(latest);
 const held=state?.bound_order||state?.order_context||state?.order_lookup||state?.order_notice||state?.after_sale_context||state?.confirmation||state?.confirmed_purchase
  ||state?.manual_terms_boundary?.task_id===state?.task_id&&!!state?.task_id
  ||state?.manual_reply_cutoff?.task_id===state?.task_id&&!!state?.task_id
  ||(state?.operations||[]).some(o=>!['failed','cancelled'].includes(o.status));
 const row=String(request?.requested_row||latest.match(/(\d{1,2})排/u)?.[1]||'');
 if(centerPair&&!held&&!currentOffer&&!currentQuotes.length&&!request?.selected_seats?.length
  &&state?.mapping?.mapped===true&&state?.verified_show?.showtime_id
  &&(!state?.cinema_identity_issue||state.cinema_identity_issue.status==='resolved')
  &&!/(?:座位号|几座|圈出|标出|\d+排\d+|请.{0,8}选座)/u.test(text)){
  text=`${/^\d{1,2}$/.test(row)?row+'排':'您说的'}虚线两侧还需要确认具体座位号。请告诉我是几座，或在已有选座图上圈出这两个位置，确认后再核价。`;
 }
 // Provider SOLD is an occupancy snapshot, not proof of a completed sale.
 if(!state?.bound_order&&!state?.order_context&&!state?.after_sale_context&&/(?:\d+排|座位|位置)/u.test(text))text=text.replace(/(?:(?:目前|当前)?(?:显示)?已售(?:出)?|已经售出|已经卖出|被别人买走)/gu,'当前暂不可选（可能临时占用）');
 const changed=text!==value.trim();
 if(changed&&!text){
  const facts=[request?.cinema_name,request?.movie,request?.date,request?.time].filter(Boolean);
  if(facts.length){
   const seats=Array.isArray(request?.selected_seats)&&request.selected_seats.length?`，${request.quantity||request.selected_seats.length}张`:'';
   text=`收到，${facts.join(' ')}${seats}这笔我马上核价，稍等回您。`;
  }
 }
 return {text:changed?(text||'请问您还需要了解哪方面的信息？'):value,changed};
}
