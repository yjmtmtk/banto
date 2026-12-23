import { build } from "esbuild";
import { readFileSync } from "node:fs";

/** What wrangler makes of the Worker: one script, and the Markdown renderer as a compiled module next to it. */
export async function bundled(entry: string) {
  const { outputFiles } = await build({ entryPoints: [entry], bundle: true, format: "esm", write: false, external: ["cloudflare:*", "node:*", "*.wasm"], target: "es2022" });
  return {
    modulesRoot: "/",
    modules: [
      { type: "ESModule" as const, path: "/worker.js", contents: outputFiles[0]!.text },
      { type: "CompiledWasm" as const, path: "/md2html.wasm", contents: readFileSync(new URL("../src/md2html.wasm", import.meta.url)) },
    ],
  };
}
