import { permissionDeniedMessage } from './capabilities';
import type { TranslationKey } from './i18n';

export type RestaurantOperationalFailure =
  | 'orderUpdate'
  | 'brandToggle'
  | 'menuLoad'
  | 'menuUpdate'
  | 'orderLoad'
  | 'logoUpload';

const ERROR_KEYS: Record<RestaurantOperationalFailure, TranslationKey> = {
  orderUpdate: 'home.updateOrderError',
  brandToggle: 'home.toggleUnconfirmed',
  menuLoad: 'menu.loadError',
  menuUpdate: 'menu.updateError',
  orderLoad: 'detail.loadError',
  logoUpload: 'header.logoUploadError',
};

/** Client-owned recovery copy; raw diagnostics belong in crash reporting only. */
export function operationalErrorKey(
  failure: RestaurantOperationalFailure,
): TranslationKey {
  return ERROR_KEYS[failure];
}

// 295 and 317 use the same SQLSTATE for several different opening requirements.
// Keep unknown backend text out of both the kitchen toast and telemetry context.
export function brandToggleErrorKey(error: unknown, opening: boolean): TranslationKey {
  if (permissionDeniedMessage(error)) return 'home.permissionDenied';
  const failure = error as { code?: unknown; message?: unknown } | null;
  if (opening && failure?.code === '23514') {
    switch (failure.message) {
      case 'PARTNER_HIDDEN': return 'home.openHidden';
      case 'APPROVAL_REQUIRED': return 'home.openApproval';
      case 'MERCHANT_LOGIN_REQUIRED': return 'home.openLogin';
      case 'KYC_INCOMPLETE': return 'home.openDocuments';
      case 'MENU_EMPTY': return 'home.openMenu';
      case 'TERMS_REQUIRED': return 'home.openTerms';
      case 'PAYOUT_REQUIRED': return 'home.openPayout';
    }
  }
  return operationalErrorKey('brandToggle');
}
