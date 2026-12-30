# Dec 30 store release · draft store notes

Customer 1.2.6 · Driver 1.1.2 · Restaurant 1.1.1. Drafts only: review each on the build before submission.
Customer notes extend the 1.2.5 drafts in `../customer-1.2.5/store-copy.md`.

## Customer 1.2.6 ("What's new")

**English:** Watch short videos about food delivery, groceries, homemade meals and private chefs. Search groceries by pack size and see when a shop's availability changes. If your connection drops, it's easier to check whether your order or booking request went through. Support now shows its hours, 12 PM to 12 AM, and the sign-in screen waits a full minute before sending a new code.

**العربية:** شاهد فيديوهات قصيرة عن توصيل الطعام والبقالة والوجبات المنزلية وخدمات الطهاة الخاصين. ابحث عن منتجات البقالة حسب حجم العبوة وتابع تغيّر حالة المتجر. إذا انقطع الاتصال، أصبح من الأسهل التأكد من وصول طلبك أو طلب الحجز. يعرض الدعم الآن مواعيده من 12 ظهرًا حتى 12 منتصف الليل، وتنتظر شاشة الدخول دقيقة كاملة قبل إرسال رمز جديد.

Russian, German and Italian: use the 1.2.5 drafts, plus one sentence on support hours (12:00 to 24:00) and the one-minute wait for a new code.

## Driver 1.1.2

**English:** Photograph your ID, licence and vehicle papers with the camera, right in the app. If the camera is blocked, the app explains how to allow it in Settings, and it tells you when a photo is too large. Error messages now say what went wrong.

**العربية:** صوّر بطاقتك ورخصتك وأوراق المركبة بالكاميرا مباشرة من التطبيق. إذا كانت الكاميرا غير مسموح بها، يوضح لك التطبيق كيف تسمح بها من الإعدادات، ويخبرك إذا كانت الصورة كبيرة جدًا. رسائل الخطأ تشرح الآن ما حدث.

## Restaurant 1.1.1

**English:** Clearer error messages and support hours shown in the app.

**العربية:** رسائل خطأ أوضح، ومواعيد الدعم تظهر داخل التطبيق.

## Review and privacy notes

- Driver: the camera is new (photos of verification documents). The camera permission text is already in `apps/driver/app.json`. App Store privacy: no new data type (photos were already collected from the gallery for the same purpose). Google Play Data safety: same answer, photos for account verification.
- Customer and Restaurant: no new permission.
- App Review sign-in: use the existing review accounts; nothing about sign-in changed for review.
- Google Play: none of the three apps can go to production yet (12 opted-in testers for 14 days needed, per the Dec 25 Play Console check). These builds can only go to testing tracks.
