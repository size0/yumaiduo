import {createBackendRequest} from './backend-request.mjs';

// A model/tool conversation can outlive the normal 15-second command deadline.
// Only event processing gets this deadline; claim/auth/write calls are unchanged.
export function createEventPoll({url,secret,timeoutMs=120000,fetchImpl=fetch}) {
  const request=createBackendRequest({url,secret,timeoutMs,fetchImpl});
  return ()=>request('/api/v1/events/run-due','POST',{});
}
