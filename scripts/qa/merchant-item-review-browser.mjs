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
    try {
      const rpc = api.origin + '/rest/v1/rpc/';
      page.on('request', request => {
        if (request.url() === rpc+'propose_reviewed_order_item_recovery' && request.method()==='POST') report.proposalRequests++;
      });
      await page.goto(origin + '/#order-' + test.id);
      const ticket = page.locator('#order-' + test.id);
      const unavailable = ticket.getByRole('button',{name:ar ? 'صنف غير متوفر' : 'Item unavailable',exact:true});
      const card = ticket.getByTestId('merchant-item-request');
      const select = card.getByRole('combobox', {name: ar ? 'البديل المقترح' : 'Suggested replacement', exact:true});
      const send = card.getByRole('button',{name:ar ? 'إرسال للعميل' : 'Send to customer'});
      const choose = async (id, reason, timeout) => {
        const [res] = await Promise.all([page.waitForResponse(r => r.url()===rpc+'preview_order_item_recovery' &&
          r.request().method()==='POST' && r.request().postDataJSON()?.p_replacement_id===(id==='cancel' ? null : id), {timeout}),
          select.selectOption(id, {timeout})]);
        assert.ok(res.ok());
        const checked=await res.json();
        assert.equal(checked.order_id,test.id);
        assert.equal(checked.reason,reason);
        assert.deepEqual(checked.original_line,test.line);
      };
      // On several CI runs since Dec 2 the picker was found and then vanished before selectOption
      // (most likely the ticket remounted, which closes a request card that hasn't been sent).
      // Reopen the card instead of waiting out the 45s default on a picker that is gone, and record
      // in report.reopened how often it happened so the cause can still be chased.
      for (let attempt = 1; ; attempt++) {
        try {
          if (await unavailable.isVisible()) await unavailable.click();
          await select.waitFor({timeout:10_000});
          assert.ok(await send.isDisabled());
          report.stage='more expensive candidate cannot send';
          await choose('e2e10000-0000-4000-8000-000000000023','different_price',10_000);
          break;
        } catch (error) {
          if (attempt === 3 || !(error?.name === 'TimeoutError')) throw error;
          report.reopened = attempt;
          report.stage = 'open accepted ticket';
        }
      }
      await card.getByText(ar ? /يغيّر السعر/ : /changes the price/).waitFor();
      assert.ok(await send.isDisabled());
      assert.equal((await test.buyer(test.orderPath))[0].item_recovery_id,null);
      assert.equal(report.proposalRequests,0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
      await card.screenshot({path:join(output,'merchant-candidate-blocked-'+locale+'.png')});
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
      const capture = {path:join(output,'merchant-reviewed-request-'+locale+'.png')};
      try {
        await card.screenshot(capture);
      } catch (error) {
        // The realtime order update can move the held ticket into another lane.
        // Locate its confirmed pending state again before capturing the replacement DOM.
        if (!String(error).includes('Element is not attached to the DOM')) throw error;
        await waiting.waitFor();
        await card.screenshot(capture);
      }
      await test.buyer('rpc/decide_order_item_recovery',{p_proposal_id:proposal.id,p_decision:ar ? 'cancel_order' : 'approve'});
      const [after]=await test.kitchen(test.orderPath);
      assert.equal(after.item_recovery_id,null);
      assert.equal(after.status,ar ? 'cancelled' : 'accepted');
      assert.equal(after.items[0].itemId,ar ? test.original : 'e2e10000-0000-4000-8000-000000000022');
      assert.equal(after.total_egp,test.total);
      assert.equal(report.proposalRequests,1);
      if (!ar) await card.getByText(/Customer approved the replacement/).waitFor();
      Object.assign(report,{stage:'passed',mode:proposal.mode,total:test.total,decision:ar ? 'cancel_order' : 'approve'});
    } finally { writeFileSync(join(output,'merchant-item-review-'+locale+'.json'),JSON.stringify(report,null,2)); await ctx.close(); }
  }
}
