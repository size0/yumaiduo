// Standard aliases are active only when the shop configured the standard keyword.
export const STANDARD_MANUAL_ALIASES=Object.freeze(['人工','转人工','人工客服','转人工客服','找人工','找人工客服','联系人工','联系人工客服','请转人工','请转人工客服','帮我转人工','帮我转人工客服','请帮我转人工','请帮我转人工客服','麻烦转人工','麻烦转人工客服']);
const keywords=config=>String(config?.call_manual?.keyword||'').split(/[\n,，]+/).map(s=>s.trim()).filter(Boolean);
export function explicitManualAliases(config){return keywords(config).includes('人工客服')?[...STANDARD_MANUAL_ALIASES]:[];}
export function matchesManualRequest(text,config){
 if(typeof text!=='string')return false;
 const values=keywords(config),short=text.trim().replace(/[。！!，,；;]+$/u,'').trim();
 return values.some(word=>word!=='人工客服'&&text.includes(word))||explicitManualAliases(config).includes(short);
}
