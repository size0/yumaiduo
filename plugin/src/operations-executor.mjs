import {ExecutionJournal} from './execution-journal.mjs';
import {executeProductOperation, OperationsError} from './product-operations.mjs';
import {upstreamDiagnostic} from './operations-diagnostics.mjs';
import {createHash} from 'node:crypto';

function canonical(value) {
  if(Array.isArray(value))return value.map(canonical);
  if(value && typeof value==='object')
    return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}

function classifyPolishGatewayRejection(task, receipt) {
  // This specific App gateway gate refuses the request before platform execution.
  // Other HTTP failures can follow an accepted write and remain uncertain.
  if(task.action==='polish_all' && receipt?.status==='UNKNOWN' &&
     receipt.reason==='E_PLUGIN_DEVELOPER_APP_GATEWAY_REQUIRED' &&
     receipt.httpStatus===403 && receipt.stage==='polish_all')
    return {...receipt,status:'FAILED',rejectedBeforeUpstream:true};
  return receipt;
}

function classifyPublishRejection(task, receipt) {
  if(task.action==='publish_physical' && task.payload?.publishChannel==='web_personal' &&
     receipt?.status==='UNKNOWN' && receipt.reason==='E_PRODUCT_PUBLISH_FAILED' &&
     receipt.httpStatus===400 && receipt.stage==='publish' &&
     receipt.upstreamReason==='FAIL_BIZ_PC_NOT_SUPPORT_PUBLISH_OR_EDIT')
    return {...receipt,status:'FAILED',platformRejected:true};
  return receipt;
}

