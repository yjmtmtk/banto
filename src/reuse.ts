import { CORE_PATH } from "./plugin.ts";

/**
 * Pages of a plugin that are the same for every visitor are drawn once and sent again for a while, so that a rush of visitors
 * does not reach the workspace with each view. What may be reused is what the plugin itself marked public. Nothing of the core ever is.
 */

/** Names in an address that only say where somebody came from. Every visitor from an advertisement would have a page of their own. */
const CAME_FROM = /^(utm_\w+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|twclid|ttclid|yclid|igshid|igsh|mc_cid|mc_eid|_gl|_ga)$/i;

/** The address without the names that change nothing, and the rest always in the same order. */
export function plain(address: URL): URL {
  const url = new URL(address);
  for (const name of new Set(url.searchParams.keys())) if (CAME_FROM.test(name)) url.searchParams.delete(name);
  url.searchParams.sort();
  return url;
}

/** The request for the page that everyone gets, or null when this one has to be answered for itself. */
export function shared(request: Request): Request | null {
  const { method, headers } = request;
  if ((method !== "GET" && method !== "HEAD") || headers.has("Authorization") || /no-cache|no-store/i.test(headers.get("Cache-Control") ?? "")) return null;
  const url = new URL(request.url);
  if (CORE_PATH.test(url.pathname)) return null;
  const all = new Headers(headers);
  // Whether somebody has the page already, or wants a part of it, is about them and not about the page.
  for (const name of ["If-None-Match", "If-Modified-Since", "Range", "If-Range"]) all.delete(name);
  return new Request(plain(url), { headers: all, redirect: "manual" });
}

export const reusable = (response: Response) => /\bpublic\b/.test(response.headers.get("Cache-Control") ?? "");

/** The shared page as the answer to one request. */
export function answerFor(request: Request, response: Response): Response {
  const { status, headers } = response;
  const etag = headers.get("ETag");
  const had = status === 200 && etag && request.headers.get("If-None-Match")?.includes(etag.replace(/^W\//, ""));
  if (!had && request.method !== "HEAD") return response;
  void response.body?.cancel();
  return new Response(null, { status: had ? 304 : status, headers });
}
