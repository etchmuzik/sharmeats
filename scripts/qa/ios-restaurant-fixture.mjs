// Synthetic GoTrue/PostgREST responses for the iOS restaurant UI only.
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';

const email = 'cook@fixture.invalid';
const password = process.env.IOS_SMOKE_PASSWORD;
if (!password) throw new Error('Missing disposable simulator password');
const actor = { id: randomUUID(), aud: 'authenticated', role: 'authenticated', email,
  created_at: new Date().toISOString(), app_metadata: {}, user_metadata: {}, identities: [] };
const sessionToken = [JSON.stringify({ alg: 'HS256', typ: 'JWT' }), JSON.stringify({
  sub: actor.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600,
})].map(value => Buffer.from(value).toString('base64url')).concat(randomBytes(32).toString('base64url')).join('.');
const restaurant = randomUUID();
const order = { id: '1c5b3856-5b76-4224-8c01-5ed4a0c3ec9a', short_code: 'SE-IOS300', restaurant_id: restaurant,
  status: 'accepted', payment_method: 'cash_on_delivery', payment_status: 'pending', fulfillment_type: 'delivery',
  total_egp: 300, items: [{ name: 'Simulator fixture meal', quantity: 2 }], address_snapshot: null,
  aggregate_allergens: [], customer_phone: null, scheduled_for: null, placed_at: new Date().toISOString() };
const counts = { passwordSignIns: 0, kitchenReads: 0, queueReads: 0, coldKitchenReads: 0, coldQueueReads: 0, coldOrderReads: 0 };
let armed = false;

createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
  const send = (code, value) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(value === undefined ? undefined : JSON.stringify(value));
  };
  if (req.method === 'GET' && pathname === '/fixture/health') return send(200, { ready: true });
  if (req.method === 'POST' && pathname === '/fixture/cold-start') {
    if (counts.passwordSignIns !== 1 || !counts.kitchenReads || !counts.queueReads) return send(409, counts);
    armed = true;
    return send(200, counts);
  }
  if (req.method === 'GET' && pathname === '/fixture/evidence') {
    return send(armed && counts.passwordSignIns === 1 && counts.coldOrderReads > 0 ? 200 : 409,
      { scope: 'iOS Simulator, standalone restaurant Release, synthetic loopback Auth and PostgREST', orderId: order.id, ...counts });
  }
  if (req.method === 'POST' && pathname === '/auth/v1/token' && searchParams.get('grant_type') === 'password') {
    let raw = '';
    for await (const part of req) raw += part;
    let credentials;
    try { credentials = JSON.parse(raw); } catch { return send(400, { message: 'Malformed body' }); }
    if (credentials.email !== email || credentials.password !== password || armed) return send(401, { message: 'Invalid fixture credentials' });
    counts.passwordSignIns++;
    return send(200, { access_token: sessionToken, refresh_token: 'disposable-ios-refresh', expires_in: 3600, token_type: 'bearer', user: actor });
  }
  if (req.headers.authorization !== 'Bearer ' + sessionToken) return send(401, { message: 'Missing fixture session' });
  if (pathname === '/auth/v1/user') return send(200, actor);
  if (pathname === '/rest/v1/merchant_staff') {
    counts.kitchenReads++;
    if (armed) counts.coldKitchenReads++;
    return send(200, [{ restaurant_id: restaurant, staff_role: 'owner', restaurants: { name: 'Simulator Test Kitchen', is_open: true } }]);
  }
  if (pathname === '/rest/v1/orders') {
    if (searchParams.has('restaurant_id')) {
      counts.queueReads++;
      if (armed) counts.coldQueueReads++;
      return send(200, []);
    }
    if (armed && searchParams.get('id') === 'eq.' + order.id) {
      counts.coldOrderReads++;
      return send(200, req.headers.accept?.includes('vnd.pgrst.object') ? order : [order]);
    }
    return send(404, { message: 'Unknown fixture order' });
  }
  if (pathname === '/rest/v1/restaurants') return send(200, []);
  if (pathname === '/rest/v1/rpc/my_unread_message_count') return send(200, 0);
  return send(404, { message: 'No fixture for this route' });
}).listen(54325, '127.0.0.1');
