// Explicitly enrolled stores in the authenticated cloud tenant. New stores are
// configured off until the operator starts them; inbound data cannot enroll one.
export const xianyuShopIds=Object.freeze(['2313315754','3341827408','2221355156986']);
export function xianyuShopAllowed(identity){
 return identity?.platform==='xianyu'&&identity.tenant_id==='107'&&xianyuShopIds.includes(identity.shop_id);
}
