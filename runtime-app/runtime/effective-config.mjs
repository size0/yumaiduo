// One fallback contract for live reception, debug, prompt and settings display.
// Public projections contain only presence/source for credentials.
import {explicitManualAliases} from './manual-intent.mjs';
export const AGENT_DEFAULTS=Object.freeze({model:'deepseek-flash',endpoint:'https://api.deepseek.com/chat/completions',persona:'按当前电影票客服职责接待',precautions:'',reply_style:'简短、自然，直接回答买家当前问题'});
export function resolveAgentConfig(config={},env={}){
  return {...config,model:config.model||AGENT_DEFAULTS.model,endpoint:config.endpoint||AGENT_DEFAULTS.endpoint,
    api_key:config.api_key||env.DEEPSEEK_API_KEY||'',
    agent:{...config.agent,persona:config.agent?.persona||AGENT_DEFAULTS.persona,
      precautions:config.agent?.precautions||AGENT_DEFAULTS.precautions,reply_style:config.agent?.reply_style||AGENT_DEFAULTS.reply_style}};
}
function publicEndpoint(value){
  try{const u=new URL(value);return u.protocol==='https:'?u.origin+u.pathname:'接口地址待核实';}catch{return '接口地址待核实';}
}
export function publicEffectiveSettings(snapshot,env={}){
  const values=snapshot.values||{},saved=values.model||{},sources=snapshot.sources||{};
  return publicAgentConfig({model:saved.model,endpoint:saved.base_url?saved.base_url.replace(/\/+$/,'')+'/chat/completions':undefined,
    agent:values.agent,reception:values.reception,channel_reception:values.features?.channel_reception,call_manual:values.features?.call_manual,
    config_sources:sources,config_revision:snapshot.revision,_key_configured:saved.key_configured===true},env,snapshot.scope);
}
export function publicAgentConfig(raw={},env={},scope){
  const config=resolveAgentConfig(raw,env),sources=raw.config_sources||{};
  const nativeKey=!!raw.api_key||raw._key_configured===true,environmentKey=!nativeKey&&!!env.DEEPSEEK_API_KEY;
  const shopScope=scope?Object.fromEntries(['platform','tenant_id','shop_id'].map(key=>[key,scope[key]])):undefined;
  return {schema_version:1,revision:raw.config_revision,scope:shopScope,
    model:{model:config.model,endpoint:publicEndpoint(config.endpoint),
      model_source:raw.model?sources.model?.model||'configured':'runtime_default',
      endpoint_source:raw.endpoint?sources.model?.base_url||'configured':'runtime_default',
      key_configured:nativeKey||environmentKey,key_hint:nativeKey||environmentKey?'••••':'',
      key_source:nativeKey?sources.model?.api_key||'configured':environmentKey?'runtime_environment':'missing'},
    agent:Object.fromEntries(['persona','precautions','reply_style'].map(key=>[key,{value:config.agent[key],source:raw.agent?.[key]?sources.agent?.[key]||'configured':'runtime_default'}])),
    reception:{enabled:raw.reception?.enabled!==false&&raw.channel_reception?.enabled!==false,source:sources.reception?.enabled||'configured',
      customer_scope:raw.channel_reception?.customer_scope||'',reply_mode:raw.channel_reception?.reply_mode||'',
      components:sources.reception?.components||{},human_pause_seconds:raw.reception?.human_pause_seconds??0},
    manual:{keyword:raw.call_manual?.keyword||'',aliases:explicitManualAliases(raw)},
    integration:'external_agent_runtime',applies_to:'next_turn_saved_configuration'};
}
