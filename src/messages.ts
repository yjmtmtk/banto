import { duration } from "./time.ts";

/**
 * Everything a person can read on the pages and in a confirmation shown inside a conversation.
 * English is the base; a missing entry in another language falls back to it.
 * Labels written by the shop (fields, actions, rules) are shown as they are.
 */
const en = {
  quote: "“{v}”",
  comma: ", ",
  none: "none",
  yes: "Yes",
  no: "No",

  // What will change
  create: "Create {what}",
  update: "Change {what}",
  delete: "Delete {what}",
  add: "Add {what}",
  change: "Change {what}",
  remove: "Remove {what}",
  record: "{collection} {title}",
  actionOn: "{action}: {title}",
  /** Used when the action's own label already starts with the name of the collection. */
  actionOnNamed: "{action}: {title}",
  several: "{action} ({n} records)",
  whole: "Value",
  others: "{n} other changes that can be undone",
  stamps: "Also records the current time: {fields}",
  fromTo: "{label}: {before} → {after}",
  is: "{label}: {value}",
  allow: "allowed",
  deny: "not allowed",
  askPerson: "ask a person",
  if_when: "when {c}",
  if_and: ", and ",
  if_or: ", or ",
  if_eq: "{a} is {b}",
  if_ne: "{a} is not {b}",
  if_gt: "{a} is more than {b}",
  if_ge: "{a} is {b} or more",
  if_lt: "{a} is less than {b}",
  if_le: "{a} is {b} or less",
  if_in: "{a} is one of {b}",
  if_empty: "{a} is empty",
  if_filled: "{a} is not empty",
  if_before: "{a} before the change",
  always: "every time",
  asWritten: "In the settings: {code}",

  // Operations
  op_create: "Create records",
  op_update: "Change a record",
  op_delete: "Delete a record",
  op_undo: "Undo a transaction",
  op_purge: "Erase for good",
  op_apply: "Change how the shop works",
  op_save_member: "Save a member",
  op_invite: "Invite a person",
  op_issue_key: "Create a key",
  op_revoke_key: "Stop a key",
  member: "Member",
  memberName: "Name",
  role: "Role",
  kind: "Kind",
  agent: "AI or program",
  person: "Person",
  state: "State",
  disabled: "will be disabled",
  invited: "Who is invited",
  invitedNote: "Once approved, this page shows a link to pass on to them.",
  newKey: "New key",
  keyFor: "For",
  newKeyNote: "Once approved, this page shows the key, once.",
  oldKey: "Key that will stop working",
  key: "Key",
  purged: "Will be erased for good",
  purgedNote: "The history goes with it. This cannot be undone.",
  content: "Content",

  // Parts of the blueprint
  part_collections: "Collection",
  part_actions: "Action",
  part_roles: "Role",
  part_hooks: "Outgoing notification",
  part_jobs: "Scheduled job",
  part_plugins: "Plugin",
  part_agentLimit: "How much an AI may write",
  part_session: "How long you can answer in the conversation",
  part_sessionMax: "How long one Face ID check can last",
  part: "{kind} {label} ({name})",
  term_ask: "When to ask a person",
  term_faceId: "Check the device every time",
  term_label: "Label",
  term_description: "Description",
  term_url: "Sent to",
  term_on: "Trigger",
  term_when: "Condition",
  term_limit: "Limit",
  term_approve: "May approve",
  term_journal: "See the journal",
  term_undo: "Undo",
  term_upload: "Upload files",

  // A confirmation inside the conversation
  aiSays: "The AI says: {reason}",
  runsAtOnce: "It runs as soon as you accept.",
  openPage: "{title}. Check it on the page and confirm with Face ID or your fingerprint.",
  openPageSession: "{title}. Confirm once with Face ID; for the next {time} you can answer right here. The page shows the details.",

  // The confirmation page
  confirmTitle: "Confirm",
  loading: "Loading…",
  from: "{name}, {time}",
  fromAi: "{name} (AI), {time}",
  approve: "Approve",
  decline: "Decline",
  note: "Add a note (optional)",
  hidden: "There is more here than the one who asked is allowed to see.",
  reveal: "Confirm it’s you and show everything",
  willProve: "Either button asks for Face ID, your fingerprint or your passcode.",
  willOpen: "After you approve, you can answer this AI in the conversation for {time}.",
  done_approved: "Approved and done",
  done_declined: "Declined. Nothing changed",
  done_failed: "This could not be done. Nothing changed",
  close: "You can close this page.",
  registerFirst: "This device isn’t registered yet.",
  register: "Register this device",
  notProven: "We couldn’t confirm it’s you. If you haven’t registered this device yet, do that first.",
  secretLink: "Give this link only to the person it is for. It works once, within 3 days.",
  secretKey: "This is the only time you can see this key.",
  copy: "Copy",
  copied: "Copied",
  cannotOpen: "This page can’t be opened",

  // Registering a device
  joinTitle: "Register this device",
  joinKey: "Enter the owner’s key. You only do this once. Then your device asks for Face ID or your fingerprint.",
  joinKeyLabel: "Key",
  joinFor: "Register a device for {name}",
  joinNotYet: "You’re not done yet. Press the button and your device asks for Face ID or your fingerprint.",
  joinButton: "Register with Face ID or fingerprint",
  joinNoSensor: "Face ID or a fingerprint isn’t set up on this device. Turn it on in the device settings first.",
  joinNoBrowser: "This browser can’t use Face ID or a fingerprint.",
  joinBlocked: "The browser didn’t show the Face ID or fingerprint check.",
  joinElsewhere: "Pages opened inside another app sometimes can’t. Copy the link and open it in Safari or Chrome.",
  copyLink: "Copy the link",
  joinRetry: "You’re not registered yet. Press the button to try again.",
  joinFailed: "This device could not be registered.",
  joined: "This device is ready",
  joinedNote: "You won’t normally be asked for Face ID. It is only for connecting an AI, and when an AI sends you a page to confirm.",
  tryIt: "Try Face ID",
  tryOk: "It works.",
  joinNext: "Next, connect your AI",
  joinNextNote: "Add this address as a connector in claude.ai or another AI app.",

  // Connecting an AI
  connectTitle: "Connect an AI",
  connectAsk: "{app} wants to connect to {shop}.",
  connectBack: "Returns to: {host}",
  connectRole: "It can do only what your role allows.",
  connectNoApprove: "It can’t approve its own requests.",
  connectSession: "If you connect with Face ID or a fingerprint, you can answer confirmations in the conversation for {time}.",
  connectDays: "The connection ends after {days}. You can stop it at any time.",
  connectProve: "Confirm it’s you and connect",
  connectKey: "Connect with a key",
  connectKeyLabel: "Your key",
  connectFailed: "We couldn’t confirm it’s you. Please try again.",
  connectBad: "Can’t connect",
  connectUnknown: "This app isn’t registered, or its return address doesn’t match. Start the connection again from the app.",
  connectMethod: "The app’s connection method (PKCE S256) doesn’t match.",

  // Problems a person can meet on these pages
  error_expired: "Too much time has passed. Please try again.",
  error_used: "This check has already been used. Please try again.",
  error_unproven: "We couldn’t confirm it’s you.",
  error_unregistered: "This device isn’t registered yet.",
  error_notYours: "This isn’t yours to decide.",
  error_noAsk: "This request can’t be found.",
  error_decided: "This has already been decided.",
  error_changed: "The data changed after this was asked, so the result would differ from what you approved. Nothing changed.",
  error_failed: "This could not be done: {reason}",
  error_badKey: "This key can’t be used. Check that it is right and hasn’t expired.",
  error_joinPerson: "Only a person’s key or an invitation can register a device.",
  error_joinedAlready: "This device is already registered.",
  error_device: "This kind of device isn’t supported yet.",
};

