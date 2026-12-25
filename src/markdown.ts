/**
 * Turns Markdown into HTML with md2html, a Rust program compiled to WebAssembly (source in md2html/).
 * Raw HTML comes out as text and links that run scripts are dropped: text from a public form must never run anything.
 */
interface Md2html {
  memory: WebAssembly.Memory;
  /** Makes room for so many characters and gives its address. */
  room(length: number): number;
  /** Gives the address of the HTML. */
  render(): number;
  /** How many characters it has. */
  written(): number;
}

let module: WebAssembly.Module | null = null;
let running: Md2html | null = null;
/** The memory of the program. Another one when it had to grow. */
let memory = Buffer.alloc(0);

/** Cloudflare only runs modules it was given when deploying, and Node reads a file, so each brings its own. */
export function useMarkdown(compiled: WebAssembly.Module) {
  module = compiled;
  running = null;
}

/** Memory never shrinks, so after a very long text the program starts afresh. */
const MOST = 16 * 1024 * 1024;

export function toHtml(source: string): string {
  if (!module) throw new Error("Markdown is not set up. Import node.ts or cloudflare.ts, or call useMarkdown");
  try {
    running ??= new WebAssembly.Instance(module).exports as unknown as Md2html;
    // Text goes in and comes out as UTF-16, as JavaScript holds it. Converting it took nearly as long as rendering.
    const from = running.room(source.length) >>> 0;
    if (memory.buffer !== running.memory.buffer) memory = Buffer.from(running.memory.buffer);
    memory.write(source, from, "utf16le");
    const at = running.render() >>> 0;
    if (memory.buffer !== running.memory.buffer) memory = Buffer.from(running.memory.buffer);
    const html = memory.toString("utf16le", at, at + running.written() * 2);
    if (memory.length > MOST) {
      running = null;
      memory = Buffer.alloc(0);
    }
    return html;
  } catch (e) {
    // After a crash its memory cannot be trusted, so the next call starts afresh.
    running = null;
    throw e;
  }
}
