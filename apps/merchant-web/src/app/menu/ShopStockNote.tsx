'use client';

import { useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import type { MenuItem } from '@/lib/types';
import { useMerchantLanguage } from '../MerchantLanguage';

interface Waiting { service?: string; unreviewed_products?: number; reviewed_off_sale?: number; options_sold_out?: number }

/** For a grocery or pharmacy: whose turn it is with each product. A restaurant sees nothing. */
export function ShopStockNote({ restaurantId, items }: { restaurantId: string; items: MenuItem[] }) {
  const { text, language } = useMerchantLanguage();
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const restaurant = useRef<string | null>(null);

  useEffect(() => {
    if (restaurant.current === restaurantId) return;
    let gone = false;
    void (async () => {
      const { data, error } = await createSupabaseBrowserClient().rpc('partner_onboarding_checklist', { p_restaurant_id: restaurantId });
      if (gone || error) return;
      const next = (data ?? {}) as Waiting;
      if (!next.service) restaurant.current = restaurantId;
      setWaiting(next.service ? next : null);
    })().catch(() => {});
    return () => { gone = true; };
  }, [restaurantId, items]);

  if (!waiting) return null;
  const count = (n: number) => language === 'ar' ? n.toLocaleString('ar-EG') : String(n);
  const { unreviewed_products: ours = 0, reviewed_off_sale: yours = 0, options_sold_out: choices = 0 } = waiting;
  return <div role="status" className="mb-4 space-y-1 rounded-xl border border-line bg-white px-4 py-3 text-sm" dir={language === 'ar' ? 'rtl' : 'ltr'}>
    {yours > 0 && <p className="font-bold">{text(`Reviewed and off sale: ${count(yours)}. Open each one you have in stock and choose Mark available now.`, `منتجات تمت مراجعتها وغير معروضة: ${count(yours)}. افتح كل منتج متوفر لديك واختر «إتاحة الصنف الآن».`)}</p>}
    {choices > 0 && <p className="font-bold">{text(`Can’t be ordered because a required choice is sold out: ${count(choices)}. Restock the choices or mark the product sold out.`, `لا يمكن طلبها لعدم توفر اختيار مطلوب: ${count(choices)}. أتح الاختيارات أو اجعل المنتج غير متوفر.`)}</p>}
    {ours > 0 && <p>{text(`Waiting for our review: ${count(ours)}.`, `في انتظار مراجعتنا: ${count(ours)}.`)}</p>}
    <p className="text-ink2">{text('Changing a product’s name, text, photo or choices takes it off sale until we review it again.', 'تعديل اسم المنتج أو وصفه أو صورته أو اختياراته يوقف عرضه حتى نراجعه مرة أخرى.')}</p>
  </div>;
}
