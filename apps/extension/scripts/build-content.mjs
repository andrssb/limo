// Content scripts NÃO podem usar import (o Chrome carrega como script comum).
// O vite separa código compartilhado em chunks com import; aqui reempacotamos
// cada content script num arquivo único (IIFE) por cima do que o vite gerou.
import { build } from "esbuild";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entries = ["linkedin", "coaching-widget", "call-tap", "call-bridge"];

await Promise.all(entries.map((name) => build({
  entryPoints: [resolve(root, `src/content/${name}.ts`)],
  outfile:     resolve(root, `dist/content/${name}.js`),
  bundle:      true,
  format:      "iife",
  target:      "chrome110",
  minify:      true,
  logLevel:    "warning",
})));
console.log("content scripts:", entries.join(", "));
