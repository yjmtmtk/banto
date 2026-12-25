/** Which addresses a person may be taken back to with something only for the one who asked. */
export const loopback = (url: URL) => url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
export function redirectable(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > 500 || !URL.canParse(uri)) return false;
  const url = new URL(uri);
  if (url.hash || url.username) return false;
  // Desktop apps use schemes of their own, such as cursor://. Only the ones that run inside a page are refused.
  return url.protocol === "https:" || loopback(url) || (/^[a-z][a-z0-9+.-]+:$/.test(url.protocol) && !/^(http|javascript|data|vbscript|file|blob|about):$/.test(url.protocol));
}
