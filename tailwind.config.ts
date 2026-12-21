import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        paper: "#FAFAF7",
        card: "#FFFFFF",
        ink: "#1C1F24",
        muted: "#6B7280",
        faint: "#9CA3AF",
        line: "#E8E6E0",
        accent: {
          DEFAULT: "#166534",
          dark: "#14532D",
          soft: "#EAF4EC",
        },
        danger: {
          DEFAULT: "#B91C1C",
          soft: "#FBEAEA",
        },
        amber: {
          DEFAULT: "#B45309",
          soft: "#FBF3E4",
        },
      },
      fontFamily: {
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          "'Segoe UI'",
          "Roboto",
          "'Helvetica Neue'",
          "Arial",
          "sans-serif",
        ],
      },
      borderRadius: {
        card: "14px",
      },
      boxShadow: {
        card: "0 1px 2px rgba(28,31,36,0.05)",
        sheet: "0 -8px 32px rgba(28,31,36,0.14)",
        nav: "0 -1px 0 rgba(28,31,36,0.06), 0 -6px 20px rgba(28,31,36,0.05)",
      },
    },
  },
  plugins: [],
};

export default config;
