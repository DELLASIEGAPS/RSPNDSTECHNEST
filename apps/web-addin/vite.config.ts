import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import devCerts from "office-addin-dev-certs";

export default defineConfig(async ({ command }) => ({
  plugins: [react()],
  envDir: "../..",
  base: "/RSPNDSTECHNEST/",
  server: {
    port: 5173,
    strictPort: true,
    ...(command === "serve" ? { https: await devCerts.getHttpsServerOptions() } : {}),
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
}));
