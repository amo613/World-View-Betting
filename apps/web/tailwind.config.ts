import type { Config } from "tailwindcss";

// Tailwind reads the design tokens from CSS variables (design.md is the value
// source). No hardcoded palette here; everything maps to a `--token`. Each token
// goes through color-mix so opacity modifiers work (`bg-surface/95`,
// `border-no/50`); a bare var() takes no alpha and Tailwind then emitted nothing.
const token = (name: string) =>
  `color-mix(in srgb, var(${name}) calc(<alpha-value> * 100%), transparent)`;

export default {
  content: ["./app/**/*.{ts,tsx}", "./features/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ground: token("--color-ground"),
        surface: {
          DEFAULT: token("--color-surface"),
          raised: token("--color-surface-raised"),
        },
        hairline: token("--color-border"),
        content: {
          DEFAULT: token("--color-text"),
          muted: token("--color-text-muted"),
          faint: token("--color-text-faint"),
        },
        signal: token("--color-signal"),
        focus: token("--color-focus"),
        primary: {
          DEFAULT: token("--color-primary"),
          fg: token("--color-on-primary"),
        },
        yes: token("--color-yes"),
        no: token("--color-no"),
        viz: {
          1: token("--viz-1"),
          2: token("--viz-2"),
          3: token("--viz-3"),
          4: token("--viz-4"),
          5: token("--viz-5"),
          6: token("--viz-6"),
          7: token("--viz-7"),
          8: token("--viz-8"),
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