export type Messages = typeof en;
/** One language: what is missing is shown in English. */
export type Language = Partial<Messages>;

const ja: Messages = {
  quote: "「{v}」",
  comma: "、",
  none: "なし",
  yes: "はい",
  no: "いいえ",

  create: "{what}を作る",
  update: "{what}を変える",
  delete: "{what}を消す",
  add: "{what}を足す",
  change: "{what}を変える",
  remove: "{what}を消す",
  record: "{collection}{title}",
  actionOn: "{title}：{action}",
  actionOnNamed: "{title}の{action}",
  several: "{action}（{n} 件）",
  whole: "値",
  others: "ほかに、元に戻せる変更が {n} 件",
  stamps: "いまの時刻も記録します: {fields}",
  fromTo: "{label}: {before}から{after}に",
  is: "{label}: {value}",
  allow: "許す",
  deny: "許さない",
  askPerson: "人に聞く",
  if_when: "{c}とき",
  if_and: "、かつ、",
  if_or: "、または、",
  if_eq: "{a}が{b}である",
  if_ne: "{a}が{b}でない",
  if_gt: "{a}が{b}を超える",
  if_ge: "{a}が{b}以上である",
  if_lt: "{a}が{b}未満である",
  if_le: "{a}が{b}以下である",
  if_in: "{a}が{b}のどれかである",
  if_empty: "{a}が空である",
  if_filled: "{a}が空でない",
  if_before: "変える前の{a}",
  always: "毎回",
  asWritten: "設定の書き方: {code}",

  op_create: "記録を作る",
  op_update: "記録を変える",
  op_delete: "記録を消す",
  op_undo: "取引を元に戻す",
  op_purge: "完全に消す",
  op_apply: "店の設定を変える",
  op_save_member: "メンバーを登録する",
  op_invite: "人を招く",
  op_issue_key: "鍵を作る",
  op_revoke_key: "鍵を止める",
  member: "メンバー",
  memberName: "名前",
  role: "役割",
  kind: "種類",
  agent: "AI・プログラム",
  person: "人",
  state: "状態",
  disabled: "停止する",
  invited: "招く人",
  invitedNote: "認めると、その人に渡すリンクが、このページに出ます。",
  newKey: "新しい鍵",
  keyFor: "誰の鍵",
  newKeyNote: "認めると、鍵がこのページに 1 度だけ出ます。",
  oldKey: "使えなくする鍵",
  key: "鍵",
  purged: "完全に消すもの",
  purgedNote: "帳簿の中身も含めて消します。元には戻せません。",
  content: "内容",

  part_collections: "台帳",
  part_actions: "操作",
  part_roles: "役割",
  part_hooks: "外への通知",
  part_jobs: "定期実行",
  part_plugins: "部品",
  part_agentLimit: "AI の書き込みの上限",
  part_session: "会話の中で答えられる時間",
  part_sessionMax: "1 度の Face ID が効く、いちばん長い時間",
  part: "{kind}{label}（{name}）",
  term_ask: "人に確かめる条件",
  term_faceId: "毎回、端末で確かめる",
  term_label: "表示名",
  term_description: "説明",
  term_url: "送り先",
  term_on: "きっかけ",
  term_when: "条件",
  term_limit: "回数の上限",
  term_approve: "認められる伺い",
  term_journal: "帳簿を見る",
  term_undo: "取り消す",
  term_upload: "ファイルを送る",

  aiSays: "AI の説明: {reason}",
  runsAtOnce: "認めると、すぐに実行します。",
  openPage: "{title}。ページで内容を見て、Face ID や指紋で決めてください。",
  openPageSession: "{title}。Face ID で 1 度確かめると、このあと {time}は会話の中で答えられます。内容は、開いたページに出ます。",

  confirmTitle: "確認",
  loading: "読み込んでいます…",
  from: "{name} から、{time}",
  fromAi: "{name}（AI）から、{time}",
  approve: "認める",
  decline: "断る",
  note: "ひとこと（任意）",
  hidden: "ほかに、頼んだ側には見せていない内容があります。",
  reveal: "本人の確認をして、すべて見る",
  willProve: "どちらを押しても、Face ID や指紋、パスコードで本人を確かめます。",
  willOpen: "認めると、この AI の確認には、このあと {time}、会話の中で答えられます。",
  done_approved: "認めました。実行済みです",
  done_declined: "断りました。何も変えていません",
  done_failed: "実行できませんでした。何も変えていません",
  close: "このページは閉じてかまいません。",
  registerFirst: "この端末は、まだ登録されていません。",
  register: "この端末を登録する",
  notProven: "本人の確認ができませんでした。この端末をまだ登録していなければ、先に登録してください。",
  secretLink: "このリンクを、本人にだけ渡してください。3 日のうちに 1 度だけ使えます。",
  secretKey: "この鍵が見えるのは、いまだけです。",
  copy: "コピーする",
  copied: "コピーしました",
  cannotOpen: "開けません",

  joinTitle: "この端末を登録する",
  joinKey: "持ち主の鍵を入れてください。1 度だけです。続けて、Face ID や指紋の確認が出ます。",
  joinKeyLabel: "鍵",
  joinFor: "{name} さんの端末を登録する",
  joinNotYet: "まだ登録は終わっていません。下のボタンを押すと、Face ID や指紋の確認が出ます。",
  joinButton: "Face ID や指紋で登録する",
  joinNoSensor: "この端末では、Face ID や指紋が見つかりません。設定で入れると使えます。",
  joinNoBrowser: "このブラウザでは、Face ID や指紋を使えません。",
  joinBlocked: "Face ID や指紋の確認を出せませんでした。",
  joinElsewhere: "アプリの中で開いたページでは、使えないことがあります。リンクをコピーして、Safari か Chrome で開き直してください。",
  copyLink: "リンクをコピー",
  joinRetry: "登録は、まだ終わっていません。もう一度押すと、やり直せます。",
  joinFailed: "登録できませんでした。",
  joined: "登録できました。この端末の準備は終わりです",
  joinedNote: "Face ID や指紋は、ふだんは出ません。出るのは、AI をつなぐときと、AI が出した確認のページで答えるときだけです。",
  tryIt: "Face ID を試す",
  tryOk: "使えています。",
  joinNext: "次は、AI をつなぐ",
  joinNextNote: "claude.ai などのコネクタに、この URL を追加します。",

  connectTitle: "AI をつなぐ",
  connectAsk: "{app} が {shop} につなごうとしています。",
  connectBack: "戻り先: {host}",
  connectRole: "できることは、あなたの役割の範囲までです。",
  connectNoApprove: "つないだ AI が、自分の頼みを認めることはできません。",
  connectSession: "本人の確認をしてつなぐと、{time}は、確認に会話の中で答えられます。",
  connectDays: "接続は {days}で切れます。いつでも止められます。",
  connectProve: "本人の確認をして、つなぐ",
  connectKey: "鍵でつなぐ",
  connectKeyLabel: "あなたの鍵",
  connectFailed: "本人だと確かめられませんでした。もう一度お試しください。",
  connectBad: "つなげません",
  connectUnknown: "このアプリは、まだ登録されていないか、戻り先が登録と違います。アプリの側で、接続をやり直してください。",
  connectMethod: "アプリの接続の方式（PKCE S256）が合いません。",

  error_expired: "時間が経ったため、もう一度やり直してください。",
  error_used: "この確認は、もう使われています。もう一度やり直してください。",
  error_unproven: "本人の確認ができませんでした。",
  error_unregistered: "この端末は、まだ登録されていません。",
  error_notYours: "この伺いは、あなたには決められません。",
  error_noAsk: "この伺いは見つかりません。",
  error_decided: "この伺いは、もう決まっています。",
  error_changed: "頼まれた後にデータが変わり、認めた内容と違う結果になります。何も変えていません。",
  error_failed: "実行できませんでした: {reason}",
  error_badKey: "この鍵は使えません。鍵が正しいか、期限が切れていないかを確かめてください。",
  error_joinPerson: "端末を登録できるのは、人の鍵か招待だけです。",
  error_joinedAlready: "この端末は、もう登録されています。",
  error_device: "この端末の種類には、まだ対応していません。",
};

