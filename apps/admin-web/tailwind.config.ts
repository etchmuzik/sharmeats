import type { Config } from 'tailwindcss';
import colors from 'tailwindcss/colors';

// Sharm Eats brand palette (operations surface, aligned with DESIGN.md). Kept inline here so the
// dashboard has no build-time dependency on the RN tokens package.
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#f7f5e9',
        surface: '#fffef8',
        bgsoft: '#efeddf',
        sand: '#e8e6d6',
        ink: '#20372b',
        ink2: '#42584b',
        ink3: '#5c685a',
        line: '#d7d9c9',
        accent: '#a43c28',
        accentdark: '#873421',
        accentsoft: '#f8e4d9',
        sea: '#006b70',
        // Brand hues keep their flat names via DEFAULT (bg-green, text-red/10, ...)
        // while spreading Tailwind's scale back in so numbered variants
        // (bg-green-600, text-red-600, ...) still resolve.
        green: { ...colors.green, DEFAULT: '#226b4e' },
        greensoft: '#e2f1ea',
        red: { ...colors.red, DEFAULT: '#c8412a' },
        redsoft: '#ffe2dc',
        amber: { ...colors.amber, DEFAULT: '#85580e' },
        star: '#e8a317',
      },
      borderRadius: {
        xl: '18px',
        '2xl': '20px',
      },
    },
  },
  plugins: [],
};

export default config;
