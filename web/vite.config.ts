import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const { ZORID_API_ORIGIN, KLAC_API_ORIGIN, ZORID_AUTH_ORIGIN } = loadEnv(mode, process.cwd(), ["ZORID_", "KLAC_"]);
  return {
    css: {
      postcss: {
        plugins: [{
          postcssPlugin: "zorid-plex-subsets",
          AtRule: {
            "font-face"(rule) {
              if (!rule.source?.input.file?.endsWith("ibm-plex-sans-tc-default.css")) return;
              // IBM ships complete legacy faces alongside the Unicode subsets.
              const subset = rule.nodes.some(node => node.type === "decl" && node.prop === "unicode-range");
              const light = rule.nodes.some(node => node.type === "decl" && node.prop === "font-weight" && node.value === "300");
              if (!subset || light) rule.remove();
              else if (!rule.nodes.some(node => node.type === "decl" && node.prop === "font-display")) {
                rule.append({ prop: "font-display", value: "swap" });
              }
            },
          },
        }],
      },
    },
    server: {
      proxy: {
        "/api/auth": ZORID_AUTH_ORIGIN || "http://localhost:3001",
        "/v1": ZORID_API_ORIGIN || KLAC_API_ORIGIN || "http://localhost:8080",
      },
    },
    plugins: [{
      name: "zorid-offline-shell",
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
