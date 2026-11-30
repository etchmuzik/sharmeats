import type { Config } from 'tailwindcss';

// Landing v2 palette (Claude Design handoff, 2026-07): warm off-white canvas,
// near-black ink, coral accent, teal secondary. Legal pages share these tokens.
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#1d3327',
        ink2: '#495e4d',
        ink3: '#606e5c',
        bg: '#f8f5eb',
        bgSoft: '#e8eddf',
        line: '#d8decf',
        accent: '#F05A1F',
        accentDark: '#C4552D',
        accentSoft: '#FDEBE2',
        sea: '#336347',
        seaSoft: '#DFF0F3',
        sand: '#e8eddf',
        sand2: '#E4E2DD',
      },
      fontFamily: {
        sans: ['var(--font-urbanist)', 'var(--font-tajawal)', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        display: ['var(--font-urbanist)', 'var(--font-tajawal)', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
export default config;
