import type { AreaCenter } from '../../lib/deliveryArea';

export const zonesRepo = {
  // Local fixtures from migration 017 for the mock hotel directory.
  async centers(): Promise<AreaCenter[]> {
    return [
      { id: 'naama', lat: 27.9133, lng: 34.3267 },
      { id: 'nabq', lat: 27.9750, lng: 34.4250 },
      { id: 'sharks_bay', lat: 27.9200, lng: 34.3560 },
      { id: 'soho', lat: 27.9270, lng: 34.3470 },
      { id: 'hadaba', lat: 27.8560, lng: 34.3050 },
      { id: 'old_market', lat: 27.8520, lng: 34.2920 },
      { id: 'el_salam', lat: 27.8880, lng: 34.3180 },
      { id: 'mubarak_7', lat: 27.8700, lng: 34.3120 },
      { id: 'el_rowaisat', lat: 27.8950, lng: 34.3260 },
      { id: 'hay_el_nour', lat: 27.8820, lng: 34.3050 },
      { id: 'el_hadaba_residential', lat: 27.8640, lng: 34.2980 },
    ];
  },
};
