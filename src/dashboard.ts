import { CARD, DASHBOARD } from "./assets.gen.ts";
import { fail } from "./errors.ts";
import { asAgent } from "./mcp.ts";
import { heard, type Messages, voice } from "./messages.ts";
import { call } from "./ops.ts";
import type { Pages } from "./pages.ts";
import { challenge, cookie, deviceName, escape, page, proven, script, signedIn } from "./person.ts";
import { type Card, Shortcuts } from "./shortcuts.ts";
import type { Actor, Data } from "./types.ts";
import type { Workspace } from "./workspace.ts";

/**
 * Where people use their shortcuts, without an AI.
 *
 * Banto holds only the frame. What stands in it was made by the AIs of these people, so each card runs in an origin of its own that
 * can reach nothing: not the network, not the passkeys, not the other cards. It asks the frame, and the frame asks here for
 * what the card said beforehand it reads and does. What is done is done as by an AI of whoever opened it, so confirmations hold here too.
 */
const DAYS = 30;
const PATH = "/dashboard";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });

/** The same for every card and nothing secret. The frame hands over the content once it is there. */
const cardPage = (url: URL) =>
  new Response(`<!doctype html><meta charset="utf-8"><script>${CARD}</script>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-DNS-Prefetch-Control": "off",
      "Permissions-Policy": "publickey-credentials-get=(), publickey-credentials-create=(), geolocation=(), camera=(), microphone=()",
      "Content-Security-Policy": `sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: ${url.origin}/files/; media-src blob: ${url.origin}/files/; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
    },
  });

export async function handleDashboard(workspace: Workspace, request: Request, url: URL, read: () => Promise<unknown>, pages: Pages): Promise<Response | null> {
  const path = url.pathname;
  const accept = request.headers.get("Accept-Language");
  const speak = voice(accept, pages.languages);
  const seen = { onPage: true, ...(accept ? { lang: accept } : {}) };
  if (request.method === "GET") {
    if (path === "/dashboard.js") return script(DASHBOARD);
    if (path === `${PATH}/card`) return cardPage(url);
    if (path === PATH) return page(speak.t("dashboardTitle"), `<p>${escape(speak.t("loading"))}</p>`, { name: "dashboard", frame: `${url.origin}${PATH}/card`, speak, pages, app: workspace.blueprint.name });
    return null;
  }
  if (path !== PATH || request.method !== "POST") return null;
  // A cookie goes along with whatever the browser sends, so only our own page may send here.
  if (request.headers.get("Origin") !== url.origin) return fail("forbidden", "This only answers its own page");
  const input = (await read()) as Data;
  const here = signedIn(workspace, request, url);
  if (input.passkey) {
    const person = proven(workspace, url, "dashboard", input.passkey);
    workspace.people.speaks(person.id, accept);
    const { id, key } = workspace.people.newKey(person.id, deviceName(request.headers.get("User-Agent") ?? "", false), "dashboard", DAYS);
    if (here) workspace.people.endKey(here.key);
    // What waits here can then be answered with a press, for as long as an answer in the conversation would do.
    workspace.people.startSession(person, id, person.id);
    return json(board({ ...person, ...seen }, input), 200, { "Set-Cookie": cookie(url, key, DAYS * 86_400) });
  }
  const person = here && { ...here.person, ...seen };
  if (input.off === true) {
    if (here) workspace.people.endKey(here.key);
    return json({ signedOut: true }, 200, { "Set-Cookie": cookie(url, "", 0) });
  }
  if (!person) return json({ workspace: workspace.blueprint.name, registered: workspace.people.hasPasskeys(url.hostname), days: DAYS, challenge: challenge(workspace, "dashboard") });
  return json(await answer(person, input));

  /** The one card somebody is asked to agree to, or all of their own. */
  function cards(person: Actor, input: Data): { id: string; title: string; card: Card; shared: boolean }[] {
    if (typeof input.try === "string") {
      const offer = workspace.offered(person, input.try);
      return [{ id: offer.id, title: offer.title, card: workspace.shortcuts.card(offer.source, offer.version), shared: true }];
    }
    return workspace.shortcuts.of(person).map((s) => ({ id: s.id, title: s.title, card: workspace.shortcuts.card(s.id, s.version), shared: !s.owner }));
  }

  function answers(person: Actor, card: Card): Data {
    const { problem, ...rest } = workspace.shortcuts.answers(person, card);
    return problem ? { ...rest, problem: heard(problem, speak) } : rest;
  }

  function board(person: Actor, input: Data): Data {
    const fresh = input.fresh === true;
    const { asks } = call(workspace, person, "asks", {}) as { asks: Data[] };
    return {
      workspace: workspace.blueprint.name, name: person.name,
      // Shown only while there are some. Each opens the page of that one request.
      waits: input.try ? [] : asks.filter((a) => a.youCanDecide).slice(0, 5).map((a) => ({ url: `/ask/${String(a.id)}?next=${PATH}`, what: speak.all[`op_${String(a.op)}` as keyof Messages] ?? workspace.opName(String(a.op)), from: (a.by as Data).name })),
      cards: cards(person, input).map(({ id, title, card, shared }) => ({
        id, ...answers(person, card),
        // Only what may have changed since.
        ...(fresh ? {} : { title, shared, html: card.html, wide: card.wide }),
      })),
    };
  }

  async function answer(person: Actor, input: Data): Promise<Data> {
    if (typeof input.card !== "string") return board(person, input);
    const trying = typeof input.try === "string";
    const found = trying ? cards(person, input).find((c) => c.id === input.card) : undefined;
    if (trying && !found) return fail("not_found", "This shortcut is no longer there");
    const { title, card } = found ?? (({ shortcut, card }) => ({ title: shortcut.title, card }))(workspace.shortcuts.open(person, input.card));
    const given = (input.input ?? {}) as Data;
    if (typeof given !== "object" || Array.isArray(given)) return fail("invalid", "input is an object");
    if (typeof input.load === "string") return workspace.shortcuts.ask(person, card, input.load, given) as unknown as Data;
    if (typeof input.file === "string") return { url: url.origin + workspace.shelf.link(person, input.file).path };
    if (input.send === true && trying) return fail("refused", "A trial sends no files", undefined, undefined, { entry: "dashboardTryFile" });
    if (input.send === true) return { key: workspace.shelf.uploadLink(person).path.split("#")[1] };
    if (typeof input.do !== "string") return fail("invalid", "Send load, do, file or send");
    const write = Shortcuts.write(card, input.do, given);
    const worker = { ...asAgent(person), app: title };
    const result = call(workspace, worker, write.op, { ...write.input, ...(trying ? { preview: true } : {}) }) as Data;
    if (!result.asked) return { result };
    const { id } = result.asked as { id: string };
    const [ask] = (call(workspace, person, "asks", { id }) as { asks: Data[] }).asks;
    return { result: { asked: true }, asked: { url: `/ask/${id}?next=${PATH}`, yours: ask?.youCanDecide === true } };
  }
}
