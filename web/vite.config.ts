import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const { KLAC_API_ORIGIN } = loadEnv(mode, process.cwd(), "KLAC_");
  return {
    server: {
      proxy: { "/v1": KLAC_API_ORIGIN || "http://localhost:8080" },
    },
  };
});
