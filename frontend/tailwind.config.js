/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#f1f7f4',
          100: '#dcece4',
          200: '#bad8c9',
          300: '#8abca5',
          400: '#55997b',
          500: '#2d7a5b',
          600: '#1c5e44',
          700: '#144935',
          800: '#0f3d2e',
          900: '#0a291f',
        },
        gold: {
          50: '#fcf8ee',
          100: '#f6edd3',
          200: '#ebd7a2',
          300: '#ddbc6b',
          400: '#cfa343',
          500: '#b88c2e',
          600: '#987022',
          700: '#78561e',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
      boxShadow: {
        card: '0 2px 10px rgba(10, 41, 31, 0.05), 0 1px 2px rgba(10, 41, 31, 0.03)',
        'card-hover': '0 6px 18px rgba(10, 41, 31, 0.08), 0 2px 4px rgba(10, 41, 31, 0.04)',
      },
    },
  },
  plugins: [],
};
