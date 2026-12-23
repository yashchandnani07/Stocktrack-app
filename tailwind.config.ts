import type { Config } from "tailwindcss";

/* Colors are CSS variables (globals.css) so the Settings theme
   applies app-wide instantly. Token names stay the same as the
   original Finora dark palette, which is the default theme. */
const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        paper: "rgb(var(--st-paper-rgb) / <alpha-value>)",
        card: "rgb(var(--st-card-rgb) / <alpha-value>)",
        ink: "rgb(var(--st-ink-rgb) / <alpha-value>)",
        muted: "rgb(var(--st-muted-rgb) / <alpha-value>)",
        faint: "rgb(var(--st-faint-rgb) / <alpha-value>)",
        line: "var(--st-line)",
        accent: {
          DEFAULT: "rgb(var(--st-accent-rgb) / <alpha-value>)",
          dark: "rgb(var(--st-accent-dark-rgb) / <alpha-value>)",
          soft: "var(--st-accent-soft)",
        },
        onaccent: "rgb(var(--st-on-accent-rgb) / <alpha-value>)",
        danger: {
          DEFAULT: "rgb(var(--st-danger-rgb) / <alpha-value>)",
          soft: "var(--st-danger-soft)",
        },
        amber: {
          DEFAULT: "rgb(var(--st-amber-rgb) / <alpha-value>)",
          soft: "var(--st-amber-soft)",
        },
        out: "rgb(var(--st-out-rgb) / <alpha-value>)",
      },
      fontFamily: {
        sans: ["var(--font-inter)", "-apple-system", "BlinkMacSystemFont", "'Segoe UI'", "Roboto", "sans-serif"],
        serif: ["var(--font-fraunces)", "Georgia", "'Times New Roman'", "serif"],
      },
      borderRadius: {
        card: "20px",
      },
      boxShadow: {
        card: "none",
        sheet: "0 -8px 32px rgba(0,0,0,0.35)",
        nav: "0 -1px 0 var(--st-line)",
      },
    },
  },
  plugins: [],
};

export default config;