export const LANGUAGES: Readonly<Record<string, Language>> = { en, ja };

export interface Voice {
  /** The language of the words, such as "ja". */
  lang: string;
  /** The full tag the person asked for, used for dates and numbers, such as "en-GB". */
  locale: string;
  t: (key: keyof Messages, values?: Record<string, string | number>) => string;
  all: Messages;
}

/** Picks the first language on the person's list that we have. The list is an Accept-Language header. */
export function voice(accept: string | null | undefined, more: Readonly<Record<string, Language>> = {}): Voice {
  const have = { ...LANGUAGES, ...more };
  const wanted = (accept ?? "").split(",").map((part) => {
    const [tag = "", q] = part.trim().split(/\s*;\s*q=/);
    return { tag, q: q === undefined ? 1 : Number(q) || 0 };
  }).filter((w) => /^[a-z]{2,8}(-[a-z0-9]{1,8})*$/i.test(w.tag) && w.q > 0).sort((a, b) => b.q - a.q);
  for (const { tag } of wanted) {
    const lang = [tag.toLowerCase(), tag.split("-")[0]!.toLowerCase()].find((l) => Object.hasOwn(have, l));
    if (lang) return speak(lang, tag, have[lang]!);
  }
  return speak("en", "en-US", have.en!);
}

function speak(lang: string, tag: string, words: Language): Voice {
  const all = { ...en, ...words };
  let locale = lang;
  try {
    locale = Intl.getCanonicalLocales(tag)[0] ?? lang;
  } catch {
    // An unknown tag still gets the words; dates and numbers use the plain language.
  }
  return { lang, locale, all, t: (key, values = {}) => fill(all[key], values) };
}

export const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : whole));

/** "8h" as "8 hours" or "8 時間". */
export function lasting(text: string, { locale }: Voice): string {
  const ms = duration(text) ?? 0;
  const [size, unit] = ms % 86_400_000 === 0 ? [86_400_000, "day"] : ms % 3_600_000 === 0 ? [3_600_000, "hour"] : [60_000, "minute"];
  return new Intl.NumberFormat(locale, { style: "unit", unit: unit as string, unitDisplay: "long" }).format(ms / (size as number));
}
