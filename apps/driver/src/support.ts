/**
 * Sharm Eats' WhatsApp support line. Rider applications on the landing site
 * and customer Help use the same number, so a rider who needs a login or a
 * password reset reaches the same place they applied.
 */
export const SUPPORT_WHATSAPP_PHONE = '+201116331112';

/** Shown to people: grouped so it reads like a phone number, kept LTR. */
export const SUPPORT_WHATSAPP_DISPLAY = '+20 111 633 1112';

/** wa.me wants digits only, no plus sign. */
export const SUPPORT_WHATSAPP_URL = `https://wa.me/${SUPPORT_WHATSAPP_PHONE.replace(/\D/g, '')}`;
