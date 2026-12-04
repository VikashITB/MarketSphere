import type { Config } from 'tailwindcss';
export default { content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'], theme: { extend: { colors: { ink: '#102a43', teal: '#0f766e', sand: '#f6f7f2' }, boxShadow: { soft: '0 10px 30px rgba(16,42,67,.08)' } } }, plugins: [] } satisfies Config;
