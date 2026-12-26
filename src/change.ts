import { alike, canonical } from "./json.ts";
import type { Basis } from "./changes.ts";
import type { Broke } from "./worse.ts";
import type { Later } from "./since.ts";
import type { SqlRow } from "./sql.ts";
import { DAY } from "./time.ts";
import type { Actor, Data, Row } from "./types.ts";

/** What a change is, from the first record written to the moment it is complete. */

/** Stands for whoever a role lets approve, beside others who are named. No id or role can look like it. */
export const ANY_ROLE = "*";

/** One change. null in before means it did not exist, in after that it was deleted. */
export interface Entry {
  collection: string;
  record: string;
  version: number;
  before: Data | null;
  after: Data | null;
}
/** How we know that a person decided: their device, an answer in the conversation or a press on the page after their device had shown them lately, or a key. */
export type Proof = "faceId" | "chat" | "page" | "key";
/** Records of several collections. */
export type Places = Map<string, Set<string>>;
export const add = (places: Places, collection: string, ids: Iterable<string>) => {
  const there = places.get(collection) ?? new Set<string>();
  for (const id of ids) there.add(id);
  if (there.size) places.set(collection, there);
};

export interface Tx {
  id: string;
  now: Date;
  actor: Actor;
  /** Who prepared it, when somebody else releases it. */
  author?: Actor;
  op: string;
  reason: string | null;
  /** Who approved the request. When set, nothing asks again. */
  approver: string | null;
  /** How we knew it was them. */
  proof?: Proof;
  /** One change for each record, however many steps wrote it: from what it was to what it is now. Whatever tells of the change goes by this. */
  entries: Map<string, Entry>;
  /** The records as they were before all of it. */
  was: Map<string, Row>;
  asks: Need[];
  subjects: Set<string>;
  events: { event: string; collection?: string; record?: string }[];
  /** Records written since the blueprint last looked at what a change sets off. */
  fresh: Set<string>;
  /** What was written, in order, with what each record was before that. Links are looked for again by it. */
  loose: { key: string; before: Data | null; /** Whose link made it. */ by?: string }[];
  /** How far in loose each link has come. */
  linked: Map<string, number>;
  /** The records that a link made, because there was none, as it made them. */
  made: Map<string, Data>;
  /** Written since it was last looked whether something closed would change. */
  unjudged: Set<string>;
  /** What this opened, with the change that had closed it. */
  opened: Map<string, string>;
  /** What this closes again as it was, because it takes back the change that opened it. */
  reclosed?: Set<string>;
  /** Closed records that show something this changed elsewhere, and stay as they were, for each field, as in "bills.total". */
  stayed: Places;
  /** The change this takes back. */
  undoes?: string;
  /** That one was an import. */
  unloads?: boolean;
  /** What was sent, where sending it again would make a second record. */
  input?: Data;
  /** The change put aside earlier that this carries out, or goes on with. */
  of?: string;
  /** What has to come out, because a person saw it. */
  basis?: Basis;
  /** It is to happen at a later time, and this is what would come out then. */
  plan?: { now: string; rows: Data[] };
  /** What others changed beside what this writes, after whoever writes had read it. */
  since: Later[];
  /** Rules that were broken before this and are no worse by it, once that is known. Without this, a change that ends with a broken rule is refused at once. */
  borne?: Set<string>;
  /** Rules that are broken at the end, and it has to be seen how they were before. */
  broken: Broke[];
  /** What it wrote that looks like something that was there, as the answer says it. */
  similar?: Data;
  /** What it leaves broken as it was. */
  still: Map<string, { collection: string; id: string; message: string }>;
  /** The change that this one only prepares, as it went in a try. */
  readies?: Tx;
  /** What else a preview should say. */
  more?: Data;
  /** Whom it tells what, for a preview. */
  told: Data[];
  /** What waits until the change is complete, with all it set off: a notice that tells of it, a confirmation that looks at it. */
  last: (() => void)[];
  /** What the changes set off (when), by name, for which records it already ran, and how new records were when it first looked. */
  ran: { names: Set<string>; done: Set<string>; made: Map<string, Data> };
  /** Nothing is set off: an undo takes back what was, and an import brings in what already exists. */
  quiet?: boolean;
  /** Hooks hear nothing of it. */
  silent?: boolean;
  /** Changes that are not records (blueprint, members). The journal keeps a summary. */
  notes: Data[];
  /** Changes that a person should see before approving, though they happen later. */
  shown: Data[];
  /** Planned earlier. A record that an AI has taken meanwhile does not stop it. */
  due?: boolean;
  /** Locked fields that an import of older records fills. */
  fills?: readonly string[];
  /** For a try: what the action would answer, and the computed fields around the change. */
  answer?: Data | undefined;
  around?: { places: { collection: string; id: string }[]; after: Map<string, Data> };
}
/** Something a person has to approve. by is who alone may, besides the owner: a member, a role, or several of them, of whom one is enough. null when there is nobody else. Without it, the roles say who. */
export interface Need {
  why: string;
  by?: string | string[] | null;
}
export const reasons = (asks: Need[]) => [...new Set(asks.map((n) => n.why))];
const sameNeed = (n: Need) => canonical([n.why, n.by]);
/** Each only once. */
export const distinct = (asks: Need[]) => [...new Map(asks.map((n) => [sameNeed(n), n])).values()];

/** How long requestIds, decided requests and sent messages are remembered. */
export const KEEP_REQUESTS_MS = 30 * DAY;

export interface WriteOptions {
  reason?: string;
  requestId?: string;
  preview?: boolean;
  /** Whoever tries this in the place of the actor. It counts as theirs. */
  triedBy?: Actor;
}

/** The fields in which two states of a record differ. */
export const differing = (a: Data | null | undefined, b: Data | null | undefined) =>
  [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter((n) => !alike(a?.[n], b?.[n]));
/** A row of the journal, as a change. */
export const change = (r: SqlRow): Data => ({ collection: r.collection, record: r.record, before: r.before ? JSON.parse(String(r.before)) : null, after: r.after ? JSON.parse(String(r.after)) : null, reason: r.reason });
/** Of several rows of the journal about one record in one transaction, the last. */
export const LAST_IN_TX = "NOT EXISTS (SELECT 1 FROM journal l WHERE l.collection = j.collection AND l.record = j.record AND l.tx = j.tx AND l.seq > j.seq)";
/** What came and went is no change, and neither is what ends up as it was. */
export const isChange = ({ before, after }: { before: Data | null; after: Data | null }) => (before && after ? differing(before, after).length > 0 : Boolean(before || after));
/** One change for each record, from a list that can have several of it, the oldest first. */
export const netOf = (list: Entry[]): Entry[] => {
  const found = new Map<string, Entry>();
  for (const e of list) {
    const first = found.get(`${e.collection}/${e.record}`);
    found.set(`${e.collection}/${e.record}`, first ? { ...e, version: first.version, before: first.before } : e);
  }
  return [...found.values()].filter(isChange);
};
/** The changes of a transaction. */
export const changesOf = (tx: Tx) => [...tx.entries.values()].filter(isChange);

/** Ends a transaction that was only to look. */
export class Undone extends Error {}

/** A change as one reader sees it. */
export interface Glimpse { before: Data | null; after: Data | null; changed: string[]; /** Something else changed too, which this reader may not read. */ partly: boolean; title: string; reason: string | null }
