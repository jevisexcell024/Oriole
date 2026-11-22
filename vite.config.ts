import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@shared": path.resolve(__dirname, "./shared"),
    },
  },
  server: {
    port: 5180,
    proxy: {
      "/api": {
        target: "http://localhost:8787",
        changeOrigin: true,
        // Pass the address the browser really used (x-forwarded-host / -proto), as the live host's proxy does. Safe Exam Browser's and the
        // Oriole Exam Browser's request proofs are tied to that address, so without this they can't be checked behind the dev proxy.
        xfwd: true,
      },
    },
    watch: {
      // The API writes its JSON store under server/. Never let those writes
      // trigger a client HMR reload (it would reset in-progress exam state).
      // The Oriole Exam Browser app (its own project, with a big node_modules and build output) is not part of the website either.
      ignored: ["**/server/**", "**/*.log", "**/oriole-browser/**"],
    },
  },
});
