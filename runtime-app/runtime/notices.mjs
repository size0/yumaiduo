export const WANDA_PURCHASE_NOTICE='【万达购票须知】\n①请核对影院、影片、场次、张数和金额，确认无误后再付款。\n②付款后由店家处理出票，出票成功后发送取票码。\n③指定座位以核对及实际出票结果为准，无法满足时会与您沟通。\n④影院降价不支持补差价。';
export const WANDA_PAID_NOTICE='稍等我这边出票哈，大概1-10分钟出票';

export const LIANGPIAO_PAID_NOTICE='收到付款了，出票进度请查看后续通知及取票链接，出票成功后会发送取票图片。';
export function paidNotice(provider,notices={}){return provider==='liangpiao'?LIANGPIAO_PAID_NOTICE:provider==='wanda'?(notices.wanda_paid_notice||notices.paid_notice||WANDA_PAID_NOTICE):'收到付款了，购票信息核实后处理出票。';}
