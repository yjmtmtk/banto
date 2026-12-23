/**
 * Builds src/md2html.wasm, the Markdown renderer, from the Rust crate in md2html/. Ported from femtocms (MIT).
 *
 * Only after changing that crate: the .wasm is in the repository, so using, testing and deploying Banto never need Rust.
 * It needs rustup and the toolchain pinned in md2html/rust-toolchain.toml. With --check it writes nothing and fails when
 * the file in the repository is not what the source builds.
 *
 * Every machine builds the same bytes: the toolchain is pinned, --remap-path-prefix keeps local paths out, and
 * md2html-rustc.sh gives cargo one fixed host line.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const crate = join(root, "md2html");
const target = join(root, "src", "md2html.wasm");
const cargoHome = process.env.CARGO_HOME || join(homedir(), ".cargo");

function stop(message: string): never {
  console.error(`md2html: ${message}`);
  process.exit(1);
}

const channel = /^\s*channel\s*=\s*"([^"]+)"/m.exec(readFileSync(join(crate, "rust-toolchain.toml"), "utf8"))![1]!;
// By path: cargo would otherwise run whichever rustc comes first on PATH and ignore the pinned one.
const which = (tool: string) => {
  const found = spawnSync("rustup", ["which", "--toolchain", channel, tool], { cwd: crate, encoding: "utf8" });
  if (found.error) stop(`could not run rustup (${found.error.message}). Install it from https://rustup.rs`);
  if (found.status !== 0) stop(`rustup has no Rust ${channel}. Run "rustup toolchain install" in md2html\n${found.stderr}`);
  return found.stdout.trim();
};
const build = spawnSync(which("cargo"), ["build", "--release", "--locked", "--target", "wasm32-unknown-unknown"], {
  cwd: crate,
  stdio: "inherit",
  env: {
    ...process.env,
    RUSTC: which("rustc"),
    RUSTC_WRAPPER: join(root, "scripts", "md2html-rustc.sh"),
    RUSTUP_TOOLCHAIN: channel,
    CARGO_ENCODED_RUSTFLAGS: [`--remap-path-prefix=${crate}=/md2html`, `--remap-path-prefix=${cargoHome}=/cargo`].join("\x1f"),
  },
});
if (build.status !== 0) stop("cargo build did not work");

const bytes = readFileSync(join(crate, "target", "wasm32-unknown-unknown", "release", "md2html.wasm"));
for (const path of [homedir(), "/Users/", "/home/"]) if (bytes.includes(path)) stop(`the module contains the local path ${path}`);
const module = new (WebAssembly.Module as unknown as new (bytes: Uint8Array) => WebAssembly.Module)(bytes);
if (WebAssembly.Module.imports(module).length) stop("the module imports something");
const names = WebAssembly.Module.exports(module).map((e) => e.name);
for (const name of ["memory", "alloc", "dealloc", "render", "free_output"]) if (!names.includes(name)) stop(`the module does not export ${name}`);

if (process.argv.includes("--check")) {
  if (!bytes.equals(readFileSync(target))) stop("src/md2html.wasm is not what md2html/ builds. Run: npm run md2html");
  console.log("src/md2html.wasm is what md2html/ builds");
} else {
  writeFileSync(target, bytes);
  console.log(`Wrote src/md2html.wasm (${(bytes.length / 1024).toFixed(1)} KiB)`);
}
