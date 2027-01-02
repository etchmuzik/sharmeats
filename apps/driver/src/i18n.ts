import type { OrderStatus } from './jobs';

export const SUPPORTED_LOCALES = ['en', 'ar'] as const;
export const DRIVER_LOCALE_STORAGE_KEY = 'sharmeats.driver.locale';

export type Locale = (typeof SUPPORTED_LOCALES)[number];

const ENGLISH = {
  'language.current': 'Language',
  'language.switchToArabic': 'العربية',
  'language.switchToEnglish': 'English',
  'language.switchA11yArabic': 'Switch language to Arabic',
  'language.switchA11yEnglish': 'تغيير اللغة إلى الإنجليزية',
  'nav.deliveries': 'Deliveries',
  'nav.delivery': 'Delivery',
  'nav.chat': 'Chat',
  'chat.customer': 'Customer',
  'chat.driver': 'Driver',
  'chat.restaurant': 'Restaurant',
  'chat.support': 'Support',
  'chat.sendError': 'Could not confirm your message was sent. Check the conversation before retrying.',
  'chat.loadError': 'Could not load the conversation.',
  'chat.empty': 'No messages yet.',
  'chat.emptyHint': 'Send an update to the customer or restaurant.',
  'chat.inputPlaceholder': 'Type a message…',
  'chat.sendA11y': 'Send message',
  'nav.history': 'History',
  'history.empty': 'No deliveries yet',
  'history.emptyBody': 'Completed deliveries will appear here.',
  'history.loadError': 'Couldn’t load your delivery history.',
  'history.tip': '{amount} EGP tip',
  'nav.tier': 'My tier',
  'tier.bronze': 'Bronze',
  'tier.silver': 'Silver',
  'tier.gold': 'Gold',
  'tier.heading': '{tier} tier',
  'tier.next': 'Deliveries until {tier}: {count}',
  'tier.top': 'You’ve reached the top tier.',
  'tier.deliveries': 'Deliveries (90 days)',
  'tier.bonus': 'Bonus per delivery',
  'tier.firstLook': 'First look',
  'tier.early': '{count} seconds early',
  'tier.notYet': 'Not yet',
  'tier.rate': 'Acceptance rate',
  'tier.empty': 'Your tier hasn’t been calculated yet.',
  'tier.loadError': 'Couldn’t load your tier.',
  'nav.verification': 'Verification',
  'kyc.loadFailed': 'Could not load your document status.',
  'kyc.retryButton': 'Retry',
  'kyc.intro': "Take a clear photo of each document, with all four corners showing. Replacing an approved photo pauses new offers until dispatch approves your account again.",
  'kyc.nationalId': "National ID",
  'kyc.licence': "Driving licence",
  'kyc.vehicle': "Vehicle registration",
  'kyc.approved': "Approved",
  'kyc.rejected': "Rejected — re-upload",
  'kyc.pending': "Under review",
  'kyc.permission': "Permission needed",
  'kyc.permissionBody': "Allow photo access to upload your document.",
  'kyc.failed': "Upload failed",
  'kyc.retry': "Please try again.",
  'kyc.cameraPermissionBody': "Allow the camera in your phone settings, or choose a photo from your gallery.",
  'kyc.cameraFailed': "The camera did not open. Try again, or choose a photo from your gallery.",
  'kyc.tooLarge': "This photo is larger than 5 MB. Take a new one with the camera here.",
  'kyc.openSettings': "Open settings",
  'kyc.notNow': "Not now",
  'kyc.takePhoto': "Take a photo",
  'kyc.retake': "Take a new photo",
  'kyc.fromGallery': "Choose from gallery",
  'signin.driver': 'Driver',
  'demo.title': 'Demo shift',
  'demo.notice': 'These sample deliveries run on your phone. The demo uses no GPS, sends no alerts and moves no money.',
  'demo.finished': 'Demo shift finished',
  'demo.again': 'Start another demo shift',
  'demo.delivered': '{code} delivered',
  'demo.cashDelivery': 'Confirm {amount} EGP sample cash and deliver',
  'signin.gateTitle': 'Driver sign-in',
  'home.shiftStatus': 'Shift status',
  'home.account': 'Driver account',
  'home.deliveryOffers': 'Delivery offers',
  'theme.current': 'Appearance: {mode}',
  'theme.next': 'Switch to {mode}',
  'theme.system': 'System',
  'theme.light': 'Light',
  'theme.dark': 'Dark',
  'signin.title': 'Sign in',
  'signin.subtitle': 'Already approved? Use the email and password issued by dispatch. For login help or a password reset, message Sharm Eats on WhatsApp at {phone}.',
  'signin.email': 'Email address',
  'signin.password': 'Password',
  'signin.submit': 'Sign in',
  'signin.error': 'Could not sign in',
  'signin.invalidCredentials': 'The email or password is incorrect.',
  'signin.invalidEmail': 'Enter a valid email address.',
  'signin.emailNotConfirmed': 'Confirm your email before signing in.',
  'signin.rateLimited': 'Too many attempts. Wait a minute, then try again.',
  'signin.whatsapp': 'Message us on WhatsApp',
  'signin.whatsappA11y': 'Message Sharm Eats on WhatsApp at {phone} for a login or password reset',
  'signin.help': 'Can’t sign in? Contact driver support',
  'signin.privateReviewBlocked': 'Sign out and use your approved Sharm Eats driver account.',
  'signin.helpA11y': 'Contact Sharm Eats support for sign-in help',
  'signin.agreementPrefix': 'By continuing you agree to our',
  'signin.terms': 'Terms of Service',
  'signin.privacy': 'Privacy Policy',
  'signin.apply': 'Apply to become a driver',
  'signin.applyHint': 'New rider? Apply online. Our team reviews your application before issuing your login.',
  'signin.applyError': 'Could not open the application. Check your connection and try again.',
  'common.retry': 'Retry',
  'error.screenTitle': 'Something went wrong',
  'error.screenBody': 'Your delivery data is safe. Retry this screen or return home.',
  'error.screenHome': 'Home',
  'common.signOut': 'Sign out',
  'common.legal': 'Legal',
  'common.terms': 'Terms of Service',
  'common.privacy': 'Privacy Policy',
  'common.support': 'Contact support',
  'common.deleteAccount': 'Delete my account',
  'common.cancel': 'Cancel',
  'common.continue': 'Continue',
  'common.complete': 'complete',
  'common.notComplete': 'not complete',
  'common.driver': 'Driver',
  'common.egp': 'EGP',
  'common.connectionRetry': 'Check your connection and try again.',
  'common.sessionExpired': 'Your session expired. Sign in again.',
  'index.backendTitle': 'Backend not configured',
  'index.backendBody':
    'Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY, then restart.',
  'avatar.permission': 'Allow photo access in Settings to set a profile photo.',
  'avatar.updated': 'Profile photo updated.',
  'avatar.uploadError': "Couldn't upload the photo. Try again.",
  'avatar.changeA11y': 'Change your profile photo',
  'avatar.addA11y': 'Add a profile photo',
  'home.profileLoadTitle': "Couldn't load your profile",
  'home.profileLoadBody': 'Check your connection and try again.',
  'home.retryA11y': 'Retry loading your profile',
  'home.notRegisteredTitle': 'Not a registered driver',
  'home.notRegisteredBody':
    "Your account isn't linked to a driver profile yet. Contact Sharm Eats ops to get set up.",
  'home.pendingVerification': 'pending verification',
  'home.suspended': 'New offers are paused for this account. Contact dispatch to review your access.',
  'home.documentsFirst': 'Upload your national ID, driving licence and vehicle registration. Dispatch must approve all three documents and your rider account. Pull down to check again.',
  'home.statusError': "Couldn't update your status. Check your connection.",
  'home.acceptError': "Couldn't accept the offer. Refresh offers and try again.",
  'home.declineError': "Couldn't decline the offer.",
  'home.online': "You're online",
  'home.offline': "You're offline",
  'home.verifyToReceive': 'Complete verification to start receiving offers',
  'home.receivingOffers': 'Receiving delivery offers',
  'home.goOnlineToReceive': 'Go online to receive offers',
  'home.receiveOffersA11y': 'Receive delivery offers',
  'home.toggleHint': 'Turns new delivery offers on or off',
  'home.toggleVerifyHint': 'Complete verification before going online',
  'home.deliveryHistory': 'Delivery history',
  'home.myTier': 'My tier',
  'home.verificationDocuments': 'Verification documents',
  'home.newOffers': 'New offers · {count}',
  'alerts.test': 'Test alerts',
  'alerts.testHint': 'Requests a test notification on this device only.',
  'alerts.test.queued': 'Test queued. Look for a notification on this device.',
  'alerts.test.rate_limited': 'Wait a minute before testing again.',
  'alerts.test.unregistered': 'Set up alerts again on this device before testing.',
  'alerts.test.unavailable': 'Couldn’t confirm the test request. Check your connection and try again.',
  'home.offerDisabled': 'Delivery alerts are off. Keep this screen open to see offers.',
  'home.offerSettings': 'Open phone settings',
  'home.offerSettingsHelp': 'Turn on delivery alerts in your phone settings.',
  'home.retryAlerts': 'Retry phone alerts',
  'home.offerFallback': 'Phone alerts are unavailable. Keep this screen open to see delivery offers.',
  'home.waitingOffers': 'Waiting for offers',
  'home.workStale': 'Your latest offers and deliveries could not be verified',
  'home.offersPaused': 'Offers paused',
  'home.onlineEmptyA11y':
    'No offers right now. You are online and ready for nearby deliveries.',
  'home.offlineEmptyA11y': 'Offers are paused. Go online to receive deliveries.',
  'home.onlineEmptyTitle': 'You’re ready for nearby deliveries',
  'home.offlineEmptyTitle': 'Go online when you’re ready',
  'home.onlineEmptyBody': 'New offers will appear here.',
  'home.offlineEmptyBody': 'Use the switch above to start receiving offers.',
  'earnings.today': 'Earned today',
  'earnings.deliveries': 'Deliveries',
  'earnings.tips': 'Tips today',
  'earnings.cashToSettle': 'Cash to settle',
  'earnings.unverified': 'Unverified',
  'home.cashSummary': 'Pending cash confirmations · {count} · {amount} EGP',
  'home.reviewCollections': 'Review collections',
  'home.hideCollections': 'Hide collections',
  'home.unsettled': 'Confirm cash collection',
  'earnings.codOwed': 'COD owed',
  'job.active': 'Active delivery',
  'job.continue': 'tap to continue',
  'job.continueA11y': 'Continue delivery {code} from {restaurant}',
  'job.unreadOne': '{count} new message',
  'job.unreadMany': '{count} new messages',
  'job.unreadA11yOne': '{count} unread message — open chat',
  'job.unreadA11yMany': '{count} unread messages — open chat',
  'job.status.placed': 'Placed',
  'job.status.accepted': 'Accepted',
  'job.status.preparing': 'Preparing',
  'job.status.ready': 'Ready for pickup',
  'job.status.pickedUp': 'Picked up',
  'job.status.outForDelivery': 'Out for delivery',
  'job.status.delivered': 'Delivered',
  'job.status.cancelled': 'Cancelled',
  'job.status.rejected': 'Rejected',
  'offer.criticalAnnouncement': 'Offer from {restaurant} expires in {seconds} seconds',
  'offer.expired': 'Expired',
  'offer.expiresIn': 'Expires in {time}',
  'offer.pickup': 'Pickup',
  'offer.earn': 'You earn {amount} EGP',
  'offer.dropoffArea': 'Drop-off area: {zone}',
  'offer.dropoffPending': 'Drop-off area appears when dispatch confirms it.',
  'offer.unlock': 'The exact address and customer contact unlock after you accept.',
  'offer.decline': 'Decline',
  'offer.accept': 'Accept',
  'offer.declineA11y': 'Decline offer from {restaurant}',
  'offer.acceptA11y': 'Accept offer from {restaurant} for {amount} EGP',
  'offer.expiredA11y': 'Offer expired',
  'offer.noLongerAvailable': 'This offer is no longer available. Refreshing offers.',
  'offer.checkShift': 'Check your shift status, current delivery and GPS. Contact dispatch if still blocked.',
  'offer.notDue': 'Too early to accept. Check this offer later or decline it.',
  'offer.responseUnknown': 'Response unconfirmed. Reconnect and check your deliveries before retrying.',
  'presence.freshFix': 'Location out of date. Check that GPS is on and try again with a better signal.',
  'job.locationError': 'Live location could not start. Check location permissions.',
  'job.updateError': 'Could not update. Try again.',
  'job.generalError': 'Something went wrong. Try again.',
  'job.cashSettleRetry': 'Could not record the cash. The order is delivered — tap to confirm the cash again.',
  'job.cashAmountMismatch': 'The cash amount does not match the order total. Check and try again.',
  'job.statusChanged': 'The delivery status changed. Refresh and try again.',
  'job.assignmentChanged':
    'This delivery is no longer assigned to you. Return home for the latest job.',
  'job.locationPermission':
    'Allow location all the time in Settings before starting the delivery.',
  'job.locationServices': 'Turn on device location services, then try again.',
  'job.mapsError': 'Could not open maps. Is a maps app installed?',
  'job.notFound': 'Job not found.',
  'job.codeA11y': 'Delivery code {code}',
  'job.collectCashTitle': 'Collect cash',
  'job.collectCashBody': 'Collect {amount} EGP from the customer?',
  'job.cashCollected': 'Collected {amount} EGP',
  'job.cashNotSettled': 'Delivered — confirm the cash you collected to finish.',
  'job.hotel': 'Hotel',
  'job.room': 'Room',
  'job.building': 'Bldg',
  'job.apartment': 'Apt',
  'job.beachPin': 'Beach pin',
  'job.address': 'Address',
  'job.beach': 'Beach',
  'job.stepA11y': '{step}: {state}',
  'job.navigateRestaurant': 'Navigate to restaurant',
  'job.navigateCustomer': 'Navigate to customer',
  'job.deliverTo': 'Deliver to',
  'job.landmark': 'Landmark: {landmark}',
  'job.callCustomer': 'Call customer',
  'job.message': 'Message',
  'job.customerNote': 'Note from the customer',
  'dropoff.noteTitle': 'Delivery note',
  'cashChange.title': 'Cash change',
  'cashChange.instruction': 'Customer will pay {tender} EGP. Bring {change} EGP change.',
  'job.bagOne': '{count} item in the bag',
  'job.bagMany': '{count} items in the bag',
  'job.prescription': 'Rx — check prescription before handover',
  'job.prescriptionA11y': 'Prescription required — check before handover',
  'job.cashRecorded': 'Cash payment recorded · {amount} EGP',
  'job.cashUnrecorded': 'Cash confirmation pending · {amount} EGP',
  'job.noCollection': 'No cash to collect for this order',
  'job.noCashPayment': 'Payment not confirmed · do not collect cash',
  'job.paymentRefunded': 'Payment refunded · {amount} EGP',
  'job.confirmCashReceipt': 'Confirm cash received',
  'job.confirmCashReceiptBody': 'Did you already receive {amount} EGP for this delivery? Confirm only money you have received.',
  'job.collectCash': 'Collect {amount} EGP cash',
  'job.paidCard': 'Paid by card · {amount} EGP',
  'job.tipIncluded': 'Includes {amount} EGP tip for you',
  'job.pickedUpAction': 'Picked up from restaurant',
  'job.startDelivery': 'Start delivery',
  'job.completeDelivery': 'Complete delivery',
  'job.staleAssignment': 'Showing the last confirmed delivery details. Reconnecting before you confirm the next step.',
  'job.handoffPaused': 'Handoff on hold',
  'job.handoffHold': 'Resolve the handoff issue above to continue.',
  'offer.pickupHeld': 'The kitchen is waiting for the customer. This offer is on hold.',
  'job.pickupHold': 'Pickup on hold',
  'job.pickupHoldHint': 'Wait before going to the restaurant. This job will update when the kitchen can continue.',
  'job.waitingRestaurant': 'Waiting for the restaurant to finish preparing…',
  'tracking.title': 'Live delivery location',
  'tracking.body':
    'While this delivery is active, Sharm Eats uses your location in the background so the customer can follow the driver and dispatch can keep the delivery safe. Android shows a persistent notification. Tracking stops when the delivery ends or you go offline.',
  'tracking.notNow': 'Not now',
  'tracking.notificationTitle': 'Sharm Eats delivery in progress',
  'tracking.notificationBody': 'Sharing your live location for the active delivery.',
  'presence.notificationTitle': 'Sharm Eats driver online',
  'presence.notificationBody': 'Location keeps you available for nearby delivery offers.',
  'tracking.browserBody': 'Keep this tab open while online or making a delivery. Location updates pause when you switch tabs or lock your phone. Return to resume. If you closed the tab, reopen your active job.',
  'tracking.browserPermission': 'Allow location for this site in your browser and return to the driver app.',
  'presence.title': 'Location while you are online',
  'presence.body':
    'When you choose to go online, Sharm Eats uses your location in the background to keep you eligible for nearby delivery offers, even while your phone is locked. Android shows a persistent notification. Location presence stops when you go offline.',
  'presence.notNow': 'Not now',
  'presence.locationPermission':
    'To go online, allow location "All the time" for Sharm Eats in Settings.',
  'countdown.pickupBy': 'Pick up by',
  'countdown.deliverBy': 'Deliver by',
  'countdown.pickupOverdue': 'Pickup overdue',
  'countdown.deliveryOverdue': 'Delivery overdue',
  'hotel.delivery': 'Hotel delivery',
  'hotel.noCall': 'No phone call needed',
  'hotel.room': 'Room',
  'hotel.receptionTitle': 'Hand to reception',
  'hotel.receptionHint': 'Leave with the front desk under the guest name.',
  'hotel.lobbyTitle': 'Meet in the lobby',
  'hotel.lobbyHint': 'The guest will meet you in the hotel lobby.',
  'hotel.poolsideTitle': 'Deliver poolside',
  'hotel.poolsideHint': 'Take the order to the pool area and ask staff for the guest.',
  'hotel.toRoom': 'Deliver to the room',
  'dropoff.handToGuest': 'Hand to the guest',
  'dropoff.leaveAtDoor': "Leave at the door, don't wait",
  'dropoff.meetOutside': 'Guest will meet you outside',
  'dropoff.noBell': "Don't ring the bell or knock",
  'dropoff.callOnArrival': 'Call the guest on arrival',
  // Proof of delivery (migration 194). These render in the primary action bar on
  // every out_for_delivery job, so they must localise like everything beside them.
  'proof.cameraNeededTitle': 'Camera needed',
  'proof.cameraNeededBody': 'Allow camera access to photograph the handoff. This is the only record that the order arrived.',
  'proof.cameraOpenFailed': "Couldn't open the camera.",
  'proof.restoreFailed': 'Couldn’t open the saved handoff photo. Try again.',
  'proof.uploadFailed': 'Photo saved on this device. It will retry when you reconnect.',
  'proof.ready': 'Handoff photo ready',
  'proof.retake': 'Retake',
  'proof.retakeA11y': 'Retake the handoff photo',
  'proof.required': 'Photo required',
  'proof.optional': 'Add a handoff photo',
  'proof.requiredHint': 'Nobody is there to receive it — photograph where you left the order',
  'proof.optionalHint': 'Optional, but it protects you if the order is disputed',
  'proof.takeRequiredA11y': 'Take the required handoff photo',
  'proof.takeOptionalA11y': 'Take an optional handoff photo',
} as const;

