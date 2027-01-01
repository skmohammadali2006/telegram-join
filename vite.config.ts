import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

const REPO_NAME = "telegram-join";

export default defineConfig(({ command, mode, isPreview }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const explicitBase = (process.env.VITE_BASE ?? env.VITE_BASE ?? "").trim();
  const productionLike = command === "build" || Boolean(isPreview);
  const base = explicitBase || (productionLike ? `/${REPO_NAME}/` : "/");

  return {
    base,
    plugins: [react()],
    server: {
      port: 5173,
      strictPort: true,
    },
    preview: {
      port: 4173,
      strictPort: true,
    },
  };
});
