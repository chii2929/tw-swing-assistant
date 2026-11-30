/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        twUp: "#ef4444",
        twDown: "#22c55e",
        panel: "#111827",
        panelSoft: "#1a2333",
        bgDeep: "#090d16",
      },
    },
  },
  plugins: [],
};