export type TranslationKey = keyof typeof ENGLISH;

export function deliveryStatusKey(status: OrderStatus): TranslationKey {
  return ({
    placed: 'job.status.placed',
    accepted: 'job.status.accepted',
    preparing: 'job.status.preparing',
    ready: 'job.status.ready',
    picked_up: 'job.status.pickedUp',
    out_for_delivery: 'job.status.outForDelivery',
    delivered: 'job.status.delivered',
    cancelled: 'job.status.cancelled',
    rejected: 'job.status.rejected',
  } as const)[status];
}

const ARABIC: Record<TranslationKey, string> = {
  'language.current': 'اللغة',
  'language.switchToArabic': 'العربية',
  'language.switchToEnglish': 'English',
  'language.switchA11yArabic': 'تغيير اللغة إلى العربية',
  'language.switchA11yEnglish': 'تغيير اللغة إلى الإنجليزية',
  'nav.deliveries': 'التوصيلات',
  'nav.delivery': 'التوصيل',
  'nav.chat': 'المحادثة',
  'chat.customer': 'العميل',
  'chat.driver': 'السائق',
  'chat.restaurant': 'المطعم',
  'chat.support': 'الدعم',
  'chat.sendError': 'تعذّر تأكيد إرسال رسالتك. راجع المحادثة قبل إعادة المحاولة.',
  'chat.loadError': 'تعذّر تحميل المحادثة.',
  'chat.empty': 'لا توجد رسائل بعد.',
  'chat.emptyHint': 'أرسل تحديثًا للعميل أو المطعم بخصوص الطلب.',
  'chat.inputPlaceholder': 'اكتب رسالة…',
  'chat.sendA11y': 'إرسال رسالة',
  'nav.history': 'السجل',
  'history.empty': 'لا توجد توصيلات بعد',
  'history.emptyBody': 'ستظهر التوصيلات المكتملة هنا.',
  'history.loadError': 'تعذر تحميل سجل التوصيلات.',
  'history.tip': 'إكرامية {amount} ج.م.',
  'nav.tier': 'مستواي',
  'tier.bronze': 'البرونزي',
  'tier.silver': 'الفضي',
  'tier.gold': 'الذهبي',
  'tier.heading': 'المستوى {tier}',
  'tier.next': 'عدد التوصيلات المتبقية للمستوى {tier}: {count}',
  'tier.top': 'وصلت إلى أعلى مستوى.',
  'tier.deliveries': 'التوصيلات خلال ٩٠ يومًا',
  'tier.bonus': 'المكافأة لكل توصيلة',
  'tier.firstLook': 'أولوية رؤية العروض',
  'tier.early': 'قبل الآخرين بـ {count} ث',
  'tier.notYet': 'غير متاح بعد',
  'tier.rate': 'نسبة القبول',
  'tier.empty': 'لم يُحسب مستواك بعد.',
  'tier.loadError': 'تعذر تحميل مستواك.',
  'nav.verification': 'التحقق',
  'kyc.loadFailed': 'تعذر تحميل حالة مستنداتك.',
  'kyc.retryButton': 'إعادة المحاولة',
  'kyc.intro': "صوّر كل مستند صورة واضحة وباين فيها الأربع زوايا. لو استبدلت صورة معتمدة هيتوقف استقبال العروض لحد ما فريق التشغيل يوافق على حسابك تاني.",
  'kyc.nationalId': "بطاقة الرقم القومي",
  'kyc.licence': "رخصة القيادة",
  'kyc.vehicle': "رخصة المركبة",
  'kyc.approved': "تمت الموافقة",
  'kyc.rejected': "مرفوض — أعد الرفع",
  'kyc.pending': "قيد المراجعة",
  'kyc.permission': "الإذن مطلوب",
  'kyc.permissionBody': "اسمح بالوصول إلى الصور لرفع مستندك.",
  'kyc.failed': "فشل رفع المستند",
  'kyc.retry': "يرجى المحاولة مرة أخرى.",
  'kyc.cameraPermissionBody': "اسمح باستخدام الكاميرا من إعدادات الموبايل، أو اختار صورة من المعرض.",
  'kyc.cameraFailed': "الكاميرا ما فتحتش. حاول تاني أو اختار صورة من المعرض.",
  'kyc.tooLarge': "الصورة أكبر من ٥ ميجابايت. صوّر صورة جديدة بالكاميرا من هنا.",
  'kyc.openSettings': "افتح الإعدادات",
  'kyc.notNow': "مش دلوقتي",
  'kyc.takePhoto': "صوّر المستند",
  'kyc.retake': "صوّر صورة جديدة",
  'kyc.fromGallery': "اختار من المعرض",
  'signin.driver': 'السائق',
  'demo.title': 'وردية تجريبية',
  'demo.notice': 'طلبات تجريبية على جهازك فقط. لن نستخدم موقعك أو نرسل إشعارات، ولا توجد مدفوعات حقيقية.',
  'demo.finished': 'انتهت الوردية التجريبية',
  'demo.again': 'ابدأ وردية تجريبية جديدة',
  'demo.delivered': 'تم توصيل الطلب {code}',
  'demo.cashDelivery': 'تأكيد استلام {amount} جنيه تجريبي وإتمام التوصيل',
  'signin.gateTitle': 'دخول السائقين',
  'home.shiftStatus': 'حالة الوردية',
  'home.account': 'حساب السائق',
  'home.deliveryOffers': 'عروض التوصيل',
  'theme.current': 'المظهر: {mode}',
  'theme.next': 'التبديل إلى {mode}',
  'theme.system': 'النظام',
  'theme.light': 'فاتح',
  'theme.dark': 'داكن',
  'signin.title': 'تسجيل الدخول',
  'signin.subtitle': 'حسابك معتمد؟ سجّل الدخول بالإيميل وكلمة المرور اللي استلمتهم من فريق التشغيل. لو عندك مشكلة في الدخول أو نسيت كلمة المرور، ابعت لشارم إيتس على واتساب على رقم \u2066{phone}\u2069.',
  'signin.email': 'البريد الإلكتروني',
  'signin.password': 'كلمة المرور',
  'signin.submit': 'تسجيل الدخول',
  'signin.error': 'تعذر تسجيل الدخول',
  'signin.invalidCredentials': 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
  'signin.invalidEmail': 'أدخل بريدًا إلكترونيًا صحيحًا.',
  'signin.emailNotConfirmed': 'أكد بريدك الإلكتروني قبل تسجيل الدخول.',
  'signin.rateLimited': 'محاولات كثيرة. انتظر دقيقة ثم حاول مرة أخرى.',
  'signin.whatsapp': 'راسلنا على واتساب',
  'signin.whatsappA11y': 'راسل شارم إيتس على واتساب على رقم \u2066{phone}\u2069 لحساب جديد أو لإعادة تعيين كلمة المرور',
  'signin.help': 'لا تستطيع تسجيل الدخول؟ تواصل مع دعم السائقين',
  'signin.helpA11y': 'تواصل مع دعم شارم إيتس للمساعدة في تسجيل الدخول',
  'signin.agreementPrefix': 'بالمتابعة، أنت توافق على',
  'signin.privateReviewBlocked': 'سجّل الخروج واستخدم حساب مندوب Sharm Eats المعتمد.',
  'signin.terms': 'شروط الخدمة',
  'signin.privacy': 'سياسة الخصوصية',
  'signin.apply': 'قدّم للعمل كمندوب توصيل',
  'signin.applyHint': 'مندوب جديد؟ قدّم طلبك أونلاين. فريقنا بيراجع الطلب قبل ما يديك بيانات الدخول.',
  'signin.applyError': 'مقدرناش نفتح طلب التقديم. تأكد من اتصال الإنترنت وحاول تاني.',
  'common.retry': 'إعادة المحاولة',
  'error.screenTitle': 'حصلت مشكلة',
  'error.screenBody': 'بيانات التوصيل بتاعتك محفوظة. جرّب الشاشة دي تاني أو ارجع للرئيسية.',
  'error.screenHome': 'الرئيسية',
  'common.signOut': 'تسجيل الخروج',
  'common.legal': 'قانوني',
  'common.terms': 'شروط الخدمة',
  'common.privacy': 'سياسة الخصوصية',
  'common.support': 'كلّم الدعم',
  'common.deleteAccount': 'احذف حسابي',
  'common.cancel': 'إلغاء',
  'common.continue': 'متابعة',
  'common.complete': 'مكتملة',
  'common.notComplete': 'غير مكتملة',
  'common.driver': 'سائق',
  'common.egp': 'ج.م',
  'common.connectionRetry': 'تحقق من الاتصال وحاول مرة أخرى.',
  'common.sessionExpired': 'انتهت جلستك. سجّل الدخول مرة أخرى.',
  'index.backendTitle': 'لم يتم إعداد الخادم',
  'index.backendBody':
    'اضبط EXPO_PUBLIC_SUPABASE_URL وEXPO_PUBLIC_SUPABASE_ANON_KEY ثم أعد التشغيل.',
  'avatar.permission': 'اسمح بالوصول إلى الصور من الإعدادات لإضافة صورة ملفك.',
  'avatar.updated': 'تم تحديث صورة الملف.',
  'avatar.uploadError': 'تعذر رفع الصورة. حاول مرة أخرى.',
  'avatar.changeA11y': 'تغيير صورة ملفك',
  'avatar.addA11y': 'إضافة صورة للملف',
  'home.profileLoadTitle': 'تعذر تحميل ملفك',
  'home.profileLoadBody': 'تحقق من الاتصال وحاول مرة أخرى.',
  'home.retryA11y': 'إعادة محاولة تحميل ملف السائق',
  'home.notRegisteredTitle': 'الحساب غير مسجل كسائق',
  'home.notRegisteredBody':
    'حسابك غير مرتبط بملف سائق حتى الآن. تواصل مع فريق تشغيل شارم إيتس لتفعيله.',
  'home.pendingVerification': 'التحقق قيد الانتظار',
  'home.suspended': 'استقبال العروض متوقف للحساب ده. تواصل مع فريق التشغيل لمراجعة صلاحية حسابك.',
  'home.documentsFirst': 'ارفع البطاقة الشخصية ورخصة القيادة ورخصة المركبة. لازم فريق التشغيل يوافق على المستندات التلاتة وعلى حسابك. اسحب لتحت علشان تحدّث الحالة.',
  'home.statusError': 'تعذر تحديث حالتك. تحقق من الاتصال.',
  'home.acceptError': 'تعذر قبول العرض. حدّث العروض وحاول مرة أخرى.',
  'home.declineError': 'تعذر رفض العرض.',
  'home.online': 'أنت متصل الآن',
  'home.offline': 'أنت غير متصل',
  'home.verifyToReceive': 'أكمل التحقق لتبدأ في استقبال العروض',
  'home.receivingOffers': 'تستقبل عروض التوصيل',
  'home.goOnlineToReceive': 'اتصل لاستقبال العروض',
  'home.receiveOffersA11y': 'استقبال عروض التوصيل',
  'home.toggleHint': 'يشغل أو يوقف عروض التوصيل الجديدة',
  'home.toggleVerifyHint': 'أكمل التحقق قبل الاتصال',
  'home.deliveryHistory': 'سجل التوصيلات',
  'home.myTier': 'مستواي',
  'home.verificationDocuments': 'مستندات التحقق',
  'home.newOffers': 'عروض جديدة · {count}',
  'home.workStale': 'تعذّر تحديث عروضك وتوصيلاتك',
  'alerts.test': 'جرّب التنبيهات',
  'alerts.testHint': 'بيطلب إشعار تجريبي على الموبايل ده بس.',
  'alerts.test.queued': 'طلبنا إشعار تجريبي. راقب التنبيهات على الموبايل ده.',
  'alerts.test.rate_limited': 'استنى دقيقة قبل ما تجرّب تاني.',
  'alerts.test.unregistered': 'فعّل التنبيهات تاني على الموبايل ده قبل التجربة.',
  'alerts.test.unavailable': 'مش قادرين نأكد طلب التجربة. اتأكد من الاتصال وجرّب تاني.',
  'home.offerDisabled': 'تنبيهات التوصيل مقفولة. خليك فاتح الشاشة دي عشان تشوف العروض.',
  'home.offerSettings': 'افتح إعدادات الموبايل',
  'home.offerSettingsHelp': 'فعّل تنبيهات التوصيل من إعدادات الموبايل.',
  'home.retryAlerts': 'جرّب تفعيل التنبيهات تاني',
  'home.offerFallback': 'تنبيهات الموبايل مش متاحة. خليك فاتح الشاشة دي عشان تشوف عروض التوصيل.',
  'home.waitingOffers': 'في انتظار العروض',
  'home.offersPaused': 'العروض متوقفة',
  'home.onlineEmptyA11y': 'لا توجد عروض الآن. أنت متصل ومستعد للتوصيلات القريبة.',
  'home.offlineEmptyA11y': 'العروض متوقفة. اتصل لاستقبال التوصيلات.',
  'home.onlineEmptyTitle': 'أنت مستعد للتوصيلات القريبة',
  'home.offlineEmptyTitle': 'اتصل عندما تكون مستعدًا',
  'home.onlineEmptyBody': 'ستظهر العروض الجديدة هنا.',
  'home.offlineEmptyBody': 'استخدم المفتاح بالأعلى لبدء استقبال العروض.',
  'earnings.today': 'أرباح اليوم',
  'earnings.deliveries': 'التوصيلات',
  'earnings.tips': 'إكراميات اليوم',
  'earnings.cashToSettle': 'نقدية للتسوية',
  'earnings.unverified': 'تعذّر التحقق',
  'home.cashSummary': 'تحصيلات تحتاج تأكيدًا · عدد الطلبات {count} · {amount} ج.م.',
  'home.reviewCollections': 'مراجعة التحصيلات',
  'home.hideCollections': 'إخفاء التحصيلات',
  'home.unsettled': 'أكّد التحصيل النقدي',
  'earnings.codOwed': 'نقدية التحصيل',
  'job.active': 'توصيل نشط',
  'job.continue': 'اضغط للمتابعة',
  'job.continueA11y': 'متابعة التوصيل {code} من {restaurant}',
  'job.unreadOne': 'رسالة جديدة واحدة',
  'job.unreadMany': '{count} رسائل جديدة',
  'job.unreadA11yOne': 'رسالة واحدة غير مقروءة — افتح المحادثة',
  'job.unreadA11yMany': '{count} رسائل غير مقروءة — افتح المحادثة',
  'job.status.placed': 'تم الطلب',
  'job.status.accepted': 'تم القبول',
  'job.status.preparing': 'قيد التحضير',
  'job.status.ready': 'جاهز للاستلام',
  'job.status.pickedUp': 'تم الاستلام',
  'job.status.outForDelivery': 'خرج للتوصيل',
  'job.status.delivered': 'تم التوصيل',
  'job.status.cancelled': 'ملغي',
  'job.status.rejected': 'مرفوض',
  'offer.criticalAnnouncement': 'عرض من {restaurant} ينتهي خلال {seconds} ثانية',
  'offer.expired': 'انتهى',
  'offer.expiresIn': 'ينتهي خلال {time}',
  'offer.pickup': 'الاستلام',
  'offer.earn': 'ربحك {amount} ج.م',
  'offer.dropoffArea': 'منطقة التسليم: {zone}',
  'offer.dropoffPending': 'تظهر منطقة التسليم بعد تأكيد فريق التشغيل.',
  'offer.unlock': 'يظهر العنوان الدقيق وبيانات العميل بعد قبولك.',
  'offer.decline': 'رفض',
  'offer.accept': 'قبول',
  'offer.declineA11y': 'رفض العرض من {restaurant}',
  'offer.acceptA11y': 'قبول العرض من {restaurant} مقابل {amount} ج.م',
  'offer.expiredA11y': 'انتهى العرض',
  'offer.noLongerAvailable': 'لم يعد هذا العرض متاحًا. جارٍ تحديث العروض.',
  'offer.checkShift': 'راجع حالة الشيفت والطلب الحالي والموقع. لو المشكلة مستمرة كلم فريق التشغيل.',
  'offer.notDue': 'لسّه بدري على قبول الطلب ده. راجع العرض بعد شوية أو ارفضه.',
  'offer.responseUnknown': 'ماقدرناش نأكد ردك. لما الاتصال يرجع، راجع طلباتك قبل ما تحاول تاني.',
  'presence.freshFix': 'موقعك مش محدّث. اتأكد إن خدمة الموقع شغالة وجرّب في مكان الإشارة فيه أقوى.',
  'job.locationError': 'تعذر بدء الموقع المباشر. تحقق من أذونات الموقع.',
  'job.updateError': 'تعذر التحديث. حاول مرة أخرى.',
  'job.generalError': 'حدث خطأ. حاول مرة أخرى.',
  'job.cashSettleRetry': 'تعذّر تسجيل النقدية. تم توصيل الطلب — اضغط لتأكيد المبلغ مرة أخرى.',
  'job.cashAmountMismatch': 'المبلغ النقدي لا يطابق إجمالي الطلب. تحقّق وحاول مرة أخرى.',
  'job.statusChanged': 'تغيرت حالة التوصيل. حدّث الشاشة وحاول مرة أخرى.',
  'job.assignmentChanged':
    'لم يعد هذا التوصيل مسندًا إليك. ارجع إلى الرئيسية لرؤية أحدث مهمة.',
  'job.locationPermission':
    'اسمح للموقع بالعمل طوال الوقت من الإعدادات لبدء التوصيل.',
  'job.locationServices': 'شغّل خدمات الموقع في الجهاز ثم حاول مرة أخرى.',
  'job.mapsError': 'تعذر فتح الخرائط. تأكد من تثبيت تطبيق خرائط.',
  'job.notFound': 'لم يتم العثور على التوصيل.',
  'job.codeA11y': 'رمز التوصيل {code}',
  'job.collectCashTitle': 'تحصيل النقدية',
  'job.collectCashBody': 'هل حصلت {amount} ج.م من العميل؟',
  'job.cashCollected': 'تم تحصيل {amount} ج.م',
  'job.cashNotSettled': 'تم التوصيل — أكِّد المبلغ الذي حصّلته لإنهاء الطلب.',
  'job.hotel': 'الفندق',
  'job.room': 'غرفة',
  'job.building': 'مبنى',
  'job.apartment': 'شقة',
  'job.beachPin': 'نقطة الشاطئ',
  'job.address': 'العنوان',
  'job.beach': 'الشاطئ',
  'job.stepA11y': '{step}: {state}',
  'job.navigateRestaurant': 'الاتجاه إلى المطعم',
  'job.navigateCustomer': 'الاتجاه إلى العميل',
  'job.deliverTo': 'التسليم إلى',
  'job.landmark': 'علامة مميزة: {landmark}',
  'job.callCustomer': 'اتصال بالعميل',
  'job.message': 'رسالة',
  'job.customerNote': 'ملاحظة من العميل',
  'dropoff.noteTitle': 'ملاحظة التوصيل',
  'cashChange.title': 'فكة الدفع',
  'cashChange.instruction': 'سيدفع العميل {tender} ج.م. أحضر {change} ج.م فكة.',
  'job.bagOne': 'قطعة واحدة في الحقيبة',
  'job.bagMany': 'عدد القطع في الحقيبة · {count}',
  'job.prescription': 'دواء بوصفة — تحقق من الوصفة قبل التسليم',
  'job.prescriptionA11y': 'الوصفة مطلوبة — تحقق منها قبل التسليم',
  'job.cashRecorded': 'تم تسجيل استلام النقدية · {amount} ج.م',
  'job.cashUnrecorded': 'استلام النقدية ينتظر التأكيد · {amount} ج.م',
  'job.noCollection': 'لا يوجد مبلغ نقدي مطلوب لهذا الطلب',
  'job.noCashPayment': 'الدفع غير مؤكد · لا تحصّل نقدية',
  'job.paymentRefunded': 'تم رد المبلغ · {amount} ج.م',
  'job.confirmCashReceipt': 'تأكيد استلام النقدية',
  'job.confirmCashReceiptBody': 'هل استلمت بالفعل {amount} ج.م لهذا التوصيل؟ أكّد فقط المبلغ الذي استلمته.',
  'job.collectCash': 'حصّل {amount} ج.م نقدًا',
  'job.paidCard': 'مدفوع بالبطاقة · {amount} ج.م',
  'job.tipIncluded': 'يشمل {amount} ج.م إكرامية لك',
  'job.pickedUpAction': 'تم الاستلام من المطعم',
  'job.startDelivery': 'بدء التوصيل',
  'job.completeDelivery': 'إكمال التوصيل',
  'job.staleAssignment': 'دي آخر تفاصيل مؤكدة للتوصيلة. بنحاول نرجّع الاتصال قبل ما تأكّد الخطوة الجاية.',
  'job.handoffPaused': 'التسليم متوقف مؤقتًا',
  'job.handoffHold': 'تابع مشكلة التسليم الموضحة أعلاه للمتابعة.',
  'offer.pickupHeld': 'المطعم مستني رد العميل. العرض متوقف مؤقتًا.',
  'job.pickupHold': 'الاستلام متوقف مؤقتًا',
  'job.pickupHoldHint': 'استنى قبل ما تروح للمطعم. حالة التوصيلة هتتحدّث لما المطبخ يقدر يكمل.',
  'job.waitingRestaurant': 'في انتظار انتهاء المطعم من التحضير…',
  'tracking.title': 'موقع التوصيل المباشر',
  'tracking.body':
    'أثناء التوصيل النشط، تستخدم شارم إيتس موقعك في الخلفية ليتابعك العميل وليحافظ فريق التشغيل على سلامة التوصيل. يعرض أندرويد إشعارًا دائمًا. يتوقف التتبع عند انتهاء التوصيل أو عند إيقاف اتصالك.',
  'tracking.notNow': 'ليس الآن',
  'tracking.notificationTitle': 'توصيل شارم إيتس جارٍ',
  'tracking.notificationBody': 'تتم مشاركة موقعك المباشر أثناء التوصيل النشط.',
  'presence.notificationTitle': 'سائق شارم إيتس متصل',
  'presence.notificationBody': 'يساعد موقعك على إبقائك متاحًا لعروض التوصيل القريبة.',
  'tracking.browserBody': 'أبقِ هذه الصفحة مفتوحة أثناء اتصالك أو توصيل الطلب. تتوقف تحديثات الموقع عند تبديل الصفحة أو قفل الهاتف. عُد إليها لاستئناف التحديث، وإذا أغلقتها فأعد فتح طلب التوصيل الجاري.',
  'tracking.browserPermission': 'اسمح لهذا الموقع باستخدام موقعك الجغرافي في المتصفح ثم عُد إلى تطبيق السائق.',
  'presence.title': 'الموقع أثناء اتصالك',
  'presence.body':
    'عندما تختار الاتصال، تستخدم شارم إيتس موقعك في الخلفية لإبقائك مؤهلًا لعروض التوصيل القريبة حتى عندما يكون هاتفك مقفلًا. يعرض أندرويد إشعارًا دائمًا. يتوقف استخدام الموقع عند إيقاف اتصالك.',
  'presence.notNow': 'ليس الآن',
  'presence.locationPermission':
    'للاتصال، اسمح بالوصول إلى الموقع «طوال الوقت» لتطبيق شارم إيتس من الإعدادات.',
  'countdown.pickupBy': 'الاستلام قبل',
  'countdown.deliverBy': 'التوصيل قبل',
  'countdown.pickupOverdue': 'تأخر الاستلام',
  'countdown.deliveryOverdue': 'تأخر التوصيل',
  'hotel.delivery': 'توصيل إلى فندق',
  'hotel.noCall': 'لا حاجة للاتصال',
  'hotel.room': 'الغرفة',
  'hotel.receptionTitle': 'سلّم إلى الاستقبال',
  'hotel.receptionHint': 'اترك الطلب في الاستقبال باسم النزيل.',
  'hotel.lobbyTitle': 'قابل العميل في البهو',
  'hotel.lobbyHint': 'سيقابلك النزيل في بهو الفندق.',
  'hotel.poolsideTitle': 'التوصيل بجوار المسبح',
  'hotel.poolsideHint': 'خذ الطلب إلى منطقة المسبح واسأل العاملين عن النزيل.',
  'hotel.toRoom': 'التوصيل إلى الغرفة',
  'dropoff.handToGuest': 'سلّم الطلب إلى العميل',
  'dropoff.leaveAtDoor': 'اتركه عند الباب ولا تنتظر',
  'dropoff.meetOutside': 'سيقابلك العميل في الخارج',
  'dropoff.noBell': 'لا تطرق الباب ولا تستخدم الجرس',
  'dropoff.callOnArrival': 'اتصل بالعميل عند الوصول',
  'proof.cameraNeededTitle': 'الكاميرا مطلوبة',
  'proof.cameraNeededBody': 'اسمح بالوصول إلى الكاميرا لتصوير التسليم. هذا هو السجل الوحيد الذي يثبت وصول الطلب.',
  'proof.cameraOpenFailed': 'تعذّر فتح الكاميرا.',
  'proof.restoreFailed': 'تعذر فتح صورة التسليم المحفوظة. حاول مرة أخرى.',
  'proof.uploadFailed': 'الصورة محفوظة على هذا الجهاز. سيتم إعادة إرسالها تلقائيًا عند عودة الاتصال.',
  'proof.ready': 'صورة التسليم جاهزة',
  'proof.retake': 'إعادة التصوير',
  'proof.retakeA11y': 'إعادة تصوير صورة التسليم',
  'proof.required': 'الصورة مطلوبة',
  'proof.optional': 'أضف صورة للتسليم',
  'proof.requiredHint': 'لا يوجد أحد لاستلام الطلب — صوّر المكان الذي تركت فيه الطلب',
  'proof.optionalHint': 'اختياري، لكنه يحميك إذا تم الاعتراض على الطلب',
  'proof.takeRequiredA11y': 'التقط صورة التسليم المطلوبة',
  'proof.takeOptionalA11y': 'التقط صورة تسليم اختيارية',
};

