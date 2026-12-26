type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type Data = Record<string, unknown>;

interface FieldBase {
  label?: string;
  description?: string;
  required?: boolean;
  /** A value, or an expression that starts with "=". */
  default?: Json;
  unique?: boolean;
  /** create and update cannot change it. Only actions can. */
  locked?: boolean;
}
export type Field = FieldBase &
  (
    | { type: "text" | "markdown"; maxLength?: number; pattern?: string }
    | { type: "number"; integer?: boolean; min?: number; max?: number }
    | { type: "boolean" | "date" | "datetime" | "json" }
    | { type: "member"; multiple?: boolean }
    | { type: "select"; options: string[]; labels?: Record<string, string>; multiple?: boolean }
    | {
        type: "ref";
        to: string;
        multiple?: boolean;
        /** It is found by itself: the record of "to" this holds for. Nobody writes it. */
        match?: string;
        /** Which one to take where several match. */
        sort?: string;
        /** What does not exist yet is made, with the fields that match compares. */
        make?: boolean;
      }
    | { type: "file"; accept?: string[]; multiple?: boolean }
    | { type: "list"; fields: Record<string, Field> }
    | { type: "formula"; expr: string }
    | {
        type: "rollup";
        from: string;
        via: string;
        op: "count" | "sum" | "min" | "max";
        field?: string;
        where?: string;
      }
  );

