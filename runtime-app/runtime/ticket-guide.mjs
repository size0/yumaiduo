// Optional shop instructions follow genuine ticket delivery, never replace it.
import {createHash} from 'node:crypto';
import {scopeKey} from './store.mjs';
import {ticketEvidence,verifySupplierTicket} from './ticket-evidence.mjs';
import {receptionAllowed} from './operator-policy.mjs';
import {verifiedTicketPayment} from './feature-policy.mjs';

export function createTicketGuide({store,business,readOrder,deliveryEnabled=()=>false}){
  store.db.exec(`CREATE TABLE IF NOT EXISTS ticket_guides(source_id TEXT PRIMARY KEY,scope TEXT NOT NULL,spec TEXT NOT NULL,status TEXT NOT NULL,command_id TEXT,next_at INTEGER NOT NULL);`);
  let busy=false;
  const active=(identity,cfg,spec)=>deliveryEnabled()&&cfg.ticket_guide?.enabled===true&&cfg.ticket_guide.sha256===spec.sha256&&receptionAllowed(identity,cfg)&&!store.session(scopeKey(identity))?.human;
  const evidence=(scope,spec)=>{
    const saved=ticketEvidence(store,scope,spec.selector,{requireDelivery:true});
    return saved?.source_command_id===spec.source_id&&saved.platform_order_id===spec.order_id&&saved.amount_cents===spec.amount_cents&&saved.source_body?.ticket_guide?.enabled===true&&saved.source_body.ticket_guide.sha256===spec.sha256?saved:null;
  };
  function register(scope,eventId,body,id){
    if(!['issuance','lp_ticket'].includes(body.notice_kind)||body.ticket_guide?.enabled!==true||! /^[a-f0-9]{64}$/.test(body.ticket_guide.sha256))return;
    const selector=body.lp_job_id?{lp_job_id:body.lp_job_id}:{issuance_order_id:body.issuance_order_id};
    const spec={source_id:id,event_id:eventId,selector,order_id:body.order_id,amount_cents:body.expected_amount_cents,sha256:body.ticket_guide.sha256};
    if(!evidence(scope,spec))return;
    store.db.prepare("INSERT OR IGNORE INTO ticket_guides VALUES(?,?,?,'pending',NULL,?)").run(id,scope,JSON.stringify(spec),Date.now());
  }
  const finish=(id,status)=>store.db.prepare('UPDATE ticket_guides SET status=? WHERE source_id=?').run(status,id);
  async function tick(){
    if(busy)return false;busy=true;
    try{
      const row=store.db.prepare("SELECT * FROM ticket_guides WHERE status='pending' AND next_at<=? ORDER BY next_at LIMIT 1").get(Date.now());
      if(!row)return false;
      store.db.prepare('UPDATE ticket_guides SET next_at=? WHERE source_id=?').run(Date.now()+30000,row.source_id);
      const spec=JSON.parse(row.spec),identity=store.session(row.scope)?.identity;
      if(!identity||!evidence(row.scope,spec)){finish(row.source_id,'cancelled');return true;}
      let cfg=await business(identity,'config',{});
      if(!active(identity,cfg,spec)){finish(row.source_id,'cancelled');return true;}
      if(store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running') LIMIT 1").get(row.scope))return true;
      if(!await verifySupplierTicket(evidence(row.scope,spec),business)){finish(row.source_id,'cancelled');return true;}
      const facts=await readOrder(identity,spec.order_id);
      if(facts.after_sale_pending||!verifiedTicketPayment(facts,spec.amount_cents)){finish(row.source_id,'cancelled');return true;}
      const image=await business(identity,'ticket_guide_image',{sha256:spec.sha256});
      if(typeof image?.png!=='string'||image.png.length>7*1024*1024||image.sha256!==spec.sha256)throw Error('TICKET_GUIDE_ASSET_INVALID');
      const bytes=Buffer.from(image.png,'base64');
      if(bytes.length>5*1024*1024||bytes.toString('base64')!==image.png||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||createHash('sha256').update(bytes).digest('hex')!==spec.sha256)throw Error('TICKET_GUIDE_ASSET_INVALID');
      cfg=await business(identity,'config',{});
      const id='ticket-guide:'+row.source_id;
      store.db.exec('BEGIN IMMEDIATE');try{
        if(!active(identity,cfg,spec)||!evidence(row.scope,spec)){finish(row.source_id,'cancelled');store.db.exec('COMMIT');return true;}
        if(store.db.prepare("SELECT status FROM ticket_guides WHERE source_id=?").get(row.source_id)?.status==='pending'){
          store.enqueue(row.scope,id,'image',{identity,png:image.png,notice_kind:'ticket_guide',source_command_id:row.source_id,asset_sha256:spec.sha256,order_id:spec.order_id,expected_amount_cents:spec.amount_cents,...spec.selector},id);
          store.db.prepare("UPDATE ticket_guides SET status='queued',command_id=? WHERE source_id=? AND status='pending'").run(id,row.source_id);
        }
        store.db.exec('COMMIT');
      }catch(error){store.db.exec('ROLLBACK');throw error;}
      return true;
    }finally{busy=false;}
  }
  async function authorize(command){
    const row=store.db.prepare("SELECT * FROM ticket_guides WHERE source_id=? AND scope=? AND command_id=? AND status='queued'").get(command.source_command_id,scopeKey(command.identity),command.id);
    if(!row)return false;
    const spec=JSON.parse(row.spec),saved=evidence(row.scope,spec);
    if(!saved||command.asset_sha256!==spec.sha256||command.order_id!==spec.order_id||command.expected_amount_cents!==spec.amount_cents||createHash('sha256').update(Buffer.from(command.png,'base64')).digest('hex')!==spec.sha256)return false;
    let cfg=await business(command.identity,'config',{});
    if(!active(command.identity,cfg,spec)||!await verifySupplierTicket(saved,business))return false;
    const facts=await readOrder(command.identity,spec.order_id);
    cfg=await business(command.identity,'config',{});
    return active(command.identity,cfg,spec)&&!!evidence(row.scope,spec)&&!facts.after_sale_pending&&verifiedTicketPayment(facts,spec.amount_cents)
      &&store.db.prepare("SELECT status FROM commands WHERE id=? AND scope=?").get(command.id,row.scope)?.status==='running';
  }
  function receipt(command,result){
    if(command.notice_kind!=='ticket_guide')return;
    const status=result.status==='succeeded'&&result.message_id?'delivered':['unknown','failed','cancelled'].includes(result.status)?'review':null;
    if(status)store.db.prepare('UPDATE ticket_guides SET status=? WHERE command_id=? AND scope=?').run(status,command.id,scopeKey(command.identity));
  }
  return {register,tick,authorize,receipt};
}
