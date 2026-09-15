import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The page is served by the plugin's resource provider under juce://juce.backend/,
// so every URL is relative and the output names are fixed: CMake lists them at
// configure time to embed them as BinaryData.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "./",
  build: {
    target: "safari16",
    modulePreload: false,
    rollupOptions: {
      output: {
        entryFileNames: "assets/index.js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
});