export class OperationsExecutor {
  constructor(directory, client, tenant, {enabled=false}={}) {
    this.journal=new ExecutionJournal(directory);
    this.client=client;
    this.tenant=tenant;
    this.enabled=enabled;
  }
  command(task,verified) {
    if(verified!==true||!task||task.tenant_id!==this.tenant)
      throw new OperationsError('OPERATIONS_UNAUTHORIZED',403);
    if(typeof task.id!=='string'||!/^[a-f0-9]{32}$/.test(task.id))
      throw new OperationsError('TASK_ID_REQUIRED');
    return {command_id:task.id,type:'PRODUCT_OPERATION',tenant_id:task.tenant_id,shop_id:task.shop_id,
      text:JSON.stringify(canonical({action:task.action,payload:task.payload,idempotency_key:task.idempotency_key}))};
  }
  async recover(task,verified) {
    const command=this.command(task,verified);
    if(task.repair_web_badwords!==undefined||task.repair_movie_category!==undefined)
      throw new OperationsError('LEGACY_RECOVERY_REMOVED');
    const shop=await this.client.shops.get(task.shop_id);
    if(shop?.unb!==task.shop_id)throw new OperationsError('SHOP_SCOPE_MISMATCH',403);
    const receipt=classifyPolishGatewayRejection(task,this.journal.receipt(command));
    if(['SUCCEEDED','FAILED'].includes(receipt?.status))return receipt;
    if(task.replay_idempotent===true){
      // Explicit operator repair only, not a background retry. v1.62 caches
      // successful publish responses by the same idempotency key for 24h.
      const webRejected=task.action==='publish_physical'&&task.payload?.publishChannel==='web_personal'&&
        receipt?.reason==='E_PRODUCT_PUBLISH_FAILED'&&receipt?.httpStatus===400&&receipt?.stage==='publish';
      if(!this.enabled||!['publish_virtual','publish_physical'].includes(task.action)||
          (task.action==='publish_physical'&&!webRejected)||receipt?.status!=='UNKNOWN')
        throw new OperationsError('IDEMPOTENT_RECOVERY_NOT_ALLOWED');
      const entry=this.journal.entries().find(e=>e.started?.command_id===task.id);
      const age=Date.now()-Date.parse(entry?.started?.started_at);
      if(!Number.isFinite(age)||age<0||age>=23*60*60*1000)
        throw new OperationsError('IDEMPOTENT_RECOVERY_WINDOW_EXPIRED');
      const repairId=createHash('sha256').update(task.id+':publish-recovery-v1').digest('hex').slice(0,32);
      const repair={...command,command_id:repairId,type:'PRODUCT_OPERATION_RECOVERY'};
      if(!this.journal.begin(repair))return this.journal.receipt(repair)||{status:'UNKNOWN',reason:'RECOVERY_RESULT_MISSING'};
      let recovered;
      try{
        const result=await executeProductOperation(task,this.client,this.tenant,true);
        recovered=result?.confirmed===true&&typeof result.itemId==='string'&&/^\d{1,24}$/.test(result.itemId)
          ?{status:'SUCCEEDED',result,outerId:`ops-${task.id}`}
          :result?.confirmed===false?{status:'AWAITING_CONFIRMATION',result,outerId:`ops-${task.id}`}
          :{status:'UNKNOWN',reason:'UNCONFIRMED_RESULT'};
      }catch(error){recovered=classifyPublishRejection(task,{status:'UNKNOWN',...upstreamDiagnostic(error)});}
      this.journal.finish(repairId,recovered);
      return recovered;
    }
    if(task.action?.startsWith('publish_')&&task.candidate_item_id){
      if(typeof task.candidate_item_id!=='string'||!/^\d{1,24}$/.test(task.candidate_item_id))
        throw new OperationsError('ITEM_ID_REQUIRED');
      const product=await this.client.products.get(task.candidate_item_id);
      if(product?.accountUnb!==task.shop_id||product.itemId!==task.candidate_item_id||
          product.outerId!==`ops-${task.id}`)
        throw new OperationsError('PUBLISH_PRODUCT_IDENTITY_MISMATCH',403);
      return {status:'SUCCEEDED',reason:'VERIFIED_PUBLISHED_PRODUCT',
        result:{confirmed:true,itemId:product.itemId},outerId:product.outerId,
        verification:{accountUnb:product.accountUnb,itemId:product.itemId,outerId:product.outerId}};
    }
    if(task.action?.startsWith('publish_') && receipt?.status==='UNKNOWN'){
      const repairId=createHash('sha256').update(task.id+':publish-recovery-v1').digest('hex').slice(0,32);
      const repaired=this.journal.receipt({...command,command_id:repairId,type:'PRODUCT_OPERATION_RECOVERY'});
      if(repaired)return repaired;
    }
    return receipt??{status:'UNKNOWN',reason:'EXECUTION_RESULT_MISSING'};
  }
  async execute(task, verified) {
    if(!this.enabled||verified!==true||!task||task.tenant_id!==this.tenant)
      throw new OperationsError('OPERATIONS_EXECUTION_DISABLED',403);
    if(typeof task.id!=='string'||!/^[a-f0-9]{32}$/.test(task.id))
      throw new OperationsError('TASK_ID_REQUIRED');
    // Reuse the durable journal, with the complete operation included in its
    // fingerprint. A repeated HTTP dispatch can only read the original receipt.
    const command=this.command(task,verified);
    if(!this.journal.begin(command)) {
      const entry=this.journal.entries().find(e=>e.started?.command_id===task.id);
        return classifyPolishGatewayRejection(task,entry?.result)??{status:'UNKNOWN',reason:'EXECUTION_RESULT_MISSING'};
    }
    let receipt;
    try {
      const result=await executeProductOperation(task,this.client,this.tenant,true);
      const confirmedResult=task.action.startsWith('publish_')||task.action==='edit_web';
      receipt=confirmedResult && result?.confirmed===false
        ?{status:'AWAITING_CONFIRMATION',result,outerId:`ops-${task.id}`}
        :confirmedResult && result?.confirmed===true && typeof result.itemId==='string' && result.itemId &&
          (task.action!=='edit_web'||result.itemId===task.payload.item_id)
        ?{status:'SUCCEEDED',result,outerId:`ops-${task.id}`}
        :!confirmedResult && result?.ok===true
        ?{status:'SUCCEEDED',result}
        :{status:'UNKNOWN',reason:'UNCONFIRMED_RESULT',result:result??null};
    } catch(error) {
      // Only our own pre-write validation errors prove no SDK write happened.
      // Supplier HTTP failures can follow an accepted write; retain uncertainty.
      receipt=error?.publishWriteAttempted===true
        ?{status:'UNKNOWN',...upstreamDiagnostic(error)}
        :error instanceof OperationsError
        ?{status:'FAILED',reason:error.code}
        :{status:error?.publishWriteAttempted===false?'FAILED':'UNKNOWN',...upstreamDiagnostic(error)};
        receipt=classifyPolishGatewayRejection(task,receipt);
        receipt=classifyPublishRejection(task,receipt);
    }
    this.journal.finish(task.id,receipt);
    return receipt;
  }
}
