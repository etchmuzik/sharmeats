import type { Storefront } from '../lib/ownedStorefronts';

// Original, self-contained vector artwork. The same outlines are used for the
// app and the scalable master files. No remote assets, fonts or theme filters.
export type StoreMark = Storefront | 'bakery';

function mark(drawing: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
    <ellipse fill="#203E30" opacity=".12" cx="48" cy="84" rx="35" ry="5"/>
    <g stroke="#173C31" stroke-width="3.2" stroke-linejoin="round" stroke-linecap="round">
      ${drawing}
    </g>
  </svg>`;
}

export const storeMarks: Record<StoreMark, string> = {
  market: mark(`
    <rect x="15" y="31" width="66" height="51" rx="5" fill="#FFF1CA"/>
    <path fill="#FFC45C" stroke="none" d="M17 39H79V53H17zM17 73H79V80H17z"/>
    <path fill="#297469" d="M24 82V57Q24 54 27 54H39Q42 54 42 57V82Z"/>
    <path fill="#8FD6C8" d="M51 54H72V69H51Z"/>
    <path stroke="#FFFBDE" stroke-width="2.6" d="M55 62L59 58M59 65L66 58M36 66V69"/>
    <path fill="#EF5D39" d="M9 34L19 15Q20 12 24 12H72Q76 12 77 15L87 34V38C87 48 75 51 71.4 42C69 50 58 50 55.8 42C53 50 43 50 40.2 42C37 50 27 50 24.6 42C21 51 9 48 9 38Z"/>
    <path fill="#FFF6DC" stroke="none" d="M25 35L31 14H41L40 35V40C39 47 26 47 26 39ZM56 35L55 14H65L71 35L70 40C70 47 57 47 56 40Z"/>
    <path d="M10 35H86M12 82H84M49 70H74" fill="none"/>
  `),
  groceries: mark(`
    <path fill="#67B75E" d="M52 43Q35 22 60 9Q73 30 52 43ZM56 38Q59 17 84 20Q85 42 56 38Z"/>
    <path d="M54 43L58 24M60 39L74 29" fill="none"/>
    <path fill="#FFB748" d="M48 58L22 29C12 17 28 5 37 18L56 52Z"/>
    <path stroke="#FFF0BF" stroke-width="4" d="M36 20L29 25M42 29L36 33"/>
    <path fill="#F26439" d="M17 53C8 36 23 27 33 34C43 27 55 39 46 54Q32 67 17 53Z"/>
    <path fill="none" d="M32 35L28 27"/>
    <path fill="#FADC68" d="M53 50Q52 31 71 38Q85 41 78 54Z"/>
    <path fill="#318760" d="M11 50H85L78 76Q77 82 70 82H26Q19 82 18 76Z"/>
    <path fill="#92D77A" d="M12 45H84Q89 45 89 50Q89 55 84 55H12Q7 55 7 50Q7 45 12 45Z"/>
    <path fill="none" stroke="#F8F6D5" stroke-width="4.6" d="M29 63L31 74M42 63L43 74M54 63L53 74M67 63L65 74"/>
  `),
  bakery: mark(`
    <path fill="#E6802A" d="M10 48C3 62 12 81 27 80Q31 79 27 74Q24 68 29 58ZM86 48C93 62 84 81 69 80Q65 79 69 74Q72 68 67 58Z"/>
    <path fill="#FFB638" d="M28 27Q10 31 8 48Q8 56 24 63Q32 66 40 52ZM68 27Q86 31 88 48Q88 56 72 63Q64 66 56 52Z"/>
    <path fill="#F29328" d="M44 21Q24 14 18 34Q18 45 34 56Q40 60 49 48ZM52 21Q72 14 78 34Q78 45 62 56Q56 60 47 48Z"/>
    <path fill="#FFBC3F" d="M32 23C32 10 64 10 64 23Q63 40 57 51C55 56 41 56 39 51Q33 40 32 23Z"/>
    <path stroke="#FFF1B5" fill="none" stroke-width="4.8" d="M40 25Q43 21 53 22M25 34Q26 30 29 29M69 29L71 34M14 47L16 44M80 44L82 47"/>
    <path fill="#FFDC72" d="M48 62Q49 71 57 73Q49 75 48 83Q46 75 39 73Q46 71 48 62Z" stroke-width="2.4"/>
  `),
  pharmacy: mark(`
    <path fill="#82D2AB" d="M42 59C9 59 10 31 15 23Q41 24 42 59Z"/>
    <path d="M23 35L42 60" fill="none"/>
    <path fill="#258575" d="M40 34V21H58V34Z"/>
    <path fill="none" stroke-width="8" d="M49 21V13"/>
    <path d="M37 12H67L77 18" stroke-width="8" fill="none"/>
    <rect fill="#50BAAB" x="24" y="30" width="50" height="53" rx="12"/>
    <path fill="#A3E5D8" stroke="none" d="M27 42Q27 33 37 33H50Q59 33 59 43V79H38Q27 79 27 69Z"/>
    <path fill="#FDF8DB" d="M49 39C49 39 35 54 35 62A14 14 0 0 0 63 62C63 54 49 39 49 39Z"/>
    <path fill="none" stroke="#299482" stroke-width="4" d="M42 62Q43 68 49 69"/>
    <path fill="#FDD463" d="M77 26Q78 35 86 37Q78 38 77 47Q75 38 68 37Q75 35 77 26Z" stroke-width="2.6"/>
  `),
};
