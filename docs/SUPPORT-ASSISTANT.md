# In-app support assistant (switched off)

Answers simple questions in the app's Support chat in Arabic and English while
a person is away. It uses fixed, approved text in
`supabase/functions/support-assistant/reply.ts`. No outside AI model is called.

- Every reply starts with "Automatic reply from Sharm Eats" and says a person will read the message too.
- Replies are stored with `support_messages.automatic = true`. They never count as an answer: the chat stays under "Waiting for a reply" and the reminder still fires.
- Words that suggest a health or food safety problem alert the team at once, with or without a case.
- It stays quiet after a person has answered, after three automatic replies in 12 hours, and for Russian, which goes to a person.
- It changes no order, payment or refund, and doesn't touch WhatsApp.

## Switching it on needs Etch's yes

    update public.platform_settings set value = 'true'::jsonb where key = 'support_assistant_enabled';

Before that: read the approved replies, send one test question in each language from a staff account, and check the answer, the "Waiting for a reply" list and the alert.

Set it back to `false` to stop it. Messages sent while it's off are never queued.

If support hours change, update `support_opens_at` and `support_closes_at`, the `person` text in `reply.ts`, and `help.hours` and `support.intro` in the customer app.