const MESSAGES: Record<Locale, Record<TranslationKey, string>> = {
  en: ENGLISH,
  ar: ARABIC,
};

export function isSupportedLocale(value: unknown): value is Locale {
  return typeof value === 'string' && SUPPORTED_LOCALES.includes(value as Locale);
}

export function translate(
  locale: Locale,
  key: TranslationKey,
  params: Record<string, string | number> = {},
): string {
  let message: string = MESSAGES[locale][key] ?? ENGLISH[key];
  for (const [name, value] of Object.entries(params)) {
    message = message.split(`{${name}}`).join(String(value));
  }
  return message;
}

export function localeDirection(locale: Locale) {
  const rtl = locale === 'ar';
  // Use Yoga direction as the only mirroring mechanism. Callers keep
  // flexDirection: 'row'; combining RTL direction with row-reverse would flip
  // the same row twice and put Arabic actions back in physical LTR order.
  return {
    direction: rtl ? ('rtl' as const) : ('ltr' as const),
    textAlign: rtl ? ('right' as const) : ('left' as const),
    writingDirection: rtl ? ('rtl' as const) : ('ltr' as const),
  };
}

export type OperationalFailure =
  | 'avatarUpload'
  | 'signin'
  | 'online'
  | 'offerAccept'
  | 'offerDecline'
  | 'jobUpdate'
  | 'jobComplete'
  | 'location';

