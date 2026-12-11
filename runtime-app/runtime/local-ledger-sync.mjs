// Publication and background observation share the existing drain guard.
// allSettled is essential: a failed branch must not leave detached work alive.
export async function localLedgerTick({publish,refresh}){
 const results=await Promise.allSettled([Promise.resolve().then(publish),Promise.resolve().then(refresh)]);
 if(results[0].status==='rejected')throw results[0].reason;
 return results[0].value===true||results[1].status==='fulfilled'&&results[1].value===true;
}
