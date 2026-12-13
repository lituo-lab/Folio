import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("katex")) return "vendor-katex";
          if (id.includes("lowlight") || id.includes("highlight.js")) return "vendor-highlight";
          if (
            id.includes("@tiptap") ||
            id.includes("prosemirror") ||
            id.includes("yjs") ||
            id.includes("y-websocket") ||
            id.includes("y-protocols") ||
            id.includes("lib0")
          ) {
            return "vendor-editor";
          }
          if (id.includes("lucide-react")) return "vendor-icons";
          if (id.includes("react-dom") || id.includes("/react/")) return "vendor-react";
        }
      }
    }
  },
  server: {
    port: 4311,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4310",
        changeOrigin: true
      },
      "/collab": {
        target: "ws://127.0.0.1:4310",
        ws: true
      }
    }
  }
});
