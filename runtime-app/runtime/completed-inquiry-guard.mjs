import {scopeKey} from './store.mjs';
import {completedOrderScene,shippedOrderScreenshotInquiry} from './repeat-inquiry.mjs';
import {freshOrder,verifiedOrder} from './order-context.mjs';
export function checkCompletedInquiry({store,scope,getState,eventId,identity,message,prior,scene,now=Date.now()}){
 const fail=()=>{throw Error('COMPLETED_INQUIRY_CONTEXT_CHANGED');};
 const current=getState(),session=store.session(scope),saved=session?.state;
 const event=store.db.prepare('SELECT id,body,status FROM events WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(scope);
 if(session?.human||!saved||scopeKey(identity)!==scope||saved.task_id!==current.task_id||saved.requirement_version!==current.requirement_version||event?.id!==eventId||event.status!=='running')fail();
 const body=JSON.parse(event.body),input=body.message;
 if(scopeKey(body.identity)!==scope||input.id!==message.id||!message.image||!(input.image||input.image_url)||input.origin||input.kind||input.order_id||saved.task_image?.message_id!==message.id||saved.task_image.task_id!==saved.task_id)fail();
 const actualPrior=completedOrderScene(store,identity,saved,now),actualScene=shippedOrderScreenshotInquiry(saved,actualPrior,message);
 if(!actualPrior||!actualScene||JSON.stringify(actualPrior)!==JSON.stringify(prior)||actualScene.image_message_id!==scene?.image_message_id||actualScene.recognition.recognize_id!==scene.recognition.recognize_id||JSON.stringify(actualScene.request)!==JSON.stringify(scene.request))fail();
 const has=table=>!!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
 const row=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,actualPrior.order_id),facts=row&&JSON.parse(row.body);
 if(!verifiedOrder(identity,facts)||!freshOrder(facts,now)||![3,4,5,6].includes(facts.status)||![5,6].includes(facts.status)&&(facts.paid!==true||facts.after_sale_pending))fail();
 for(const [table,extra] of [['order_after_sale',' AND active=1'],['fulfillment_holds',' AND active=1']])if(![5,6].includes(facts.status)&&has(table)&&store.db.prepare('SELECT 1 FROM '+table+' WHERE scope=? AND order_id=?'+extra).get(scope,actualPrior.order_id))fail();
 if(store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND status IN ('pending','running','unknown') AND (type IN ('reprice','ship','refund_agree','refund_refuse') OR type='image' AND json_extract(body,'$.notice_kind') IN ('issuance','lp_ticket'))").get(scope))fail();
 if(has('taobao_trade_commands')&&store.db.prepare("SELECT 1 FROM taobao_trade_commands WHERE scope=? AND status IN ('pending','running','unknown')").get(scope))fail();
 if(has('taobao_paid_orders')&&store.db.prepare("SELECT 1 FROM taobao_paid_orders WHERE scope=? AND queue_state!='completed'").get(scope))fail();
 if(has('lp_fulfillments')&&store.db.prepare("SELECT 1 FROM lp_fulfillments WHERE scope=? AND state NOT IN ('DELIVERED','SHIPPED','FAILED','REFUNDED','CANCELLED')").get(scope))fail();
 return {verified:true,previous_order_id:actualPrior.order_id,transactions_authorized:false};
}
