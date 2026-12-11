// A supplier's screenshot recognizer is not a supplier-routing decision.
// Cinema names only require the Wanda identity lookup; they never prove an
// inventory ID, a matching show, a seat, or a price.
export function wandaRouteRestriction(provider,cinemaName){
 if(provider!=='liangpiao'||typeof cinemaName!=='string'||!/(万达|寰映|儒意|wanda|huanying|ruyi)/i.test(cinemaName.normalize('NFKC')))return null;
 return {status:'needs_wanda_route',code:'WANDA_ROUTE_REQUIRED',
  summary:'当前影院含万达标识，须先核实万达影院身份、实际场次和W+价格；截图识别来源不是报价路线。尚未取得万达身份或价格时不得直接走良票报价。',
  next_actions:['使用map_wanda_cinema核实当前截图影院身份；影院已更换时使用当前影院reference映射，或find_wanda_show查询。',
   '核实影院后list_wanda_shows、select_wanda_show，再query_wanda_seats和quote_selected_seats，应用本店万达报价规则。',
   '映射失败、接口报错或缺少价格时说明尚未核实并交店家处理；不要把失败解释为无票、编造价格或自行降级良票。']};
}
export function currentCinemaName(state){
 return state.recognition_superseded?state.request?.cinema_name:
  state.recognition?.cinema?.name||state.verified_show?.cinema_name||state.request?.cinema_name;
}
export function assertQuoteRoute(provider,cinemaName){
 const restriction=wandaRouteRestriction(provider,cinemaName);
 if(restriction)throw Object.assign(Error(restriction.summary),{code:restriction.code,next_actions:restriction.next_actions});
}
