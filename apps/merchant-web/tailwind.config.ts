import type { Config } from 'tailwindcss';
import colors from 'tailwindcss/colors';

// Sharm Eats brand palette (mirrors packages/tokens). Kept inline here so the
// dashboard has no build-time dependency on the RN tokens package.
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#faf9f6',
        bgsoft: '#f2efea',
        sand: '#eee8de',
        ink: '#231d19',
        ink2: '#554f49',
        ink3: '#706a64',
        line: '#e4ded3',
        accent: '#b74730',
        accentdark: '#963222',
        accentsoft: '#fbeae4',
        sea: '#09697a',
        // Brand hues keep their flat names via DEFAULT (bg-green, text-red/10, ...)
        // while spreading Tailwind's scale back in so numbered variants
        // (bg-green-600, text-red-600, ...) still resolve.
        green: { ...colors.green, DEFAULT: '#266b4a' },
        greensoft: '#e2f1ea',
        red: { ...colors.red, DEFAULT: '#ad352a' },
        redsoft: '#ffe2dc',
        amber: { ...colors.amber, DEFAULT: '#815610' },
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