export interface Check {
  check: string;
  message: string;
}
export interface Collection {
  /** true keeps an index for search. Collections with a markdown field have one anyway. */
  search?: boolean;
  /** Texts by which a new record may be one that exists already, such as ["name", "phone"]. Whoever writes one that looks the same hears of it. */
  similar?: string[];
  /** Overrides keepFiles of the workspace for files used here. */
  keepFiles?: string;
  label?: string;
  description?: string;
  fields: Record<string, Field>;
  rules?: Check[];
  /** Fields that together may not repeat, or the same with a condition and words of its own. */
  unique?: (string[] | Unique)[];
  /** Two records with the same values in by may not take the same time. */
  noOverlap?: NoOverlap[];
  /** What is settled, such as a bill that was sent. It and what belongs to it stay as they are. */
  lock?: Lock;
  sort?: string;
  /** The field a record goes by where it is named: a text, or a reference whose name it takes. */
  title?: string;
  /** Fields to find by, then the order to find them in, such as ["group", "-price"], for lists that would otherwise read much. */
  index?: string[][];
  /** There is exactly one record, such as the opening hours. Its id may be left out. */
  single?: boolean;
  /** When a person must approve. Applies to every way of writing, and to everyone, banto included, except people who may approve it themselves. */
  ask?: Partial<Record<"create" | "update" | "delete", true | string>>;
  /** true asks for the person's device at every confirmation. */
  /** Who alone may approve, besides the owner. As on an action. */
  approver?: string;
  faceId?: boolean;
  /** Writes down who read which records, each once a day, and can stop somebody who reads too many. */
  reads?: true | ReadLimits;
  /** What goes for good by itself once its time is up, out of the journal and the archive too. */
  erase?: Erase;
}
export interface Erase {
  /** A condition on the record, such as leftOn < add(today(), -60, 'months'). */
  when?: string;
  /** How long it has to hold before anything goes, such as "7d". Until then, whoever makes it untrue again keeps the record. */
  wait?: string;
  /** Only these fields go, and the record stays. */
  fields?: string[];
  /** What takes the place of what was there, for some of them. The others are empty afterwards. */
  instead?: Record<string, unknown>;
  /** Records that were deleted go this long after. */
  deleted?: string;
}
export interface ReadLimits {
  /** How many different records one member may read a day. One number for everybody, or by role, where "*" is every other one. Never for the owner in person. */
  limit?: number | Record<string, number>;
  /** From this many a day on, the event read_much is heard. */
  tell?: number;
  /** How long it is kept, such as "365d". */
  keep?: string;
}
export interface Lock {
  /** A condition on stored fields of the record. As soon as it is true, the record is closed. */
  when: string;
  /** References by which other records belong to it, such as "orders.bill". They are closed with it. */
  with?: string[];
  /** Fields of the record that go on changing. */
  except?: string[];
  message?: string;
}
export interface Unique {
  fields: string[];
  where?: string;
  message?: string;
}
export interface NoOverlap {
  by?: string[];
  from: string;
  to: string;
  where?: string;
  message: string;
  /** How many fit at the same time: a number, or an expression on the fields in by. One unless set. */
  max?: number | string;
  /** The field that says how many a record takes. One unless set. */
  amount?: string;
  /** A collection of times when nothing is open, such as holidays. Its fields of the same names as in by say for whom; empty means for all. */
  closed?: { in: string; from: string; to?: string; message?: string };
}
export interface Step {
  if?: string;
  /** A list or days to repeat over, or the records that match. */
  each?: string | { from: string; where?: string; sort?: string };
  set?: Data;
  create?: string;
  /** Creates nothing when a record of that collection matches, and goes on with the first that does. */
  unless?: string;
  as?: string;
  /** Looks up a record, which later steps and answer use by the name in as. With message, refuses when there is none. */
  find?: string;
  /** Which one find takes when several match. Without it, the order of the collection. */
  sort?: string;
  message?: string;
  update?: string;
  delete?: string | true;
  where?: string;
  /** Sends a notice to the phone of a member, or of everyone with a role. */
  tell?: string;
  title?: string;
  text?: string;
  list?: { from: string; where: string; line: string; sort?: string };
  /** The same value never tells the same person twice. */
  once?: string;
  /** Leaves the text out of the lock screen. The page behind the notice shows it after a device check. */
  hidden?: boolean;
}
export interface Action {
  label?: string;
  description?: string;
  on?: string;
  input?: Record<string, Field>;
  require?: Check[];
  /** When a person must approve. Applies to everyone, banto included, except people who may approve it themselves. */
  ask?: true | string;
  /** Who alone may approve, besides the owner: the id of a member, a role, or an expression that gives one of them. */
  approver?: string;
  /** true asks for the person's device at every confirmation. */
  faceId?: boolean;
  steps: Step[];
  /** What whoever runs it hears back, computed after the steps with the blueprint's rights. */
  answer?: Data;
}
export interface Grant {
  where?: string;
  fields?: string[];
  ask?: true | string;
}
/** As it is written. "*" stands for every field, also those that come later. Without fields, true stands for those there are now. See writtenOut(). */
export type Permission = boolean | "ask" | "*" | (Omit<Grant, "fields"> & { fields?: string[] | "*" });
export type Verb = "read" | "create" | "update" | "delete";
export interface Role {
  label?: string;
  description?: string;
  can?: Record<string, boolean | "read" | "*" | (Partial<Record<Verb, Permission>> & { free?: boolean })>;
  run?: Record<string, Permission>;
  approve?: boolean | string[];
  journal?: boolean;
  undo?: boolean;
  /** May send files. A size such as "50mb" is the largest file they may send. */
  upload?: boolean | string;
  limit?: string;
  /** Whom they could share shortcuts with, which there were until 0.35.0. It does nothing. */
  shortcuts?: boolean | string[];
}
interface Hook {
  on: string | string[];
  when?: string;
  url: string;
  body?: Json;
}
/** What runs by itself runs one action. */
export interface Trigger {
  run: string;
  /** The input of the action. A text that begins with = is an expression. */
  input?: Data;
}
/** At times. Either every (an interval) or at (times of day, in the time zone of the workspace). */
export interface Job extends Trigger {
  every?: string;
  at?: string | string[];
  days?: string | string[];
  where?: string;
  /** Times that passed while Obanto was not running: once for all of them, each of them, or not when later than this, such as 2h. */
  missed?: string;
}
/** When something happens in the workspace: a record changes, which is part of the same change, or an event of events.ts. */
export interface When extends Trigger {
  on: string | string[];
  if?: string;
  /** The record the action runs on, when it is not the one that changed. */
  id?: string;
  /** With ask.wait: how long a request has waited by then. */
  after?: string;
}
/** When another service sends something to /inbox/<name>. */
export interface Inbox extends Trigger {
  /** Whose way of signing, or a description of it. */
  verify: string | Signature;
  secret: string;
  if?: string;
  /** A list in what was sent. The action then runs for each of its items. */
  each?: string;
  /** What two copies of one notice have in common. Known by itself for the services in verify. */
  once?: string;
  id?: string;
}
/** How a service proves that a notice comes from it. */
export interface Signature {
  header: string;
  algorithm?: "sha256" | "sha1" | "sha512";
  encoding?: "hex" | "base64";
  prefix?: string;
  /** What is signed, such as {timestamp}.{body}. The body alone unless set. */
  signed?: string;
  timestamp?: string;
  /** The header with the id of the notice. */
  id?: string;
  /** The header holds the secret itself. For services that cannot sign. */
  token?: boolean;
}
/** One JSON for the whole workspace: the shape of the data, the rules, the actions, and who may do what. */
export interface Blueprint {
  name: string;
  description?: string;
  timezone?: string;
  /** How often one AI or program may write. A limit on the role goes first. */
  agentLimit?: string;
  /** How long confirmations can be answered in the conversation after the device check, counted from the person's last answer. 8h unless set; 0m means the device every time. */
  session?: string;
  /** It ends this long after the device check, however often the person answers. 24h unless set. */
  sessionMax?: string;
  /** How long a file stays after its last use ends, such as "90d", or "forever". */
  keepFiles?: string;
  /** What is old and moves out of the database into files. */
  archive?: { /** How long rows of the journal stay in it, such as "365d". */ journal?: string; /** Records that are done with, by collection: when holds, and nobody has changed them for as long as after says. */ records?: Record<string, { after: string; when?: string }> };
  collections: Record<string, Collection>;
  actions?: Record<string, Action>;
  roles?: Record<string, Role>;
  hooks?: Record<string, Hook>;
  jobs?: Record<string, Job>;
  when?: Record<string, When>;
  inbox?: Record<string, Inbox>;
  /** Apps made elsewhere that members sign in to with this workspace. */
  apps?: Record<string, App>;
  /** Settings of plugins, which there were until 0.34.0. They do nothing. */
  plugins?: Record<string, Data>;
}