function errorDiagnostic(error: unknown): string {
  if (typeof error === 'string') return error.toLowerCase();
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message.toLowerCase();
  }
  return '';
}

function containsAny(value: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => value.includes(pattern));
}

export function operationalErrorKey(
  failure: OperationalFailure,
  error: unknown,
): TranslationKey {
  const diagnostic = errorDiagnostic(error);
  if (diagnostic.includes('browser_location_permission_required')) return 'tracking.browserPermission';
  const network = containsAny(diagnostic, [
    'network',
    'failed to fetch',
    'fetch failed',
    'offline',
    'connection',
    'timed out',
    'timeout',
  ]);
  const session = containsAny(diagnostic, [
    'not authenticated',
    'jwt',
    'session expired',
    'invalid token',
  ]);

  if (failure === 'avatarUpload') return 'avatar.uploadError';

  if (failure === 'signin') {
    if (
      containsAny(diagnostic, [
        'invalid email',
        'validate email address',
        'email address is invalid',
      ])
    ) {
      return 'signin.invalidEmail';
    }
    if (containsAny(diagnostic, ['invalid login', 'invalid credentials', 'wrong password'])) {
      return 'signin.invalidCredentials';
    }
    if (diagnostic.includes('email not confirmed')) return 'signin.emailNotConfirmed';
    if (containsAny(diagnostic, ['rate limit', 'too many requests', 'too many attempts'])) {
      return 'signin.rateLimited';
    }
    return network ? 'common.connectionRetry' : 'signin.error';
  }

  if (failure === 'location') {
    if (
      containsAny(diagnostic, [
        'permission denied',
        'background location',
        'location permission',
        'allow location',
      ])
    ) {
      return 'job.locationPermission';
    }
    if (containsAny(diagnostic, ['location services', 'location unavailable', 'provider'])) {
      return 'job.locationServices';
    }
    return 'job.locationError';
  }

  if (session) return 'common.sessionExpired';
  if (network && (failure === 'offerAccept' || failure === 'offerDecline')) {
    // The server may have committed the response before the connection dropped.
    return 'offer.responseUnknown';
  }
  if (network) return 'common.connectionRetry';

  if ((failure === 'online' || failure === 'offerAccept') && diagnostic.includes('driver_not_eligible')) {
    // The shift guard covers verification, location freshness and work already in progress.
    return 'offer.checkShift';
  }
  if (failure === 'online') {
    if (diagnostic.includes('fresh location')) return 'presence.freshFix';
    if (containsAny(diagnostic, ['location services', 'location unavailable'])) return 'job.locationServices';
  }

  if (diagnostic.includes('customer_item_decision_pending')) {
    return failure === 'offerAccept' ? 'offer.pickupHeld' : 'job.pickupHoldHint';
  }
  if (failure === 'offerAccept' || failure === 'offerDecline') {
    if (diagnostic.includes('scheduled_dispatch_not_due')) return 'offer.notDue';
    // driver_respond returns identifiers such as ALREADY_RESPONDED or
    // ORDER_NO_LONGER_AVAILABLE as well as plain-language errors.
    if (
      containsAny(diagnostic.replace(/_/g, ' '), [
        'not your assignment',
        'offer changed',
        'expired',
        'no longer',
        'already responded',
        'already accepted',
        'reassigned',
        'not offered',
      ])
    ) {
      return 'offer.noLongerAvailable';
    }
    return failure === 'offerAccept' ? 'home.acceptError' : 'home.declineError';
  }

  if (failure === 'jobUpdate' || failure === 'jobComplete') {
    if (containsAny(diagnostic, ['cod_amount_mismatch'])) {
      return 'job.cashAmountMismatch';
    }
    if (containsAny(diagnostic, ['cod_not_collectable', 'already settled', 'not_a_cod_order'])) {
      return 'job.cashSettleRetry';
    }
    if (
      containsAny(diagnostic, [
        'invalid status',
        'illegal transition',
        'status transition',
        'status changed',
      ])
    ) {
      return 'job.statusChanged';
    }
    if (
      containsAny(diagnostic, [
        'not assigned',
        'reassigned',
        'not authorized',
        'permission denied',
      ])
    ) {
      return 'job.assignmentChanged';
    }
    return failure === 'jobUpdate' ? 'job.updateError' : 'job.generalError';
  }

  // Going online now requires an OS-backed presence task, so the most common
  // failure is a missing "Allow all the time" grant. 'home.statusError'
  // ("check your connection") sends the driver to the wrong fix entirely.
  if (
    failure === 'online' &&
    containsAny(diagnostic, [
      'background location',
      'location permission',
      'permission denied',
      'allow location',
    ])
  ) {
    return 'presence.locationPermission';
  }

  return 'home.statusError';
}

export function localizedOperationalError(
  locale: Locale,
  failure: OperationalFailure,
  error: unknown,
): string {
  return translate(locale, operationalErrorKey(failure, error));
}

export function trackingNotificationCopy(storedLocale: unknown): {
  title: string;
  body: string;
} {
  const locale: Locale = isSupportedLocale(storedLocale) ? storedLocale : 'en';
  return {
    title: translate(locale, 'tracking.notificationTitle'),
    body: translate(locale, 'tracking.notificationBody'),
  };
}

export function presenceNotificationCopy(storedLocale: unknown): {
  title: string;
  body: string;
} {
  const locale: Locale = isSupportedLocale(storedLocale) ? storedLocale : 'en';
  return {
    title: translate(locale, 'presence.notificationTitle'),
    body: translate(locale, 'presence.notificationBody'),
  };
}
