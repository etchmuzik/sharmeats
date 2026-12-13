import type { Locale } from '@/i18n/dictionaries';

type HomeCopy = {
  title: string; city: string; intro: string; order: string; zones: string; kitchens: string;
  menus: string; dishes: readonly [string, string, string];
  checkLocation: string; hotel: string; how: string; map: string; skip: string;
  help: string; apple: string; partners: string; ride: string; merchant: string; pricing: string;
  handoff: string; app: string;
};

export const homeCopy: Record<Locale, HomeCopy> = {
  en: {
    title: 'Hungry in', city: 'Sharm?', intro: 'Local food, delivered to your door or hotel lobby.',
    order: 'Order food', zones: 'Choose your area', kitchens: 'Sharm on a plate.', menus: 'Browse menus',
    dishes: ['Grilled snapper', 'Koshary', 'Smash burger'],
    checkLocation: 'Check your delivery area', hotel: 'Ordering to a hotel', how: 'How ordering works',
    map: 'Illustrated map of delivery areas', skip: 'Skip to the menus', help: 'Customer support', apple: 'Get the iPhone app',
    partners: 'Join Sharm Eats', ride: 'Apply to deliver', merchant: 'Add your restaurant',
    pricing: 'Choose a restaurant and check its menu, minimum and delivery fee before confirming.',
    handoff: 'At a hotel or resort, check the meeting point with reception and include it in your delivery instructions.',
    app: 'Open Sharm Eats to check what each kitchen can deliver to your address.',
  },
  ar: {
    title: 'جعان في', city: 'شرم؟', intro: 'أكلك من مطاعم شرم لحد البيت أو الفندق.',
    order: 'اطلب أكل', zones: 'اختار منطقتك', kitchens: 'طعم شرم.', menus: 'شوف المنيوهات',
    dishes: ['سمك مشوي', 'كشري', 'سماش برجر'],
    checkLocation: 'شوف مناطق التوصيل', hotel: 'التوصيل للفنادق', how: 'إزاي تطلب',
    map: 'خريطة توضيحية لمناطق التوصيل', skip: 'انتقل للمنيوهات', help: 'خدمة العملاء', apple: 'نزّل تطبيق الآيفون',
    partners: 'انضم لشرم إيتس', ride: 'قدّم كمندوب', merchant: 'سجّل مطعمك',
    pricing: 'اختار مطعم وشوف المنيو والحد الأدنى ورسوم التوصيل قبل ما تأكد الطلب.',
    handoff: 'لو في فندق أو منتجع، اسأل الاستقبال هتقابل المندوب فين واكتب المكان في تعليمات التوصيل.',
    app: 'افتح شرم إيتس عشان تشوف إيه المطاعم اللي بتوصل لعنوانك.',
  },
  ru: {
    title: 'Что поесть', city: 'в Шарме?', intro: 'Еда из местных ресторанов домой или в отель.',
    order: 'Заказать еду', zones: 'Выбрать район', kitchens: 'Вкусы Шарма.', menus: 'Смотреть меню',
    dishes: ['Рыба на гриле', 'Кошари', 'Смеш-бургер'],
    checkLocation: 'Проверить район доставки', hotel: 'Доставка в отель', how: 'Как заказать',
    map: 'Схематическая карта районов доставки', skip: 'Перейти к меню', help: 'Поддержка клиентов', apple: 'Скачать для iPhone',
    partners: 'Работа с Sharm Eats', ride: 'Стать курьером', merchant: 'Подключить ресторан',
    pricing: 'Выберите ресторан и проверьте меню, минимальную сумму и стоимость доставки до подтверждения.',
    handoff: 'В отеле уточните на стойке регистрации, где можно встретить курьера, и укажите это место в заказе.',
    app: 'Откройте Sharm Eats, чтобы узнать, какие рестораны доставляют по вашему адресу.',
  },
  it: {
    title: 'Hai fame a', city: 'Sharm?', intro: 'I piatti di Sharm a casa o in hotel.',
    order: 'Ordina da mangiare', zones: 'Scegli la zona', kitchens: 'Sapori di Sharm.', menus: 'Sfoglia i menu',
    dishes: ['Pesce alla griglia', 'Koshary', 'Smash burger'],
    checkLocation: 'Verifica la zona di consegna', hotel: 'Consegne in hotel', how: 'Come ordinare',
    map: 'Mappa illustrata delle zone di consegna', skip: 'Vai ai menu', help: 'Assistenza clienti', apple: 'Scarica l’app per iPhone',
    partners: 'Unisciti a Sharm Eats', ride: 'Diventa rider', merchant: 'Aggiungi il tuo ristorante',
    pricing: 'Scegli un ristorante e controlla il menu, l’ordine minimo e le spese di consegna prima di confermare.',
    handoff: 'In hotel, chiedi alla reception dove incontrare il rider e indica quel punto nelle istruzioni di consegna.',
    app: 'Apri Sharm Eats per vedere quali ristoranti consegnano al tuo indirizzo.',
  },
  de: {
    title: 'Hunger in', city: 'Sharm?', intro: 'Lokales Essen direkt nach Hause oder ins Hotel.',
    order: 'Essen bestellen', zones: 'Liefergebiet wählen', kitchens: 'So schmeckt Sharm.', menus: 'Speisekarten',
    dishes: ['Gegrillter Fisch', 'Koschari', 'Smashburger'],
    checkLocation: 'Liefergebiet prüfen', hotel: 'Lieferung ins Hotel', how: 'So bestellst du',
    map: 'Schematische Karte der Liefergebiete', skip: 'Zu den Speisekarten', help: 'Kundenservice', apple: 'App für iPhone laden',
    partners: 'Mach mit bei Sharm Eats', ride: 'Als Fahrer bewerben', merchant: 'Restaurant anmelden',
    pricing: 'Wähle ein Restaurant und prüfe Speisekarte, Mindestbestellwert und Liefergebühr vor der Bestätigung.',
    handoff: 'Frage im Hotel an der Rezeption nach dem Treffpunkt und gib ihn bei der Bestellung an.',
    app: 'Öffne Sharm Eats, um zu sehen, welche Restaurants an deine Adresse liefern.',
  },
};
