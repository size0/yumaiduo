// Two different clocks guard a dispatchable command -- do not conflate them:
//
//   * ABSOLUTE lifetime, measured from `commands.created`, never refreshed.
//     Once it passes, the command may not be claimed or handed to a platform
//     again, no matter how often it is re-claimed. `store.claim` filters it out
//     and the wire expiry below is clamped to it.
//   * the per-claim `expires_at` that channel-api builds as `now + 5 min` and
//     refreshes on every claim. It only says "this envelope is fresh for the
//     next few minutes". On its own it lets a command live forever: each claim
//     mints a new window. That is the defect this module fixes.
//
// Both are enforced together: a fresh envelope can never outlive the absolute
// deadline of the command it carries.
export const CLAIM_WINDOW_MS=300000;
export const ABSOLUTE_LIFETIME_MS=Object.freeze({default:30*60000,reprice:10*60000,ship:10*60000});
export function absoluteLifetimeMs(type){return ABSOLUTE_LIFETIME_MS[type]??ABSOLUTE_LIFETIME_MS.default;}
export function absoluteDeadlineMs(command){
  const created=Number(command?.created);
  if(!Number.isSafeInteger(created)||created<=0)return Infinity;
  return created+absoluteLifetimeMs(command?.type);
}
export function absoluteExpired(command,now=Date.now()){return now>absoluteDeadlineMs(command);}
// The envelope handed to the platform on THIS claim. It is the ordinary claim
// window, capped by the command's absolute deadline, so a late claim cannot
// extend the command's life past commands.created + absolute lifetime.
export function wireExpiresAt(command,now=Date.now()){
  const deadline=absoluteDeadlineMs(command);
  return new Date(Math.min(now+CLAIM_WINDOW_MS,deadline)).toISOString();
}
// Pending commands whose absolute lifetime already passed. They are retired by
// the recovery tick instead of being handed out again.
export function expiredPendingCommands(store,now=Date.now()){
  return store.db.prepare("SELECT * FROM commands WHERE status='pending' AND receipt IS NULL AND created<=?-(CASE WHEN type IN ('reprice','ship') THEN ? ELSE ? END) ORDER BY created").all(now,ABSOLUTE_LIFETIME_MS.reprice,ABSOLUTE_LIFETIME_MS.default);
}
