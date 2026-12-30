import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareDecisionTicket } from './order-decision-browser.mjs';
import { phoneViewport } from './order-handoff-phone.mjs';

export async function verifyMerchantItemReview({ browser, origin, openBoard, api, fixture, output }) {
  for (const locale of ['ar', 'en']) {
    const ar = locale === 'ar';
    const test = await prepareDecisionTicket(fixture, locale);
    const { ctx, page } = await openBoard(browser, origin, 'cook', locale, phoneViewport);
    const report = { locale, orderId:test.id, stage:'open accepted ticket', proposalRequests:0 };
    const ticket = page.locator('#order-' + test.id);
    const card = ticket.getByTestId('merchant-item-request');
    const select = card.getByRole('combobox', {name: ar ? 'البديل المقترح' : 'Suggested replacement', exact:true});
    const expensive = 'e2e10000-0000-4000-8000-000000000023';
    const candidate = select.locator(`option[value="${expensive}"]`);
    const reads = { request: [], menu: [] };
    try {
      const rpc = api.origin + '/rest/v1/rpc/';
      page.on('request', request => {
        if (request.url() === rpc+'propose_reviewed_order_item_recovery' && request.method()==='POST') report.proposalRequests++;
      });
      page.on('response', response => {
        const url = new URL(response.url());
        if (url.origin !== api.origin) return;
        const method = response.request().method();
        if (method === 'POST' && url.pathname === '/rest/v1/rpc/get_order_item_recovery' && reads.request.length < 8) {
          reads.request.push(response.status());
        }
        if (method === 'GET' && url.pathname === '/rest/v1/menu_items' && reads.menu.length < 8) {
          reads.menu.push(response.status());
        }
      });
      await page.goto(origin + '/#order-' + test.id);
      // The first render precedes the subscription's fresh order snapshot.
      // Open the editor on the synced kitchen ticket, then follow it across lanes.
      await page.locator('.merchant-queue .queue-live').waitFor();
      const unavailable = {name:ar ? 'صنف غير متوفر' : 'Item unavailable',exact:true};
      const send = card.getByRole('button',{name:ar ? 'إرسال للعميل' : 'Send to customer'});
      // A live update can move the ticket to another lane, which draws the card afresh
      // with what the cook had chosen. Find it again before taking the picture.
      const capture = async (shown, name) => {
        const path = join(output,name);
        try { await card.screenshot({path}); }
        catch (error) {
          if (!String(error).includes('Element is not attached to the DOM')) throw error;
          await shown.waitFor();
          await card.screenshot({path});
        }
      };
      const choose = async (id, reason) => {
        const [res] = await Promise.all([page.waitForResponse(r => r.url()===rpc+'preview_order_item_recovery' &&
          r.request().method()==='POST' && r.request().postDataJSON()?.p_replacement_id===(id==='cancel' ? null : id)),select.selectOption(id)]);
        assert.ok(res.ok());
        const checked=await res.json();
        assert.equal(checked.order_id,test.id);
        assert.equal(checked.reason,reason);
        assert.deepEqual(checked.original_line,test.line);
      };
      report.stage = 'open item request';
      await page.locator('#queue-kitchen #order-' + test.id).getByRole('button',unavailable).click();
      report.stage = 'load replacement choices';
      await candidate.waitFor({state:'attached'});
      assert.equal(await select.inputValue(),'');
      assert.ok(await send.isDisabled());
      report.stage='more expensive candidate cannot send';
      await choose(expensive,'different_price');
      const changesPrice = card.getByText(ar ? /يغيّر السعر/ : /changes the price/);
      await changesPrice.waitFor();
      assert.ok(await send.isDisabled());
      assert.equal((await test.buyer(test.orderPath))[0].item_recovery_id,null);
      assert.equal(report.proposalRequests,0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
      await capture(changesPrice,'merchant-candidate-blocked-'+locale+'.png');
      report.stage='submit reviewed boundary';
      await choose(ar ? 'cancel' : 'e2e10000-0000-4000-8000-000000000022', ar ? 'cancel_requested' : 'can_replace');
      const [sent]=await Promise.all([page.waitForResponse(r=>r.url()===rpc+'propose_reviewed_order_item_recovery' && r.request().method()==='POST'),send.click()]);
      assert.ok(sent.ok());
      const proposal=await sent.json();
      assert.equal(proposal.mode,ar ? 'cancel_reorder' : 'replace');
      const waiting = card.getByText(ar ? /ننتظر قرار العميل/ : /Waiting for the customer/);
      await waiting.waitFor();
      const [held]=await test.buyer(test.orderPath);
      assert.equal(held.item_recovery_id,proposal.id);
      assert.equal(held.status,'accepted');
      assert.equal(held.total_egp,test.total);
      assert.deepEqual(held.items,[test.line]);
      await capture(waiting,'merchant-reviewed-request-'+locale+'.png');
      await test.buyer('rpc/decide_order_item_recovery',{p_proposal_id:proposal.id,p_decision:ar ? 'cancel_order' : 'approve'});
      const [after]=await test.kitchen(test.orderPath);
      assert.equal(after.item_recovery_id,null);
      assert.equal(after.status,ar ? 'cancelled' : 'accepted');
      assert.equal(after.items[0].itemId,ar ? test.original : 'e2e10000-0000-4000-8000-000000000022');
      assert.equal(after.total_egp,test.total);
      assert.equal(report.proposalRequests,1);
      if (!ar) await card.getByText(/Customer approved the replacement/).waitFor();
      Object.assign(report,{stage:'passed',mode:proposal.mode,total:test.total,decision:ar ? 'cancel_order' : 'approve'});
    } catch (error) {
      // A missing option can mean a lost click, a remount or an unavailable menu.
      // Keep only structural counts, draft presence and bounded HTTP statuses.
      const count = locator => locator.count().catch(() => null);
      report.diagnostics = {
        ticket: await count(ticket), editor: await count(card), picker: await count(select),
        menuOptions: await count(select.locator('option')), candidate: await count(candidate),
        draft: await page.evaluate(id => sessionStorage.getItem('sharmeats.item-request-draft.' + id) !== null, test.id).catch(() => null),
        reads,
      };
      throw error;
    } finally { writeFileSync(join(output,'merchant-item-review-'+locale+'.json'),JSON.stringify(report,null,2)); await ctx.close(); }
  }
}
