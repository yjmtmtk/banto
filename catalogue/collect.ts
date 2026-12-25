/** Asks a workspace in memory for everything the catalogue shows. */
import { openDb } from "../src/node.ts";
import { call } from "../src/ops.ts";
import { VIEW } from "../src/plugins/view/assets.gen.ts";
import { KINDS, PURPOSES, type Show } from "../src/plugins/view/kinds.ts";
import { PLUGINS } from "../src/plugins.ts";
import type { Card, Question } from "../src/shortcuts.ts";
import type { Actor, Data } from "../src/types.ts";
import { Workspace } from "../src/workspace.ts";
import { HEADINGS, SHOWN } from "./kinds.ts";
import { blueprint, fill, type Lang, NOW } from "./sample.ts";

/** What answers.js answers from. */
export interface Known { rows?: Data[]; by?: Record<string, Data[]>; from?: string; to?: string; whole?: boolean }
export interface Kind {
  show: Show;
  purpose: string;
  name: string;
  good: string;
  ask: string;
  /** What it is searched by, beyond what stands on the page. */
  words: string;
  takes: string[];
  /** What the AI writes. */
  view: Data;
  /** What the page gets to draw, the files in web/view/ that draw it, and where its answers are. */
  spec: string;
  parts: string[];
  answers: Record<string, string>;
  wide: boolean;
}
export interface Made { lang: Lang; now: string; headings: { purpose: string; name: string }[]; kinds: Kind[]; known: Record<string, Known>; files: Record<string, string>; parts: Record<string, string> }

const OWNER: Actor = { id: "owner", name: "Owner", role: "owner", kind: "person" };
const DAY = 86_400_000;
const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10);

/** The workspace, and what its pictures hold. */
export function shop(lang: Lang): { workspace: Workspace; files: Record<string, string> } {
  const workspace = new Workspace(openDb(":memory:"), () => new Date(NOW), PLUGINS);
  workspace.people.open();
  call(workspace, OWNER, "apply", { blueprint: blueprint(lang) });
  const files: Record<string, string> = {};
  const picture = (svg: string) => {
    const id = `file_${String(Object.keys(files).length + 1).padStart(4, "0")}`;
    files[id] = svg;
    workspace.shelf.add(OWNER, { id, name: `${id}.svg`, type: "image/svg+xml", size: svg.length });
    return id;
  };
  const put = (collection: string, records: Data[]) => {
    const ids: string[] = [];
    for (let i = 0; i < records.length; i += 100) ids.push(...((call(workspace, OWNER, "create", { collection, records: records.slice(i, i + 100) }) as Data).ids as string[]));
    return ids;
  };
  fill(lang, put, picture);
  return { workspace, files };
}

/** One display as a person of the workspace gets it. */
export function drawn(workspace: Workspace, view: Data): Card {
  const { shortcuts } = workspace;
  const made = call(workspace, OWNER, "show_view", { title: String(view.show), view: [structuredClone(view)] }) as { view: { id: string } };
  return shortcuts.drawn(OWNER, shortcuts.open(OWNER, made.view.id).card);
}
export const ask = (workspace: Workspace, card: Card, key: string, input: Data = {}): Data[] => workspace.shortcuts.ask(OWNER, card, key, input).rows;
export const exampleOf = (show: Show, lang: Lang): Data => ({ show, ...SHOWN[show].view((en, ja) => (lang === "ja" ? ja : en)) });

export function collect(lang: Lang, { workspace, files } = shop(lang)): Made {
  const say = ([en, ja]: readonly [string, string]) => (lang === "ja" ? ja : en);
  const names = new Map<string, string>();
  const known: Record<string, Known> = {};

  const kinds = Object.entries(PURPOSES).flatMap(([purpose, all]) => (Object.keys(all) as Show[]).map((show): Kind => {
    const view = exampleOf(show, lang);
    const card = drawn(workspace, view);
    const spec = /<script type="application\/json" id="view">([^]*?)<\/script>/.exec(card.html)![1]!;
    const [one] = (JSON.parse(spec) as { views: Data[] }).views;
    const answers: Record<string, string> = {};
    const seen = new Set<string>();
    // What needs an id comes last, when it is known which there are.
    const byId = ([, q]: [string, Question]) => ("id" in (q.input ?? {}) ? 1 : 0);
    for (const [key, q] of Object.entries(card.data).sort((a, b) => byId(a) - byId(b))) {
      // The same question in two displays is kept once.
      const same = JSON.stringify(q);
      if (!names.has(same)) names.set(same, `a${names.size + 1}`);
      const name = (answers[key] = names.get(same)!);
      const old = known[name];
      if (byId([key, q])) {
        const by = { ...old?.by };
        for (const id of seen) by[id] ??= ask(workspace, card, key, { id });
        known[name] = { by };
        continue;
      }
      if (!old) known[name] = "from" in (q.input ?? {}) ? windowed(workspace, card, key, one!) : { rows: ask(workspace, card, key) };
      for (const r of known[name]!.rows ?? []) if (typeof r.id === "string") seen.add(r.id);
    }
    const { name, good, ask: words, also = "" } = SHOWN[show];
    // The other language finds it too.
    return { show, purpose, name: say(name), good: say(good), ask: say(words), words: [show, ...name, also].join(" "), takes: [...KINDS[show].takes], view, spec, parts: Object.keys(VIEW).filter((p) => card.html.includes(VIEW[p as keyof typeof VIEW])), answers, wide: !("narrow" in KINDS[show]) };
  }));
  return { lang, now: NOW, headings: Object.keys(PURPOSES).map((purpose) => ({ purpose, name: say(HEADINGS[purpose as keyof typeof PURPOSES]) })), kinds, known, files, parts: VIEW };
}

/** All there is from a year ago to a year from now, a week at a time since one answer is not without end. */
function windowed(workspace: Workspace, card: Card, key: string, view: Data): Known {
  const rows = new Map<string, Data>();
  const by = typeof view.by === "string" ? view.by : (view.by as { name: string }).name;
  const start = Date.parse(NOW.slice(0, 10));
  for (let n = -54; n < 54; n++) for (const r of ask(workspace, card, key, { from: isoDay(start + n * 7 * DAY), to: isoDay(start + (n + 1) * 7 * DAY) })) rows.set(String(r.id ?? r[by]), r);
  const sorted = [...rows.values()].sort((a, b) => (String(a[by]) < String(b[by]) ? 1 : -1));
  return { rows: sorted, from: by, ...(view.to ? { to: String(view.to), whole: view.whole === true } : {}) };
}
