/**
 * Turns Markdown into HTML with md2html, a Rust program compiled to WebAssembly (source in md2html/, from femtocms).
 * Raw HTML comes out as text and links that run scripts are dropped: text from a public form must never run anything.
 */
interface Md2html {
  memory: WebAssembly.Memory;
  alloc(length: number): number;
  dealloc(at: number, length: number): void;
  /** The output as (length << 32) | address. */
  render(at: number, length: number): bigint;
  free_output(at: number, length: number): void;
}

let module: WebAssembly.Module | null = null;
let running: Md2html | null = null;

/** Cloudflare only runs modules it was given when deploying, and Node reads a file, so each brings its own. */
export function useMarkdown(compiled: WebAssembly.Module) {
  module = compiled;
  running = null;
}

const encoder = new TextEncoder();

export function toHtml(source: string): string {
  if (!module) throw new Error("Markdown is not set up. Import node.ts or cloudflare.ts, or call useMarkdown");
  running ??= new WebAssembly.Instance(module).exports as unknown as Md2html;
  const { memory, alloc, dealloc, render, free_output } = running;
  try {
    const input = encoder.encode(source);
    const from = alloc(input.length) >>> 0;
    new Uint8Array(memory.buffer, from, input.length).set(input);
    const packed = BigInt.asUintN(64, render(from, input.length));
    dealloc(from, input.length);
    const at = Number(packed & 0xffffffffn);
    const length = Number(packed >> 32n);
    // Rendering may have grown the memory, which replaces the buffer.
    // On Cloudflare a Buffer reads Japanese text twice as fast as TextDecoder.
    const html = Buffer.from(memory.buffer, at, length).toString();
    free_output(at, length);
    return html;
  } catch (e) {
    // After a crash its memory cannot be trusted, so the next call starts afresh.
    running = null;
    throw e;
  }
}
