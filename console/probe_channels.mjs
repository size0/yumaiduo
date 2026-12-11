import {readConsoleChannels} from './console-channels.mjs';

const fetcher = (url, opts) => fetch(url, opts);
try {
  const {shops, identities} = await readConsoleChannels(fetcher, '107');
  console.log('shops:', shops.length, 'identities:', identities.size);
  for (const [k, v] of identities) console.log('  identity', k, JSON.stringify(v));
  for (const s of shops) console.log('  shop', s.platform, s.shop_id, 'agent_managed=' + s.agent_managed);
} catch (e) {
  console.log('ERR', e && e.message);
}
