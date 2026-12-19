import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

function stripBundledOrtWasm(): Plugin {
  return {
    name: "strip-bundled-ort-wasm",
    generateBundle(_opts, bundle) {
      for (const [key, chunk] of Object.entries(bundle)) {
        const name = chunk.fileName || key;
        if (/ort-wasm-.*\.wasm$/i.test(name)) {
          delete bundle[key];
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), stripBundledOrtWasm()],
  worker: {
    format: "es",
    plugins: () => [stripBundledOrtWasm()],
  },
  build: {
    target: "es2023",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes("/node_modules/react/") ||
            id.includes("/node_modules/react-dom/") ||
            id.includes("/node_modules/scheduler/")
          ) {
            return "react-vendor";
          }
          if (id.includes("/node_modules/lucide-react/")) {
            return "lucide-vendor";
          }
          if (id.includes("/node_modules/@tanstack/react-virtual/")) {
            return "virtual-vendor";
          }
          if (id.includes("/src/i18n/extraLocales")) {
            return "i18n-core-locales";
          }
          return undefined;
        },
      },
    },
  },
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
  },
});
