// Validate this manual release on the ephemeral EAS runner without logging credentials.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const env = process.env;
const requireOk = (ok, what) => { if (!ok) throw Error('Release check failed: ' + what); };
const direct = env.RELEASE_CHANNEL === 'direct';
const platforms = direct ? ['android'] : ['ios','android'];
const app = env.RELEASE_APP;
const releases = {
  customer: ['1.2.7', 'd3628b78-b35a-4d15-a48a-c12b9579b682'],
  driver: ['1.1.3', '85b2822a-7672-4a68-b7af-364773c5500c'],
  restaurant: ['1.1.2', 'b0ee1d33-9c44-4d2a-9711-ec2d4f374eb0'],
};
requireOk(Object.hasOwn(releases, app) && path.basename(process.cwd()) === app, 'app');
requireOk(!direct || app === 'customer', 'Direct app');
const [version, project] = releases[app];
const target = version + (direct ? '-direct' : '');
const name = 'eg.sharmeats.' + app;
const backend = 'ilqpsebcfbaoaogimhud';
const url = 'https://' + backend + '.supabase.co';
// Overlay only the public values used by the corresponding signed build profile.
const build = JSON.parse(fs.readFileSync('eas.json','utf8')).build;
const profile = direct ? build.direct : build.production;
requireOk(profile.channel === env.RELEASE_CHANNEL && (!direct || profile.extends === 'production'), 'profile');
for (const [field, value] of Object.entries({...build.production.env, ...profile.env})) {
  if (!field.startsWith('EXPO_PUBLIC_')) continue;
  requireOk(!env[field] || env[field] === value, 'production setting ' + field);
  env[field] = value;
}
requireOk(!!env.EXPO_PUBLIC_SENTRY_DSN, 'crash reporting');
if (app === 'customer') {
  const support = require('node:util').parseEnv(fs.readFileSync('.env.production','utf8')).EXPO_PUBLIC_SUPPORT_WHATSAPP_PHONE;
  requireOk(/^\+[1-9]\d{6,14}$/.test(support) && (!env.EXPO_PUBLIC_SUPPORT_WHATSAPP_PHONE || env.EXPO_PUBLIC_SUPPORT_WHATSAPP_PHONE === support), 'support contact');
  env.EXPO_PUBLIC_SUPPORT_WHATSAPP_PHONE = support;
  requireOk(env.EXPO_PUBLIC_USE_SUPABASE === 'true', 'production database mode');
  requireOk(env.EXPO_PUBLIC_PAYMENTS_CARD_ENABLED === 'false' && env.EXPO_PUBLIC_SCHEDULED_ORDERS_ENABLED === 'false','payment and schedule flags');
}
requireOk(['production','direct'].includes(env.RELEASE_CHANNEL), 'channel');
requireOk(env.EXPO_PUBLIC_GIT_SHA === env.GITHUB_SHA && /^[0-9a-f]{40}$/.test(env.GITHUB_SHA), 'commit');
requireOk(env.EXPO_NO_DOTENV === '1' && !fs.existsSync('dist'), 'clean export');
requireOk(env.EXPO_PUBLIC_SUPABASE_URL === url, 'production origin');
const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';
if (!/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(key)) {
  let claims;
  try { claims=JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()); } catch {}
  requireOk(claims?.role === 'anon' && claims.ref === backend && claims.exp*1000>Date.now(),'public client key');
}
const config = require(path.resolve('app.config.js'))().expo;
requireOk(config.version === version && config.extra.eas.projectId === project && config.updates.url === 'https://u.expo.dev/'+project, 'EAS project');
requireOk(!config.extra.privateQaFixtures && config.updates.enabled !== false && config.extra.releaseCommit === env.GITHUB_SHA, 'live mode');
requireOk(config.ios.bundleIdentifier === name && config.android.package === name + (direct?'.direct':''), 'package');
requireOk(direct ? config.runtimeVersion === target && config.updates.requestHeaders?.['expo-channel-name'] === 'direct'
  : config.runtimeVersion.policy === 'appVersion' && !config.updates.requestHeaders?.['expo-channel-name'], 'runtime');
console.log('Validated production settings',env.RELEASE_CHANNEL,target,platforms);
const outArgs=platforms.flatMap(p=>['--platform',p]);
const childEnv={...env,NODE_ENV:'production',EXPO_NO_TELEMETRY:'1'};
delete childEnv.EXPO_TOKEN;
execFileSync(process.execPath,['node_modules/expo/bin/cli','export','--output-dir','dist','--dump-assetmap',...outArgs],{env:childEnv,stdio:'inherit'});
const data=JSON.parse(fs.readFileSync('dist/metadata.json','utf8')).fileMetadata;
requireOk(Object.keys(data).sort().join(',')===platforms.slice().sort().join(','),'exported platforms');
for(const platform of platforms) {
  const {bundle,assets}=data[platform];
  const bytes=fs.readFileSync(path.join('dist',bundle));
  requireOk(bytes.includes(url) && bytes.includes(key), 'production values embedded in '+platform);
  requireOk(bytes.includes('send_order_message') && bytes.includes('p_client_id') && bytes.includes('mark_order_thread_read'), 'chat transport in '+platform);
  requireOk(bytes.includes(env.EXPO_PUBLIC_SENTRY_DSN), 'crash reporting in '+platform);
  if (app === 'customer') {
    requireOk(bytes.includes(env.EXPO_PUBLIC_SUPPORT_WHATSAPP_PHONE), 'support contact embedded in '+platform);
    requireOk(bytes.includes(env.EXPO_PUBLIC_POSTHOG_API_KEY), 'analytics in '+platform);
  }
  requireOk(assets.length>0 && assets.every(a=>fs.statSync(path.join('dist',a.path)).size>0),'referenced assets');
  console.log('Verified',platform,target,assets.length,'assets, bundle SHA256',crypto.createHash('sha256').update(bytes).digest('hex'));
}
fs.writeFileSync(path.join(env.RUNNER_TEMP,'verified-127'),env.GITHUB_SHA+':'+env.RELEASE_CHANNEL,{flag:'wx'});
