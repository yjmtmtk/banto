/** Wrangler and esbuild hand a .wasm file over as a compiled module. */
declare module "*.wasm" {
  const compiled: WebAssembly.Module;
  export default compiled;
}
