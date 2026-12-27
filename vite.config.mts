import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const vendorChunks: Array<[RegExp, string]> = [
  [/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/, "vendor-react"],
  [/[\\/]node_modules[\\/](react-router|react-router-dom|@remix-run|cookie|set-cookie-parser)[\\/]/, "vendor-router"],
  [/[\\/]node_modules[\\/]lucide-react[\\/]/, "vendor-icons"]
];

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "vite-dev-csp",
      apply: "serve",
      transformIndexHtml: (html) => html
        .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
        .replace("connect-src 'self'", "connect-src 'self' ws://localhost:* ws://127.0.0.1:*"),
    },
  ],
  root: "src/renderer",
  base: "./",
  resolve: {
    alias: {
      "@shared": path.resolve(__dirname, "src/shared"),
      "@renderer": path.resolve(__dirname, "src/renderer")
    }
  },
  build: {
    outDir: path.resolve(__dirname, "dist/renderer"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Stylesheets and other non-script assets belong to the CSS bundle; a chunk name for them yields an empty JS chunk.
          if (!/\.[cm]?[jt]sx?$/.test(id)) return undefined;
          for (const [pattern, name] of vendorChunks) {
            if (pattern.test(id)) return name;
          }
          if (id.includes("node_modules")) return "vendor-misc";
          return undefined;
        }
      }
    }
  }
});
