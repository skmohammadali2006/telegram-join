#!/usr/bin/env node
// GitHub Pages has no rewrite rules, so deep links such as /telegram-join/admin
// are served from 404.html. A copy of the built index.html lets the SPA boot and
// route client-side on any path.
import { copyFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");
const index = resolve(dist, "index.html");

if (!existsSync(index)) {
  console.error("postbuild: dist/index.html was not found. Run vite build first.");
  process.exit(1);
}

copyFileSync(index, resolve(dist, "404.html"));
console.log("postbuild: copied dist/index.html to dist/404.html");
