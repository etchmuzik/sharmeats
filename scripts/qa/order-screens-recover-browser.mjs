import assert from 'node:assert/strict';

// Opens both order screens on a connection that fails or never answers, in a
// real browser, and never presses anything. The board has to open by itself.
export async function verifyOrderScreensRecover({ browser, sites, openBoard, api }) {
  const checked = [];
  // Parts only an open board has: dispatch's loading placeholder shares the board's own class.
  const surfaces = [
    { surface: 'merchant', role: 'cook', origin: sites.merchant.origin, board: '.merchant-queue', reads: ['merchant_staff', 'orders'] },
    { surface: 'dispatch', role: 'ops', origin: sites.ops.origin, board: '.dispatch-filters', reads: ['users', 'orders'] },
  ];
  const faults = {
    // The answer that left a board stuck in this check: a sign-in only moments old, refused once.
    'refused sign-in': route => route.fulfill({ status: 401, contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: '{"code":"PGRST303","details":null,"hint":null,"message":"JWT issued at future"}' }),
    'no answer': () => {},
  };
  // The restaurant page also reads today's totals from the same table. Only the board counts here.
  const isRead = (url, table) => url.origin === api.origin && url.pathname === '/rest/v1/' + table
    && !url.searchParams.get('select')?.startsWith('subtotal');
  await Promise.all(surfaces.flatMap(({ surface, role, origin, board, reads }) => Object.entries(faults).flatMap(([fault, answer]) =>
    reads.map(async read => {
      const { ctx, page } = await openBoard(browser, origin, role, 'ar');
      try {
        let broken = 0;
        // The first read fails and the screen has to ask again. The staff
        // check and the dispatch board each read the same user row once.
        const failing = read === 'users' ? 2 : 1;
        await page.route(url => isRead(url, read), route =>
          route.request().method() === 'GET' && broken++ < failing ? answer(route) : route.fallback());
        const start = performance.now();
        await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
        const opened = page.locator(board);
        await opened.waitFor();
        assert.ok(broken > failing, 'The failed read was asked for again');
        checked.push({ surface, read, fault, recoveredMs: Math.round(performance.now() - start) });

        if (read !== 'orders') return;
        // The board is open. Its next check never answers, and the one after that must still run.
        const before = broken;
        let stuck = false;
        await page.route(url => isRead(url, 'orders'), route =>
          route.request().method() === 'GET' && !stuck ? (stuck = true, undefined) : route.fallback());
        await page.evaluate(() => { window.dispatchEvent(new Event('online')); });
        const deadline = Date.now() + 60_000;
        while ((!stuck || broken === before) && Date.now() < deadline) await page.waitForTimeout(500);
        assert.ok(stuck && broken > before, surface + ' kept checking for orders after a check that never answered');
        assert.ok(await opened.isVisible());
        checked.push({ surface, read: 'open board', fault: 'no answer', recovered: true });
      } catch (error) {
        throw new Error(surface + ', ' + read + ', ' + fault, { cause: error });
      } finally { await ctx.close(); }
    }))));
  console.log('PASS both order screens recover by themselves ' + JSON.stringify(checked));
  return checked;
}
