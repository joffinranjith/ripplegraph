/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#0B0F19',
        panel: '#111827',
        panelAlt: '#0F1626',
        edge: '#1F2937',
        healthy: '#10B981',
        drift: '#F59E0B',
        danger: '#EF4444',
        agent: '#06B6D4',
        ink: '#E5E7EB',
        muted: '#94A3B8',
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'Segoe UI', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Consolas', 'monospace'],
      },
      boxShadow: {
        glow: '0 0 24px rgba(16, 185, 129, 0.25)',
        danger: '0 0 24px rgba(239, 68, 68, 0.28)',
        agent: '0 0 20px rgba(6, 182, 212, 0.3)',
      },
      animation: {
        'pulse-edge': 'pulseEdge 1.6s ease-in-out infinite',
        'fade-in': 'fadeIn 220ms ease-out',
        'rise': 'rise 320ms cubic-bezier(0.22, 1, 0.36, 1)',
      },
      keyframes: {
        pulseEdge: {
          '0%, 100%': { opacity: '0.35' },
          '50%': { opacity: '1' },
        },
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        rise: {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
    },
  },
  plugins: [],
};
