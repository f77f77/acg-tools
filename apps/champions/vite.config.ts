import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

function spriteIntegrity() {
  const read = (name: string) => readFileSync(path.resolve(import.meta.dirname, "public/sprites", name));
  const hash = (data: Buffer | string) => "sha256-" + createHash("sha256").update(data).digest("base64");
  // Git can check out JSON with LF or CRLF. Pin both encodings in a stable order.
  const atlas = read("atlas.json").toString("utf8").replace(/\r\n/g, "\n");
  return {
    "atlas.json": hash(atlas) + " " + hash(atlas.replace(/\n/g, "\r\n")),
    "sprite_poke.png": hash(read("sprite_poke.png")),
  };
}

const pkg = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "package.json"), "utf-8")) as {
  version: string;
};

/**
 * GitHub Pages project site:
 *   https://f77f77.github.io/acg-tools/champions/
 * Asset prefix is `/acg-tools/champions/` (site path `/champions/`).
 * `npm run dev` keeps base `/` so Electron can load http://localhost:5173.
 * Packaged Electron (`electron:build`) supplies a relative base for its app origin.
 */
const PAGES_BASE = "/acg-tools/champions/";

export default defineConfig(({ command, isPreview }) => {
  const pagesBase = process.env.VITE_BASE || PAGES_BASE;
  const base = command === "serve" && !isPreview ? "/" : pagesBase;
  return {
    plugins: [react()],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __SPRITE_INTEGRITY__: JSON.stringify(spriteIntegrity()),
    },
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "src"),
      },
    },
    base,
    server: {
      port: 5173,
      strictPort: true,
    },
    build: {
      // Keep the browser targets used by the original Pages build.
      target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"],
      outDir: "dist",
      emptyOutDir: true,
    },
  };
});
