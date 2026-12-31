// Validate this manual release on the ephemeral EAS runner without logging credentials.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const env = process.env;
const requireOk = (ok, what) => { if (!ok) throw Error('Release check failed: ' + what); };
const direct = env.RELEASE_CHANNEL === 'direct';
const platforms = direct ? ['android'] : ['ios','android'];
const target = direct ? '1.2.7-direct' : '1.2.7';
const name = 'eg.sharmeats.customer';
const project = 'd3628b78-b35a-4d15-a48a-c12b9579b682';
const backend = 'ilqpsebcfbaoaogimhud';
const url = 'https://' + backend + '.supabase.co';
// EAS updates disable dotenv discovery. Keep the public contact baked into all three clients.
const support = require('node:util').parseEnv(fs.readFileSync('.env.production','utf8')).EXPO_PUBLIC_SUPPORT_WHATSAPP_PHONE;
requireOk(/^\+[1-9]\d{6,14}$/.test(support) && (!env.EXPO_PUBLIC_SUPPORT_WHATSAPP_PHONE || env.EXPO_PUBLIC_SUPPORT_WHATSAPP_PHONE === support), 'support contact');
requireOk(['production','direct'].includes(env.RELEASE_CHANNEL), 'channel');
requireOk(env.EXPO_PUBLIC_GIT_SHA === env.GITHUB_SHA && /^[0-9a-f]{40}$/.test(env.GITHUB_SHA), 'commit');
requireOk(env.EXPO_NO_DOTENV === '1' && !fs.existsSync('dist'), 'clean export');
requireOk(env.EXPO_PUBLIC_SUPABASE_URL === url && env.EXPO_PUBLIC_USE_SUPABASE === 'true', 'production origin');
requireOk(env.EXPO_PUBLIC_PAYMENTS_CARD_ENABLED === 'false' && env.EXPO_PUBLIC_SCHEDULED_ORDERS_ENABLED === 'false','payment and schedule flags');
const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';
if (!/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(key)) {
  let claims;
  try { claims=JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()); } catch {}
  requireOk(claims?.role === 'anon' && claims.ref === backend && claims.exp*1000>Date.now(),'public client key');
}
const config = require('../app.config.js')().expo;
requireOk(config.version === '1.2.7' && config.extra.eas.projectId === project && config.updates.url === 'https://u.expo.dev/'+project, 'EAS project');
requireOk(config.extra.privateQaFixtures === false && config.updates.enabled !== false, 'live mode');
requireOk(config.ios.bundleIdentifier === name && config.android.package === name + (direct?'.direct':''), 'package');
requireOk(direct ? config.runtimeVersion === target && config.updates.requestHeaders?.['expo-channel-name'] === 'direct'
  : config.runtimeVersion.policy === 'appVersion' && !config.updates.requestHeaders?.['expo-channel-name'], 'runtime');
console.log('Validated production settings',env.RELEASE_CHANNEL,target,platforms);
const outArgs=platforms.flatMap(p=>['--platform',p]);
const childEnv={...env,NODE_ENV:'production',EXPO_NO_TELEMETRY:'1',EXPO_PUBLIC_SUPPORT_WHATSAPP_PHONE:support};
delete childEnv.EXPO_TOKEN;
execFileSync(process.execPath,['node_modules/expo/bin/cli','export','--output-dir','dist','--dump-assetmap',...outArgs],{env:childEnv,stdio:'inherit'});
const data=JSON.parse(fs.readFileSync('dist/metadata.json','utf8')).fileMetadata;
requireOk(Object.keys(data).sort().join(',')===platforms.slice().sort().join(','),'exported platforms');
for(const platform of platforms) {
  const {bundle,assets}=data[platform];
  const bytes=fs.readFileSync(path.join('dist',bundle));
  requireOk(bytes.includes(url) && bytes.includes(key), 'production values embedded in '+platform);
  requireOk(bytes.includes(support), 'support contact embedded in '+platform);
  requireOk(assets.length>0 && assets.every(a=>fs.statSync(path.join('dist',a.path)).size>0),'referenced assets');
  console.log('Verified',platform,target,assets.length,'assets, bundle SHA256',crypto.createHash('sha256').update(bytes).digest('hex'));
}
fs.writeFileSync(path.join(env.RUNNER_TEMP,'verified-127'),env.GITHUB_SHA+':'+env.RELEASE_CHANNEL,{flag:'wx'});
