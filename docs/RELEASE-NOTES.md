# App Store / Play Store "What's New" — release notes

## Customer 1.2.5 · release candidate

Review the [draft notes for five languages](releases/customer-1.2.5/store-copy.md)
against the [build and verification record](releases/customer-1.2.5/README.md)
before submitting the release. Track distribution in [#244](https://github.com/etchmuzik/sharmeats/issues/244).

## Earlier customer release

Customer app release covering: new languages (Russian, Italian, German), faster
delivery (auto-dispatch), invite-a-friend referrals, and smoother hotel delivery.

**How to use:** paste the matching locale's text into App Store Connect →
*Version Information → What's New in This Version* (per language), and Play
Console → *Release → Release notes* (per language, inside `<xx-YY>` tags).

- Keep the **first 2–3 lines** strongest — that's all most users see before "…more".
- These are benefit-focused and avoid internal jargon (no "auto-dispatch",
  "RPC", etc.). Amounts (EGP 50) match the live `platform_settings` defaults.
- The store listing **subtitle/description** is separate — this is only the
  per-version "What's New" text.

---

## English (en) — primary

```
Now in your language — and faster than ever.

• 3 new languages: Русский, Italiano, Deutsch. Order in the language you think in.
• Faster delivery: orders now reach the nearest available driver automatically, so your food gets moving the moment the kitchen is done.
• Invite friends, both save: share your code — your friend gets EGP 50 off their first order, and you get EGP 50 once it's delivered.
• Smoother hotel delivery: your room number and drop-off spot go straight to your driver, so your order arrives with no phone call needed.

Thanks for ordering with Sharm Eats. Questions or ideas? Tap Help in the app — we read every message.
```

### Short variant (if a tighter version is preferred)

```
• New languages: Русский, Italiano, Deutsch.
• Faster delivery — your order reaches the nearest driver automatically.
• Invite a friend: they get EGP 50 off, you get EGP 50 too.
• Smoother hotel delivery — no phone call needed.
```

---

## Arabic (ar)

```
الآن بلغتك — وأسرع من أي وقت مضى.

• 3 لغات جديدة: الروسية والإيطالية والألمانية. اطلب باللغة التي تفكر بها.
• توصيل أسرع: تصل طلباتك الآن تلقائيًا إلى أقرب سائق متاح، فيتحرك طعامك فور انتهاء المطبخ.
• ادعُ أصدقاءك، واربحوا معًا: شارك رمزك — يحصل صديقك على خصم 50 ج.م على أول طلب، وتحصل أنت على 50 ج.م بعد توصيله.
• توصيل أسهل إلى الفندق: يصل رقم غرفتك ومكان التسليم مباشرةً إلى السائق، فيصلك طلبك دون أي مكالمة هاتفية.

شكرًا لطلبك من Sharm Eats. أسئلة أو أفكار؟ اضغط على "المساعدة" داخل التطبيق — نقرأ كل رسالة.
```

---

## Russian (ru)

```
Теперь на вашем языке — и быстрее, чем когда-либо.

• 3 новых языка: русский, итальянский, немецкий. Заказывайте на языке, на котором думаете.
• Быстрее доставка: заказы теперь автоматически передаются ближайшему свободному курьеру, поэтому ваша еда отправляется в путь, как только кухня закончит.
• Приглашайте друзей — выгода обоим: поделитесь кодом — друг получит скидку 50 EGP на первый заказ, а вы 50 EGP после его доставки.
• Удобнее доставка в отель: номер вашей комнаты и место передачи сразу попадают к курьеру, поэтому заказ доставляют без единого звонка.

Спасибо, что заказываете в Sharm Eats. Вопросы или идеи? Нажмите «Помощь» в приложении — мы читаем каждое сообщение.
```

---

## Italian (it)

```
Ora nella tua lingua — e più veloce che mai.

• 3 nuove lingue: russo, italiano, tedesco. Ordina nella lingua in cui pensi.
• Consegna più veloce: gli ordini raggiungono ora automaticamente il corriere libero più vicino, così il tuo cibo parte appena la cucina ha finito.
• Invita gli amici, risparmiate entrambi: condividi il tuo codice — il tuo amico riceve 50 EGP di sconto sul primo ordine e tu 50 EGP una volta consegnato.
• Consegna in hotel più semplice: il numero della tua camera e il punto di consegna vanno direttamente al corriere, così l'ordine arriva senza alcuna telefonata.

Grazie per aver ordinato con Sharm Eats. Domande o idee? Tocca Aiuto nell'app — leggiamo ogni messaggio.
```

---

## German (de)

```
Jetzt in deiner Sprache — und schneller als je zuvor.

• 3 neue Sprachen: Russisch, Italienisch, Deutsch. Bestelle in der Sprache, in der du denkst.
• Schnellere Lieferung: Bestellungen gehen jetzt automatisch an den nächstgelegenen verfügbaren Fahrer, damit dein Essen losgeht, sobald die Küche fertig ist.
• Freunde einladen, beide sparen: Teile deinen Code — dein Freund bekommt 50 EGP Rabatt auf die erste Bestellung, und du bekommst 50 EGP nach der Lieferung.
• Einfachere Hotellieferung: Deine Zimmernummer und der Übergabeort gehen direkt an deinen Fahrer, sodass deine Bestellung ohne einen einzigen Anruf ankommt.

Danke, dass du mit Sharm Eats bestellst. Fragen oder Ideen? Tippe in der App auf Hilfe — wir lesen jede Nachricht.
```

---

## Play Store short variants (≤ 500 chars per locale)

The localized "full" blocks above fit App Store (4000-char limit) but exceed
Play Store's 500-char-per-language cap. Use these trimmed versions for Play.

### en (Play)

```
• 3 new languages: Русский, Italiano, Deutsch — order in your own language.
• Faster delivery: your order reaches the nearest driver automatically.
• Invite a friend: they get EGP 50 off their first order, and you get EGP 50 too.
• Smoother hotel delivery — your room details reach the driver, no phone call needed.
```

### ar (Play)

```
• 3 لغات جديدة: الروسية والإيطالية والألمانية — اطلب بلغتك.
• توصيل أسرع: يصل طلبك تلقائيًا إلى أقرب سائق.
• ادعُ صديقًا: يحصل على خصم 50 ج.م على أول طلب، وتحصل أنت على 50 ج.م.
• توصيل أسهل إلى الفندق — تصل بيانات غرفتك للسائق دون أي مكالمة.
```

### ru (Play)

```
• 3 новых языка: русский, итальянский, немецкий — заказывайте на своём языке.
• Быстрее доставка: заказ автоматически уходит ближайшему курьеру.
• Пригласите друга: ему скидка 50 EGP на первый заказ, и вам 50 EGP.
• Удобнее доставка в отель — данные номера у курьера, без звонков.
```

### it (Play)

```
• 3 nuove lingue: russo, italiano, tedesco — ordina nella tua lingua.
• Consegna più veloce: l'ordine va automaticamente al corriere più vicino.
• Invita un amico: lui ha 50 EGP di sconto sul primo ordine, e tu 50 EGP.
• Consegna in hotel più semplice — i dati della camera vanno al corriere, senza telefonate.
```

### de (Play)

```
• 3 neue Sprachen: Russisch, Italienisch, Deutsch — bestelle in deiner Sprache.
• Schnellere Lieferung: deine Bestellung geht automatisch an den nächsten Fahrer.
• Lade einen Freund ein: er bekommt 50 EGP Rabatt auf die erste Bestellung, und du 50 EGP.
• Einfachere Hotellieferung — deine Zimmerdaten gehen an den Fahrer, ohne Anruf.
```

---

## Notes for the submitter

- **Auto-dispatch ships dormant.** The "faster delivery" line is only true once
  you flip `platform_settings.dispatch_mode` to `auto` (or pilot a zone). Don't
  publish that line until the migration is deployed and the switch is on —
  otherwise it's a promise the build doesn't yet keep. If you submit the build
  before enabling auto-dispatch, drop the "Faster delivery" bullet from this
  version's notes and add it back when you turn it on.
- **Referrals + new languages are live as soon as the build ships** (no server
  switch needed beyond deploying migration 026 for referrals).
- Character budget: App Store "What's New" allows 4000 chars; Play Store allows
  500 per language. The short variant fits Play's limit comfortably.
