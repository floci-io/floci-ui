import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

const usePolling = process.env.VITE_USE_POLLING === "true";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (/[\\/]react-router/.test(id)) return "react-vendor";
          if (/[\\/]react(-dom)?[\\/]/.test(id)) return "react-vendor";
          if (/[\\/]@tanstack[\\/]/.test(id)) return "query-vendor";
          if (/[\\/]lucide-react[\\/]/.test(id)) return "ui-vendor";
        },
      },
    },
  },
  server: {
    port: 4500,
    host: "0.0.0.0",
    allowedHosts: ["localhost", "127.0.0.1", "floci-ui"],
    watch: {
      usePolling,
    },
    proxy: {
      "/api": {
        target: process.env.API_TARGET ?? "http://localhost:4501",
        // The API tells a write of the console's own from a write of another
        // origin by the host the request was sent to, so the proxy has to
        // keep the host the browser sent. A console opened by another name,
        // a remote dev box or the name of the compose service, is refused
        // every key write when the proxy names itself instead.
        changeOrigin: false,
      },
    },
  },
});
