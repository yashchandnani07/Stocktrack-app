import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        paper: "#0A0A0C",
        card: "#16161A",
        ink: "#F4F4F5",
        muted: "#A1A1AA",
        faint: "#8E8E96",
        line: "rgba(255,255,255,0.09)",
        accent: {
          DEFAULT: "#4ADE80",
          dark: "#34C759",
          soft: "rgba(74,222,128,0.12)",
        },
        danger: {
          DEFAULT: "#F87171",
          soft: "rgba(248,113,113,0.12)",
        },
        amber: {
          DEFAULT: "#FBBF24",
          soft: "rgba(251,191,36,0.12)",
        },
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
        sheet: "0 -8px 32px rgba(0,0,0,0.5)",
        nav: "0 -1px 0 rgba(255,255,255,0.09)",
      },
    },
  },
  plugins: [],
};

export default config;