/** An app made elsewhere. Whoever opens it proves here who they are, and the app hears it by OpenID Connect. */
export interface App {
  label?: string;
  description?: string;
  /** Where people go back to once they have signed in. Nothing is ever sent anywhere else. */
  returns: string[];
  /** Who may sign in, besides the owner. Every member unless set. */
  roles?: string[];
  /** It may also read and write here, with the rights of whoever signed in. Without it, it only hears who that is. */
  work?: boolean;
  /** How long one sign-in lasts, such as "8h". A day unless set. */
  stay?: string;
}

/** agent is an AI or a program, public a visitor without a key, system a scheduled job. */
export type Kind = "person" | "agent" | "public" | "system";
export interface Actor {
  /** What the questions of one request without a key took so far, as estimated. A page may ask many. */
  visit?: { seconds: number };
  id: string;
  name: string;
  /** The first of their roles. */
  role: string;
  /** All of them, that one first, where there are several. Ask rolesOf(). */
  roles?: string[];
  kind: Kind;
  /** What public writes are counted by, such as the IP address. */
  origin?: string;
  /** Accept-Language of a visitor of a site. Members and programs get English. */
  lang?: string;
  /** An app made elsewhere does this for them. It works with records, and never touches the blueprint, people or keys. */
  outside?: true;
  /** Which connection it came from. A device check only counts for this one. */
  connection?: string;
  /** The app behind an AI, such as "Codex", as the app itself says. For people to tell AIs apart, never for permissions. */
  app?: string;
  /** One conversation or app on the connection. Two AIs with the same key still count as two. */
  work?: string;
}

export interface Row {
  id: string;
  version: number;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  deletedAt: string | null;
  data: Data;
}
export const SYSTEM_FIELDS = {
  id: "id",
  version: "version",
  createdAt: "created_at",
  createdBy: "created_by",
  updatedAt: "updated_at",
  updatedBy: "updated_by",
} as const;
type SystemField = keyof typeof SYSTEM_FIELDS;
export const isSystemField = (name: string): name is SystemField =>
  Object.hasOwn(SYSTEM_FIELDS, name);
export const isComputed = (field: Field) => field.type === "formula" || field.type === "rollup";
/** A reference that finds its record by itself. It is stored like any other, but nobody writes it. */
export const isFound = (field: Field | undefined): field is Field & { type: "ref"; match: string } => field?.type === "ref" && field.match !== undefined;
/** Whether someone may write it at all, as far as the field itself goes. */
export const isOpen = (field: Field) => !isComputed(field) && !isFound(field) && !field.locked;
