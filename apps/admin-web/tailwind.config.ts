import type { Config } from 'tailwindcss';
import colors from 'tailwindcss/colors';

// Sharm Eats brand palette (operations surface, aligned with DESIGN.md). Kept inline here so the
// dashboard has no build-time dependency on the RN tokens package.
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#f7f6f0',
        bgsoft: '#f1efe7',
        sand: '#eae8dc',
        ink: '#1a2c29',
        ink2: '#465956',
        ink3: '#5a6964',
        line: '#daddd2',
        accent: '#b74129',
        accentdark: '#913522',
        accentsoft: '#fbe9dd',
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
