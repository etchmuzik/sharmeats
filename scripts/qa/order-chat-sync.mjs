// Order chat through the real local API and Realtime server, with separate signed-in
// clients for each person. Made-up accounts on the disposable loopback stack only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const { createClient } = createRequire(new URL('../../apps/restaurant/package.json', import.meta.url))('@supabase/supabase-js');
const root = new URL('../../', import.meta.url).pathname;
const status = execFileSync('supabase', ['status', '-o', 'env'], { cwd: process.env.SUPABASE_WORKDIR ?? root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const env = Object.fromEntries([...status.matchAll(/^(\w+)="([^"]*)"$/gm)].map(match => [match[1], match[2]]));
assert.equal(new URL(env.API_URL).origin, 'http://127.0.0.1:54321');
const sql = text => execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:54322/postgres', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', text], { encoding: 'utf8' }).trim();
assert.equal(sql("select not exists(select from public.platform_settings where key='functions_base_url' and coalesce(value #>> '{}','') <> '')"), 't', 'Alerts must have nowhere to go');

const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(env.API_URL, env.SERVICE_ROLE_KEY, options);
const run = randomUUID().slice(0, 8);
const password = 'Qa1!' + randomUUID();
const people = {};
for (const who of ['customer', 'stranger', 'cook', 'colleague', 'leaver', 'rider', 'newRider', 'otherCook']) {
  const email = `${who.toLowerCase()}.${run}@order-chat.example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  assert.equal(error, null);
  people[who] = { id: data.user.id, email };
}
const id = Object.fromEntries(['venue', 'otherVenue', 'driver', 'newDriver', 'order', 'cancelled'].map(name => [name, randomUUID()]));
const orderRow = (order, code) => `insert into public.orders(id,short_code,user_id,restaurant_id,restaurant_name,address_snapshot,items,subtotal_egp,delivery_fee_egp,tax_egp,total_egp,payment_method_kind,payment_label,eta_at,status)
  values('${order}','${code}','${people.customer.id}','${id.venue}','Chat fixture','{}','[]',1,1,0,2,(enum_range(null::public.payment_kind_type))[1],'Cash',now(),'preparing');`;
sql(`begin; set local session_replication_role=replica;
  update public.users set role='merchant_staff' where id in ('${people.cook.id}','${people.colleague.id}','${people.leaver.id}','${people.otherCook.id}');
  update public.users set role='driver' where id in ('${people.rider.id}','${people.newRider.id}');
  insert into public.restaurants(id,slug,name,cover_image,zone,vertical_id,is_active) values('${id.venue}','chat-${run}','Chat fixture','','naama','food',true),('${id.otherVenue}','chat-other-${run}','Other fixture','','naama','food',true);
  insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values('${people.cook.id}','${id.venue}','owner'),('${people.colleague.id}','${id.venue}','staff'),('${people.leaver.id}','${id.venue}','staff'),('${people.otherCook.id}','${id.otherVenue}','owner');
  insert into public.drivers(id,profile_id,name,status,is_verified,is_active,home_zone) values('${id.driver}','${people.rider.id}','Rider','offline',true,true,'naama'),('${id.newDriver}','${people.newRider.id}','New rider','offline',true,true,'naama');
  ${orderRow(id.order, 'C1' + run.slice(0, 4))} ${orderRow(id.cancelled, 'C2' + run.slice(0, 4))} commit;`);
const setOrder = (order, change) => sql(`set session_replication_role=replica; update public.orders set ${change} where id='${order}'`);

// The kitchen's second device goes through this relay, so its connection can be cut.
const links = new Set();
const relay = net.createServer(near => {
  const far = net.connect(54321, '127.0.0.1');
  links.add(near);
  near.pipe(far).pipe(near);
  for (const socket of [near, far]) socket.on('error', () => {}).on('close', () => { near.destroy(); far.destroy(); links.delete(near); });
}).listen(0, '127.0.0.1');
await new Promise(done => relay.once('listening', done));

const devices = {};
async function device(name, who, url = env.API_URL) {
  const client = createClient(url, env.ANON_KEY, options);
  const { error } = await client.auth.signInWithPassword({ email: people[who].email, password });
  assert.equal(error, null);
  // As in the apps: read on join, read again once database changes start, and add live rows.
  const seen = new Map();
  let live = 0;
  const read = async () => { const { data } = await client.from('order_messages').select('id,body').eq('order_id', id.order); for (const row of data ?? []) seen.set(row.id, row.body); };
  const ready = new Promise(done => {
    client.channel('chat:' + name)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'order_messages', filter: 'order_id=eq.' + id.order }, event => { live++; seen.set(event.new.id, event.new.body); })
      .on('system', {}, event => { if (event.extension === 'postgres_changes' && event.status === 'ok') { void read(); done(); } })
      .subscribe(state => { if (state === 'SUBSCRIBED') void read(); });
  });
  devices[name] = { client, seen, ready, live: () => live };
}
await Promise.all([['customer', 'customer'], ['customerTablet', 'customer'], ['cook', 'cook'], ['colleague', 'colleague'], ['leaver', 'leaver'],
  ['rider', 'rider'], ['newRider', 'newRider'], ['stranger', 'stranger'], ['otherCook', 'otherCook']].map(([name, who]) => device(name, who))
  .concat(device('cookTablet', 'cook', 'http://127.0.0.1:' + relay.address().port)));
await Promise.all(Object.values(devices).map(d => d.ready));

const rpc = (name, fn, args) => devices[name].client.rpc(fn, args);
async function send(name, body, order = id.order, clientId = randomUUID()) {
  const { data, error } = await rpc(name, 'send_order_message', { p_order_id: order, p_body: body, p_client_id: clientId });
  if (error) throw new Error(error.message);
  return data;
}
const unread = async name => (await rpc(name, 'my_unread_message_count')).data;
const read = async name => assert.equal((await rpc(name, 'mark_order_thread_read', { p_order_id: id.order })).error, null);
async function arrives(names, message, within = 5000) {
  const start = Date.now();
  while (names.some(name => devices[name].seen.get(message.id) !== message.body)) {
    assert.ok(Date.now() - start < within, 'Not received by ' + names.filter(name => !devices[name].seen.has(message.id)).join(', '));
    await delay(25);
  }
  return Date.now() - start;
}

const kitchen = ['cook', 'cookTablet', 'colleague'];
const text = 'بدون بصل 🧅 من فضلك\nوشكراً';
const toKitchen = await arrives([...kitchen, 'customerTablet'], await send('customer', text));
const toCustomer = await arrives(['customer', 'customerTablet', ...kitchen], await send('cook', 'Ready in 5 minutes'));
console.log(`PASS both directions on every device, in ${toKitchen} ms and ${toCustomer} ms`);

// Installed apps send two arguments. Retrying one id stores one message.
const old = await rpc('customer', 'send_order_message', { p_order_id: id.order, p_body: 'From an installed app' });
assert.equal(old.error, null);
await arrives(kitchen, old.data);
const key = randomUUID();
const [first, again] = [await send('customer', 'Once', id.order, key), await send('customer', 'Once', id.order, key)];
assert.equal(first.id, again.id);
console.log('PASS installed app call, and one message after a repeated send');

for (const name of ['cook', 'customer']) await read(name);
assert.deepEqual([await unread('cook'), await unread('colleague'), await unread('customer')], [0, 0, 0]);
setOrder(id.order, `assigned_driver_id='${id.driver}'`);
await arrives([...kitchen, 'rider'], await send('customer', 'Please hurry'));
await read('rider');
assert.deepEqual([await unread('rider'), await unread('cook'), await unread('colleague')], [0, 1, 1], 'A rider reading must not clear the kitchen');
await send('cook', 'Leaving now');
assert.deepEqual([await unread('customer'), await unread('colleague'), await unread('rider')], [1, 1, 1]);
await read('colleague');
assert.equal(await unread('cook'), 0);
console.log('PASS unread counts for the customer, the kitchen and the rider');

// Cut the connection, send, and expect the missing message without reopening the chat.
const before = devices.cookTablet.live();
for (const link of links) link.destroy();
const missed = await send('customer', 'Sent while the tablet was offline');
await arrives(['cook'], missed);
const recovery = await arrives(['cookTablet'], missed, 30000);
for (let i = 0; devices.cookTablet.live() === before; i++) {
  assert.ok(i < 20, 'Live updates resume');
  await arrives(['cookTablet'], await send('customer', 'After reconnecting ' + i));
}
assert.equal([...devices.cookTablet.seen.values()].filter(body => body === missed.body).length, 1);
console.log(`PASS a cut connection caught up in ${recovery} ms`);

// People who left the restaurant or the delivery, and people who were never in it.
sql(`delete from public.merchant_staff where profile_id='${people.leaver.id}'`);
setOrder(id.order, `assigned_driver_id='${id.newDriver}'`);
const outsiders = ['leaver', 'rider', 'stranger', 'otherCook'];
const counts = outsiders.map(name => devices[name].seen.size);
const secret = await send('customer', 'Only for this order');
await arrives([...kitchen, 'newRider'], secret);
await delay(500);
assert.deepEqual(outsiders.map(name => devices[name].seen.size), counts, 'No live message may reach an outsider');
assert.deepEqual(counts.slice(2), [0, 0]);
for (const name of outsiders) {
  const { client } = devices[name];
  assert.deepEqual((await client.from('order_messages').select('id')).data, []);
  await assert.rejects(send(name, 'x'), /NOT_AUTHORIZED/);
  assert.equal((await rpc(name, 'mark_order_thread_read', { p_order_id: id.order })).error?.message, 'NOT_AUTHORIZED');
  assert.deepEqual((await rpc(name, 'merchant_order_threads')).data, []);
  assert.equal(await unread(name), 0);
}
for (const name of ['customer', 'cook']) {
  const table = devices[name].client.from('order_messages');
  assert.match((await table.insert({ order_id: id.order, sender_id: people.customer.id, sender_role: 'merchant_staff', body: 'x' })).error.message, /permission denied/);
  assert.match((await table.update({ body: 'x' }).eq('id', secret.id)).error.message, /permission denied/);
  assert.match((await table.delete().eq('id', secret.id)).error.message, /permission denied/);
}
const anonymous = createClient(env.API_URL, env.ANON_KEY, options);
for (const result of [await anonymous.from('order_messages').select('id'), await anonymous.rpc('send_order_message', { p_order_id: id.order, p_body: 'x' }), await anonymous.rpc('merchant_order_threads')]) {
  assert.match(result.error.message, /permission denied/);
}
console.log('PASS former staff, a replaced rider, strangers and visitors read and write nothing');

setOrder(id.cancelled, "status='cancelled'");
await read('cook');
await send('customer', 'About the cancelled order', id.cancelled);
assert.equal(await unread('cook'), 1);
const { data: threads } = await rpc('cook', 'merchant_order_threads');
assert.deepEqual(threads.map(row => [row.order_id, row.unread, row.order_status]), [[id.cancelled, 1, 'cancelled'], [id.order, 0, 'preparing']]);
assert.ok(threads.every(row => !('body' in row)));
console.log('PASS a message about a finished order still reaches the kitchen');

// Alerts name no person and carry no message text.
assert.equal(sql(`select count(*) > 0 and bool_and(custom_title is null and custom_body is null) from public.push_messages where event='new_message' and order_id in ('${id.order}','${id.cancelled}')`), 't');
console.log('PASS alerts without private details');
relay.close();
process.exit(0);
