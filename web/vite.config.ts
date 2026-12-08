import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const { KLAC_API_ORIGIN } = loadEnv(mode, process.cwd(), "KLAC_");
  return {
    server: {
      proxy: { "/v1": KLAC_API_ORIGIN || "http://localhost:8080" },
    },
    plugins: [{
      name: "klac-offline-shell",
      apply: "build",
      enforce: "post",
      generateBundle: {
        order: "post",
        handler(_options, bundle) {
          const worker = readFileSync(new URL("./src/sync/shell-worker.js", import.meta.url), "utf8");
          const files = Object.keys(bundle).filter((file) => !file.endsWith(".map")).sort();
          const hash = createHash("sha256").update(worker);
          for (const file of files) {
            const entry = bundle[file];
            hash.update(file).update(entry.type === "asset" ? entry.source : entry.code);
          }
          const build = hash.digest("hex").slice(0, 16);
          this.emitFile({
            type: "asset",
            fileName: "offline-shell.js",
            source: `const build = ${JSON.stringify(build)};\nconst assets = ${JSON.stringify(files.filter((file) => file !== "index.html"))};\n${worker}`,
          });
        },
      },
    }],
  };
});
