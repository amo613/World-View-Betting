import type { Config } from "tailwindcss";

// Tailwind reads the design tokens from CSS variables (design.md is the value
// source). No hardcoded palette here; everything maps to a `--token`.
export default {
  content: ["./app/**/*.{ts,tsx}", "./features/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ground: "var(--color-ground)",
        surface: {
          DEFAULT: "var(--color-surface)",
          raised: "var(--color-surface-raised)",
        },
        hairline: "var(--color-border)",
        content: {
          DEFAULT: "var(--color-text)",
          muted: "var(--color-text-muted)",
          faint: "var(--color-text-faint)",
        },
        signal: "var(--color-signal)",
        focus: "var(--color-focus)",
        primary: {
          DEFAULT: "var(--color-primary)",
          fg: "var(--color-on-primary)",
        },
        yes: "var(--color-yes)",
        no: "var(--color-no)",
        viz: {
          1: "var(--viz-1)",
          2: "var(--viz-2)",
          3: "var(--viz-3)",
          4: "var(--viz-4)",
          5: "var(--viz-5)",
          6: "var(--viz-6)",
          7: "var(--viz-7)",
          8: "var(--viz-8)",
        },
      },
      fontFamily: {
        sans: ["var(--font-plex-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["var(--font-plex-mono)", "ui-monospace", "monospace"],
      },
      borderRadius: {
        panel: "2px",
        control: "4px",
        table: "0px",
      },
      transitionTimingFunction: {
        station: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      },
    },
  },
  plugins: [],
} satisfies Config;
