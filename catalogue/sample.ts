/**
 * The workspace that the catalogue of displays shows: a bakery with a few rooms to let, on one day that never changes. Nobody and nothing in it is real,
 * but for the ground of the map. In two languages, with the same numbers.
 */
import type { Blueprint, Data } from "../src/types.ts";

export type Lang = "en" | "ja";
/** What is written in both languages. */
export type Both = readonly [en: string, ja: string];
/** The moment at which all of it was looked at: a Friday morning in Japan. */
export const NOW = "2026-12-25T01:20:00.000Z";
export const ZONE = "Asia/Tokyo";
const DAY = 86_400_000;
const TODAY = Date.parse("2026-12-25");
const day = (n: number) => new Date(TODAY + n * DAY).toISOString().slice(0, 10);
const two = (n: number) => String(n).padStart(2, "0");

/** Every field says its label twice. What stands behind it is what the type needs. */
type Told = readonly [type: string, en: string, ja: string, more?: Data];
const choice = (en: string, ja: string, options: Record<string, Both>): Told => ["select", en, ja, { options }];
const link = (to: string, en: string, ja: string, more: Data = {}): Told => ["ref", en, ja, { to, ...more }];
const COLLECTIONS: Record<string, { label: Both; title?: string; fields: Record<string, Told> }> = {
  shops: { label: ["Shops", "店"], fields: { name: ["text", "Shop", "店"] } },
  customers: { label: ["Customers", "お客様"], fields: { name: ["text", "Name", "名前"], joined: ["date", "First visit", "初めて来た日"], pref: ["text", "Prefecture", "都道府県"], phone: ["text", "Phone", "電話"], mail: ["text", "Mail", "メール"] } },
  goods: {
    label: ["Goods", "商品"],
    fields: {
      name: ["text", "Name", "商品"], group: choice("Kind", "分類", { bread: ["Bread", "パン"], cake: ["Sweets", "菓子"], drink: ["Drinks", "飲み物"], goods: ["Other goods", "雑貨"] }), price: ["number", "Price (JPY)", "値段（円）"],
      stock: ["number", "In stock", "在庫"], least: ["number", "Least", "最低"], most: ["number", "Full", "満杯"], code: ["text", "Code", "番号"], photo: ["file", "Photo", "写真"], text: ["text", "About it", "説明"], weight: ["number", "Weight (g)", "重さ（g）"],
      allergy: ["text", "Allergens", "アレルギー"], days: ["number", "Keeps for (days)", "日持ち（日）"],
    },
  },
  sales: {
    label: ["Sales", "売上"],
    fields: { at: ["datetime", "Time", "日時"], shop: link("shops", "Shop", "店"), good: link("goods", "Item", "商品"), customer: link("customers", "Customer", "お客様"), amount: ["number", "Amount (JPY)", "金額（円）"], qty: ["number", "Quantity", "数"], how: choice("Paid by", "支払い", { cash: ["Cash", "現金"], card: ["Card", "カード"], qr: ["QR code", "QR決済"] }) },
  },
  plans: { label: ["Budget", "予算"], fields: { shop: link("shops", "Shop", "店"), month: ["text", "Month", "月"], plan: ["number", "Budget", "予算"], actual: ["number", "Actual", "実績"], last: ["number", "Last year", "前年"] } },
  answers: {
    label: ["Survey", "アンケート"],
    fields: {
      question: choice("Question", "質問", { taste: ["Taste", "味"], price: ["Price", "値段"], staff: ["Service", "接客"], room: ["The shop", "店の雰囲気"], wait: ["Waiting time", "待ち時間"] }),
      answer: choice("Answer", "答え", { a: ["Very bad", "とても不満"], b: ["Bad", "不満"], c: ["Neither", "どちらでもない"], d: ["Good", "満足"], e: ["Very good", "とても満足"] }), sex: choice("Sex", "性別", { m: ["Men", "男性"], f: ["Women", "女性"] }),
      age: choice("Age group", "年代", Object.fromEntries([10, 20, 30, 40, 50, 60, 70].map((n) => [n, n === 70 ? ["70 and over", "70代以上"] : [`${n}s`, `${n}代`]]))), year: ["number", "Age", "年齢"], spent: ["number", "Spent (JPY)", "使った額（円）"], stay: ["number", "Stayed (minutes)", "滞在（分）"],
    },
  },
  deals: {
    label: ["Inquiries", "商談"],
    fields: { name: ["text", "Subject", "件名"], state: choice("Step", "段階", { lead: ["Asked", "問い合わせ"], talk: ["Talking", "打ち合わせ"], offer: ["Offer made", "見積もり"], win: ["Won", "契約"], lost: ["Lost", "失注"] }), amount: ["number", "Expected (JPY)", "見込み（円）"], who: link("staff", "In charge", "担当"), from: choice("Came through", "きっかけ", { web: ["Website", "ウェブ"], shop: ["Shop", "店頭"], friend: ["A friend", "紹介"], fair: ["A fair", "催し"] }) },
  },
  staff: { label: ["Staff", "スタッフ"], fields: { name: ["text", "Name", "名前"], role: ["text", "Role", "役目"], boss: link("staff", "Reports to", "上司"), phone: ["text", "Phone", "電話"], mail: ["text", "Mail", "メール"], team: choice("Team", "部署", { office: ["Office", "本部"], make: ["Bakery", "製造"], sell: ["Shops", "販売"] }), face: ["file", "Photo", "写真"] } },
  shifts: { label: ["Shifts", "勤務"], fields: { staff: link("staff", "Who", "スタッフ"), day: ["date", "Day", "日"], kind: choice("Shift", "種類", { early: ["Early", "早番"], late: ["Late", "遅番"], off: ["Off", "休み"], leave: ["Leave", "有休"] }) } },
  books: { label: ["Bookings", "予約"], title: "guest", fields: { guest: ["text", "Guest", "お客様"], from: ["datetime", "From", "始まり"], to: ["datetime", "To", "終わり"], room: link("rooms", "Room", "部屋"), kind: choice("For", "目的", { meet: ["Meeting", "会議"], class: ["Class", "教室"], party: ["Party", "催し"] }) } },
  rooms: { label: ["Rooms", "部屋"], fields: { name: ["text", "Room", "部屋"] } },
  seats: { label: ["Seats", "席"], fields: { name: ["text", "Seat", "席"], row: ["number", "Row", "列"], column: ["number", "Place", "番"], floor: ["text", "Floor", "階"], state: choice("State", "状態", { free: ["Free", "空き"], held: ["Reserved", "予約"], taken: ["Taken", "使用中"], broken: ["Out of use", "使えない"] }) } },
  lessons: {
    label: ["Timetable", "時間割"], title: "subject",
    fields: { subject: ["text", "Class", "科目"], weekday: ["number", "Weekday", "曜日"], period: choice("Hour", "時限", Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, [`Hour ${n}`, `${n}時限`]]))), teacher: link("staff", "Teacher", "先生"), kind: choice("Kind", "種類", { bread: ["Bread", "パン"], cake: ["Sweets", "菓子"], shop: ["Running a shop", "店の仕事"] }) },
  },
  parts: { label: ["Parts", "部品"], fields: { name: ["text", "Part", "部品"], parent: link("parts", "Part of", "入る先"), cost: ["number", "Cost (JPY)", "原価（円）"] } },
  ideas: { label: ["Ideas", "考え"], fields: { name: ["text", "Idea", "考え"], parent: link("ideas", "Comes from", "元") } },
  tasks: {
    label: ["Tasks", "作業"],
    fields: { name: ["text", "Task", "作業"], state: choice("State", "状態", { todo: ["To do", "これから"], doing: ["Doing", "進行中"], done: ["Done", "完了"] }), who: link("staff", "Who", "担当"), due: ["date", "Due", "期限"], ready: ["boolean", "Done", "済み"], place: choice("Where", "場所", { kitchen: ["Kitchen", "厨房"], hall: ["Café", "客席"], office: ["Office", "事務所"] }), after: link("tasks", "After", "前の作業", { multiple: true }) },
  },
  events: { label: ["Events", "行事"], fields: { name: ["text", "Event", "行事"], day: ["date", "From", "日"], end: ["date", "To", "終わり"], kind: choice("Kind", "種類", { fair: ["Fair", "催し"], rest: ["Closed", "休業"], meet: ["Meeting", "会合"] }), place: ["text", "Where", "場所"] } },
  rates: { label: ["Wheat price", "小麦の相場"], fields: { day: ["date", "Day", "日"], open: ["number", "Open", "始値"], high: ["number", "High", "高値"], low: ["number", "Low", "安値"], close: ["number", "Close", "終値"] } },
  temps: { label: ["Temperatures", "温度"], fields: { day: ["date", "Day", "日"], value: ["number", "Fridge (℃)", "冷蔵庫（℃）"] } },
  reviews: { label: ["Reviews", "口コミ"], fields: { text: ["text", "Said", "感想"], name: ["text", "Name", "名前"], stars: ["number", "Stars", "星"], day: ["date", "Day", "日"] } },
  faqs: { label: ["Questions", "よくある質問"], fields: { question: ["text", "Question", "質問"], answer: ["markdown", "Answer", "答え"], group: choice("About", "話題", { shop: ["The shops", "お店"], order: ["Orders", "注文"] }) } },
  works: { label: ["Works", "施工例"], fields: { name: ["text", "Work", "工事"], before: ["file", "Before", "前"], after: ["file", "After", "後"], place: ["text", "Where", "場所"], days: ["number", "Days", "日数"] } },
  invoices: { label: ["Invoices", "請求書"], title: "number", fields: { number: ["text", "Number", "番号"], customer: ["text", "To", "宛先"], day: ["date", "Date", "発行日"], due: ["date", "Due", "支払期限"], state: choice("State", "状態", { sent: ["Sent", "送付済み"], paid: ["Paid", "入金済み"] }), note: ["markdown", "Note", "備考"] } },
  lines: { label: ["Lines", "明細"], fields: { invoice: link("invoices", "Invoice", "請求書"), item: ["text", "Item", "品名"], qty: ["number", "Quantity", "数"], price: ["number", "Price (JPY)", "単価（円）"], amount: ["formula", "Amount (JPY)", "金額（円）", { expr: "qty * price" }] } },
  calls: { label: ["Calls", "電話"], fields: { customer: link("customers", "Customer", "お客様"), at: ["datetime", "Time", "時刻"], text: ["text", "About", "内容"] } },
  visits: { label: ["Visits", "来店"], fields: { customer: link("customers", "Customer", "お客様"), at: ["datetime", "Time", "時刻"], what: ["text", "For", "用件"], paid: ["number", "Paid (JPY)", "支払い（円）"] } },
  spots: { label: ["Places", "拠点"], fields: { name: ["text", "Place", "場所"], lat: ["number", "Latitude", "緯度"], lng: ["number", "Longitude", "経度"], kind: choice("Kind", "種類", { shop: ["Shop", "店"], drop: ["Delivery", "配達先"], stock: ["Store", "倉庫"] }), at: ["text", "Arrives", "着く時刻"] } },
  tickets: { label: ["Tickets", "入場券"], fields: { name: ["text", "Event", "催し"], guest: ["text", "Name", "お名前"], day: ["datetime", "Time", "日時"], seat: ["text", "Seat", "席"], code: ["text", "Code", "番号"], photo: ["file", "Photo", "写真"] } },
  states: { label: ["Orders from the USA", "米国からの注文"], fields: { state: ["text", "State", "州"], amount: ["number", "Amount (USD)", "金額（ドル）"] } },
};

export function blueprint(lang: Lang): Blueprint {
  const say = ([en, ja]: Both) => (lang === "ja" ? ja : en);
  const field = ([type, en, ja, more]: Told): Data => {
    const options = more?.options as Record<string, Both> | undefined;
    return { type, label: say([en, ja]), ...more, ...(options ? { options: Object.keys(options), labels: Object.fromEntries(Object.entries(options).map(([k, v]) => [k, say(v)])) } : {}) };
  };
  return {
    name: say(["Hoshimi Bakery", "ほしみベーカリー"]), timezone: ZONE, plugins: { view: { map: true } },
    collections: Object.fromEntries(Object.entries(COLLECTIONS).map(([name, { label, title, fields }]) => [name, { label: say(label), ...(title ? { title } : {}), fields: Object.fromEntries(Object.entries(fields).map(([f, told]) => [f, field(told)])) }])),
  } as unknown as Blueprint;
}

/* ---- Pictures ---- */
const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450" viewBox="0 0 600 450">${inner}</svg>`;
const ground = (a: string, b: string) => `<defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="600" height="450" fill="url(#g)"/>`;
const sign = (what: string, a: string, b: string) => svg(`${ground(a, b)}<text x="300" y="305" font-size="220" text-anchor="middle">${what}</text>`);
const house = (wall: string, roof: string, window: string) => svg(`<rect width="600" height="450" fill="#cfe3f3"/><rect y="350" width="600" height="100" fill="#a9c08f"/><rect x="140" y="190" width="320" height="190" fill="${wall}"/><path d="M110 195L300 80L490 195Z" fill="${roof}"/><rect x="185" y="235" width="70" height="60" fill="${window}"/><rect x="345" y="235" width="70" height="60" fill="${window}"/><rect x="270" y="280" width="60" height="100" fill="#7a5a41"/>`);

/* ---- Records ---- */
type Item = readonly [name: Both, group: string, price: number, stock: number, least: number, most: number, sign: string, text: Both, weight: number | null, allergy: Both | null, days: number | null];
const GOODS: Item[] = [
  [["White loaf", "食パン"], "bread", 380, 12, 20, 60, "🍞", ["Baked every morning, soft to the crust", "毎朝焼く、耳まで柔らかいパン"], 400, ["Wheat, milk", "小麦・乳"], 3],
  [["Croissant", "クロワッサン"], "bread", 260, 34, 15, 50, "🥐", ["27 layers of butter from Hokkaido", "北海道のバターを27層に"], 60, ["Wheat, milk", "小麦・乳"], 1],
  [["Baguette", "バゲット"], "bread", 320, 18, 15, 40, "🥖", ["A hard crust, moist inside", "外は固く、中はもちもち"], 280, ["Wheat", "小麦"], 1],
  [["Pretzel", "プレッツェル"], "bread", 240, 9, 10, 30, "🥨", ["With German rock salt", "ドイツの岩塩をふって"], 90, ["Wheat", "小麦"], 2],
  [["Strawberry cake", "いちごケーキ"], "cake", 580, 5, 8, 24, "🍰", ["With strawberries from next door", "となり町のいちごを使って"], 150, ["Wheat, egg, milk", "小麦・卵・乳"], 1],
  [["Doughnut", "ドーナツ"], "cake", 220, 40, 12, 48, "🍩", ["Fried when you order it", "注文を受けてから揚げる"], 70, ["Wheat, egg", "小麦・卵"], 1],
  [["Cookies", "クッキー"], "cake", 150, 80, 30, 120, "🍪", ["In a tin, too", "缶入りもあります"], 30, ["Wheat, egg, milk", "小麦・卵・乳"], 30],
  [["Custard pudding", "プリン"], "cake", 340, 3, 10, 30, "🍮", ["Firm, as it used to be", "固めの昔ながらの味"], 120, ["Egg, milk", "卵・乳"], 3],
  [["Coffee", "コーヒー"], "drink", 420, 55, 20, 100, "☕", ["Dark roast. Beans on sale, too", "深煎り。豆の販売も"], null, null, 90],
  [["Milk", "牛乳"], "drink", 200, 22, 20, 60, "🥛", ["Comes in every morning", "朝に届く低温殺菌"], null, ["Milk", "乳"], 5],
  [["Grape juice", "ぶどうジュース"], "drink", 480, 14, 10, 40, "🍇", ["Nothing but local grapes", "町のぶどうだけで"], null, null, 60],
  [["Tote bag", "エコバッグ"], "goods", 900, 25, 5, 40, "🛍️", ["All cotton", "綿100%の袋"], 120, null, null],
  [["Tea cup", "湯のみ"], "goods", 1600, 11, 5, 20, "🍵", ["Fired in the town", "町の窯で焼いた器"], 310, null, null],
];
const COLORS = ["#fde2c5", "#ffd5e0", "#d8ecd2", "#d5e6fb", "#efe0ff", "#fff1b8"];
const PEOPLE = "Hanako Yamada/山田 花子,Ken Sato/佐藤 健,Yoko Suzuki/鈴木 陽子,Makoto Takahashi/高橋 誠,Misaki Tanaka/田中 美咲,Daisuke Ito/伊藤 大輔,Yumi Watanabe/渡辺 由美,Sho Nakamura/中村 翔,Ai Kobayashi/小林 愛,Manabu Kato/加藤 学,Megumi Yoshida/吉田 恵,Ryo Yamamoto/山本 亮,Sakura Matsumoto/松本 さくら,Takuya Inoue/井上 拓也,Mayu Kimura/木村 真由,Naoki Hayashi/林 直樹,Aya Shimizu/清水 彩,Go Saito/斎藤 剛,Yuko Abe/阿部 優子,Takashi Mori/森 隆,Emi Hara/原 恵美,Jun Ono/小野 純,Nao Ueda/上田 奈央".split(",").map((p) => p.split("/") as unknown as Both);
const PREFS = "北海道 北海道 北海道 東京都 東京都 東京都 大阪府 愛知県 福岡県 宮城県 青森県 京都府 広島県 沖縄県 神奈川県 神奈川県 埼玉県 千葉県 長野県 新潟県 香川県 熊本県 石川県".split(" ");
type Branch = readonly [name: Both, cost: number, below?: Branch[]];
const PARTS: Branch[] = [[["Delivery bicycle", "配達用の自転車"], 0, [
  [["Frame", "フレーム"], 12000, [[["Paint", "塗料"], 800], [["Logo", "ロゴ"], 150]]],
  [["Wheels", "車輪"], 0, [[["Rim", "リム"], 2400, [[["Spokes", "スポーク"], 1200]]], [["Tyre", "タイヤ"], 1900], [["Tube", "チューブ"], 500]]],
  [["Drive", "駆動"], 0, [[["Pedals", "ペダル"], 900], [["Chain", "チェーン"], 1300], [["Gears", "歯車"], 2100]]],
  [["Saddle", "サドル"], 1500],
]]];
const IDEAS: Branch[] = [[["A new shop", "新しい店"], 0, [
  [["Where", "場所"], 0, [[["Near the station", "駅の近く"], 0], [["In the market", "市場の中"], 0], [["On the main road", "国道沿い"], 0]]],
  [["What to sell", "品ぞろえ"], 0, [[["Mostly bread", "パンを中心に"], 0], [["Sweets of the season", "季節の菓子"], 0, [[["Strawberries in spring", "春はいちご"], 0], [["Chestnuts in autumn", "秋は栗"], 0]]], [["Lunch to take away", "持ち帰り弁当"], 0]]],
  [["Money", "お金"], 0, [[["Grants", "補助金"], 0], [["The bank", "銀行"], 0], [["Investors", "出資を募る"], 0]]],
  [["People", "人"], 0, [[["Train a manager", "店長を育てる"], 0], [["Help for the mornings", "朝の人手"], 0]]],
  [["Telling people", "宣伝"], 0, [[["Leaflets", "チラシ"], 0], [["A tasting before we open", "開店前の試食会"], 0]]],
]]];

/** Writes all of it. put creates records and gives their ids, picture takes in a file and gives its id. */
export function fill(lang: Lang, put: (collection: string, records: Data[]) => string[], picture: (svg: string) => string): void {
  const say = ([en, ja]: Both) => (lang === "ja" ? ja : en);
  /** Always the same chance, so that the catalogue changes only when somebody changes it. */
  let seed = 11;
  const chance = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
  const pick = <T>(list: readonly T[]): T => list[chance(list.length)]!;
  const one = (collection: string, record: Data) => put(collection, [record])[0]!;

  const shops = put("shops", ([["Main shop", "本店"], ["Station", "駅前店"], ["East", "東店"], ["Market", "市場店"]] as Both[]).map((name) => ({ name: say(name) })));
  const customers = put("customers", PEOPLE.map((name, i) => ({ name: say(name), joined: day(-20 - i * 14 - chance(20)), pref: PREFS[i], phone: `0100-${10 + i}-${1000 + i * 37}`, mail: `guest${i + 1}@example.com` })));
  const goods = put("goods", GOODS.map(([name, group, price, stock, least, most, what, text, weight, allergy, days], i) => ({ name: say(name), group, price, stock, least, most, code: `49012345${1000 + i * 7}`, photo: picture(sign(what, COLORS[i % 6]!, COLORS[(i + 3) % 6]!)), text: say(text), weight, allergy: allergy && say(allergy), days })));

  const sales: Data[] = [];
  for (let i = 0; i < 1500; i++) {
    const good = Math.min(chance(13), chance(13));
    const at = -Math.floor((chance(1000) * chance(1000)) / 1400) - 1;
    // Closed on Wednesdays, but for some.
    if (new Date(TODAY + at * DAY).getUTCDay() === 3 && chance(5)) continue;
    const hour = pick([8, 9, 10, 11, 12, 12, 13, 15, 16, 17, 17, 18]);
    const first = chance(customers.length);
    const qty = 1 + chance(4);
    sales.push({ at: `${day(at)}T${two(hour)}:${10 + chance(49)}`, shop: shops[Math.min(chance(4), chance(4))], good: goods[good], customer: customers[Math.min(first, chance(customers.length))], qty, amount: qty * GOODS[good]![2], how: pick(["cash", "card", "card", "qr", "qr"]) });
  }
  put("sales", sales);
  put("plans", [0, 1, 2, 3, 4, 5].flatMap((m) => shops.map((shop, i) => ({ shop, month: day(-m * 30).slice(0, 7), plan: 900000 - i * 150000, actual: Math.round((900000 - i * 150000) * (0.75 + chance(40) / 100)), last: Math.round((880000 - i * 170000) * (0.8 + chance(30) / 100)) }))));
  put("answers", Array.from({ length: 180 }, (_, i) => {
    const age = pick([10, 20, 30, 30, 40, 40, 50, 50, 60, 70]);
    const [question, bias] = ([["taste", 4], ["price", 2], ["staff", 5], ["room", 4], ["wait", 1]] as const)[i % 5]!;
    const stay = 10 + chance(90);
    return { question, answer: "abcde"[Math.max(0, Math.min(4, Math.round((chance(5) + chance(5) + bias) / 3)))], sex: chance(5) < 2 ? "m" : "f", age: String(age), year: age + chance(10), stay, spent: Math.round((300 + stay * 18 + chance(900) + (chance(20) === 0 ? 2800 : 0)) / 10) * 10 };
  }));

  const member = (name: Both, role: Both, boss: string | null, team: string, face?: string) => one("staff", { name: say(name), role: say(role), boss, team, phone: `0100-00-${1000 + chance(8999)}`, mail: "bakery@example.com", ...(face ? { face: picture(sign(face, "#dfe9f5", "#f7e9d7")) } : {}) });
  const head = member(["Kazuko Mori", "森 和子"], ["Owner", "代表"], null, "office", "👩‍🍳");
  const baker = member(["Kenichi Ishikawa", "石川 健一"], ["Head baker", "製造長"], head, "make", "👨‍🍳");
  const seller = member(["Miho Ono", "大野 美穂"], ["Head of shops", "販売長"], head, "sell");
  const staff = [head, baker, seller, member(["Toru Nishida", "西田 徹"], ["Accounts", "経理"], head, "office"),
    ...([[["Ren Ogawa", "小川 蓮"], ["Bread", "パン"]], [["Yui Okada", "岡田 結衣"], ["Sweets", "菓子"]], [["Riku Hasegawa", "長谷川 陸"], ["Dough", "仕込み"]]] as [Both, Both][]).map(([n, r]) => member(n, r, baker, "make")),
    ...([[["Rin Murakami", "村上 凛"], ["Main shop", "本店"]], [["Aoi Kondo", "近藤 葵"], ["Station", "駅前店"]], [["Itsuki Endo", "遠藤 樹"], ["Market", "市場店"]]] as [Both, Both][]).map(([n, r]) => member(n, r, seller, "sell"))];

  const wishes: Both[] = [["Cakes for a wedding", "結婚式の焼き菓子"], ["Snacks for a nursery", "保育園のおやつ"], ["Hotel breakfast", "ホテルの朝食パン"], ["A stall at the fair", "催しの出店"], ["Company gifts", "会社の手みやげ"], ["Supply for a café", "カフェへの卸し"], ["School lunch", "学校の給食"]];
  put("deals", ([["lead", 14], ["talk", 9], ["offer", 6], ["win", 8], ["lost", 7]] as const).flatMap(([state, many]) => Array.from({ length: many }, (_, i) => ({ name: `${say(pick(wishes))} ${i + 1}`, state, amount: (1 + chance(30)) * 10000, who: staff[1 + chance(4)], from: pick(["web", "web", "shop", "friend", "fair"]) }))));

  const first = -24;
  put("shifts", Array.from({ length: 45 }, (_, n) => first - 7 + n).flatMap((n) => staff.slice(1, 9).map((who, i) => { const k = (n + i * 3 + 140) % 7; return { staff: who, day: day(n), kind: k === 2 || k === 5 ? (chance(8) ? "off" : "leave") : k < 3 ? "early" : "late" }; })));

  const guests: Both[] = [["Town council", "町内会"], ["Bread class", "パン教室"], ["Traders", "商工会"], ["Calligraphy club", "書道の会"], ["The Yamadas", "山田様"], ["Parents", "保護者会"]];
  const rooms = put("rooms", ([["Large room", "大会議室"], ["Small room", "小会議室"], ["Kitchen", "調理室"], ["Tatami room", "和室"]] as Both[]).map((name) => ({ name: say(name) })));
  const books: Data[] = [];
  for (let n = -5; n < 9; n++) for (const room of rooms) for (let hour = 9 + chance(3); hour < 19; ) {
    const long = 1 + chance(3);
    if (chance(3)) books.push({ guest: say(pick(guests)), from: `${day(n)}T${two(hour)}:00`, to: `${day(n)}T${two(hour + long)}:${chance(2) ? "30" : "00"}`, room, kind: pick(["meet", "class", "party"]) });
    hour += long + 1 + chance(3);
  }
  put("books", books);

  const seats: Data[] = [];
  for (const [floor, rows, columns] of [[["Ground floor", "1階"], 5, 10], [["Upstairs", "2階"], 3, 8]] as [Both, number, number][]) for (let row = 1; row <= rows; row++) for (let c = 1; c <= columns; c++) {
    if (rows === 5 && c === 5 && row < 5) continue;
    seats.push({ name: `${"ABCDE"[row - 1]}${c}`, row, column: c + (c > 5 ? 1 : 0), floor: say(floor), state: ["free", "free", "held", "taken", "free", row === 5 ? "broken" : "taken"][chance(6)] });
  }
  put("seats", seats);

  const subjects: [Both, string][] = [[["Loaves", "食パン"], "bread"], [["Baguettes", "バゲット"], "bread"], [["Sourdough", "天然酵母"], "bread"], [["Cakes", "ケーキ"], "cake"], [["Cookies", "クッキー"], "cake"], [["Chocolate", "チョコレート"], "cake"], [["Hygiene", "衛生"], "shop"], [["Counting costs", "原価の計算"], "shop"]];
  put("lessons", [1, 2, 3, 4, 5].flatMap((weekday) => [1, 2, 3, 4, 5].flatMap((period) => { if (weekday === 3 && period === 5) return []; const [subject, kind] = pick(subjects); return [{ subject: say(subject), kind, weekday, period: String(period), teacher: staff[chance(10)] }]; })));

  const plant = (collection: string, list: Branch[], parent?: string): void => { for (const [name, cost, below] of list) plant(collection, below ?? [], one(collection, { name: say(name), parent, ...(collection === "parts" ? { cost } : {}) })); };
  plant("parts", PARTS);
  plant("ideas", IDEAS);

  const tasks: Record<string, string> = {};
  const jobs: [key: string, name: Both, state: string, due: number, place: string, after: string[]][] = [
    ["plan", ["Settle the plans", "図面を決める"], "done", -20, "office", []], ["permit", ["Get the permit", "許可を取る"], "done", -12, "office", ["plan"]], ["floor", ["Lay the floor", "床の工事"], "done", -6, "hall", ["plan"]], ["choose", ["Choose an oven", "オーブンを選ぶ"], "done", -9, "kitchen", ["plan"]],
    ["oven", ["Put in the oven", "オーブンを置く"], "doing", -1, "kitchen", ["floor", "choose"]], ["shelves", ["Shelves and tables", "棚と机"], "doing", 0, "hall", ["floor"]], ["trial", ["Trial baking", "試し焼き"], "todo", 3, "kitchen", ["oven", "permit"]], ["clothes", ["Uniforms", "制服"], "todo", 5, "office", []],
    ["sign", ["Shop sign", "看板"], "todo", 6, "hall", ["shelves"]], ["tasting", ["Tasting", "試食会"], "todo", 10, "hall", ["trial", "sign"]], ["open", ["Opening day", "開店"], "todo", 17, "hall", ["tasting"]],
  ];
  for (const [key, name, state, due, place, after] of jobs) tasks[key] = one("tasks", { name: say(name), state, who: staff[chance(9)], due: day(due), ready: state === "done", place, after: after.map((a) => tasks[a]) });

  const events: [name: Both, from: number, to: number, kind: string, place: Both][] = [
    [["Bread fair", "パンまつり"], 9, 11, "fair", ["Central park", "中央公園"]], [["Stocktaking", "棚卸し"], 5, 5, "rest", ["All shops", "全店"]], [["Meeting with growers", "仕入れ先の会"], 3, 3, "meet", ["Main shop", "本店"]], [["Winter holiday", "冬休み"], 12, 16, "rest", ["All shops", "全店"]], [["Christmas cakes", "クリスマスケーキ"], -5, 0, "fair", ["All shops", "全店"]],
    [["Tasting evening", "夜の試食会"], -14, -14, "fair", ["Station", "駅前店"]], [["Staff meeting", "全体会議"], -21, -21, "meet", ["Main shop", "本店"]], [["Spring sweets", "春の新作"], 62, 75, "fair", ["Main shop", "本店"]], [["Market day", "市場の感謝祭"], 34, 35, "fair", ["Market", "市場店"]], [["10 years", "開店10周年"], -40, -38, "fair", ["Main shop", "本店"]],
    [["General meeting", "総会"], -75, -75, "meet", ["Town hall", "町民会館"]], [["Summer fair", "夏まつり"], -130, -128, "fair", ["Station", "駅前"]], [["Rebuilding", "改装"], -220, -199, "rest", ["East", "東店"]], [["Strawberry week", "いちご週間"], -290, -284, "fair", ["All shops", "全店"]], [["Sports day", "町の運動会"], 150, 150, "fair", ["School", "学校"]],
  ];
  put("events", events.map(([name, from, to, kind, place]) => ({ name: say(name), day: day(from), end: day(to), kind, place: say(place) })));

  let price = 2400;
  put("rates", Array.from({ length: 90 }, (_, i) => i - 90).filter((n) => ![0, 6].includes(new Date(TODAY + n * DAY).getUTCDay())).map((n) => { const [open, close] = [price, price + chance(120) - 57]; price = close + chance(20) - 10; return { day: day(n), open, close, high: Math.max(open, close) + chance(40), low: Math.min(open, close) - chance(40) }; }));
  put("temps", Array.from({ length: 40 }, (_, i) => ({ day: day(i - 40), value: i === 31 ? 7.9 : 3.4 + chance(12) / 10 })));

  const reviews: [text: Both, stars: number, name: Both][] = [
    [["The croissants are superb. Go first thing in the morning.", "クロワッサンが絶品でした。朝いちばんに行くのがおすすめです。"], 5, ["A traveller", "旅の人"]], [["Good, but there was a bit of a queue.", "おいしいけれど、少し並びました。"], 4, ["From round the corner", "近所の者"]],
    [["A pity the pudding was sold out. I will come again.", "プリンが売り切れで残念。また行きます。"], 3, ["Yuki", "ゆき"]], [["Very kind people. Easy with children, too.", "店員さんがとても親切で、子ども連れでも安心でした。"], 5, ["Mother of three", "三児の母"]], [["Hardly any room to park.", "駐車場がせまい。"], 2, ["On the road", "ドライブ好き"]],
  ];
  put("reviews", reviews.map(([text, stars, name], i) => ({ text: say(text), stars, name: say(name), day: day(-i * 3) })));
  const faqs: [question: Both, answer: Both, group: string][] = [
    [["Can I park?", "駐車場はありますか？"], ["There is room for **6 cars** behind the shop.", "店の裏に **6台** 分あります。"], "shop"], [["When are you closed?", "定休日はいつですか？"], ["On Wednesdays, unless it is a holiday.", "水曜日です。祝日の水曜日は開けています。"], "shop"],
    [["Can I order ahead?", "予約はできますか？"], ["Call us or use the website by 15:00 the day before.\n\n- Loaves\n- Cakes", "前日の15時までに、電話かウェブでお願いします。\n\n- 食パン\n- ケーキ"], "order"], [["Do you send things?", "地方への発送は？"], ["Cookies and other dry cakes go anywhere in Japan.", "焼き菓子は全国へ送れます。"], "order"],
  ];
  put("faqs", faqs.map(([question, answer, group]) => ({ question: say(question), answer: say(answer), group })));
  put("works", [{ name: say(["The outside of the main shop", "本店の外壁"]), before: picture(house("#a59a86", "#6b5b52", "#5c6670")), after: picture(house("#f4efe4", "#3d5a80", "#ffe9a8")), place: say(["North side", "北町"]), days: 14 }]);

  const invoice = one("invoices", { number: say(["Invoice 2026-118", "請求書 2026-118"]), customer: say(["Midori Nursery", "みどり保育園 御中"]), day: day(-12), due: day(19), state: "sent", note: say(["Please pay by bank transfer. Thank you for your order.", "お振込みの手数料は、恐れ入りますがご負担ください。"]) });
  put("lines", ([[["White loaves for lunch", "食パン（給食用）"], 40, 340], [["Cookies in a tin", "クッキー 缶入り"], 6, 1800], [["Delivery", "配達"], 4, 500]] as [Both, number, number][]).map(([item, qty, each]) => ({ invoice, item: say(item), qty, price: each })));
  const [customer] = customers;
  put("calls", ([[-1, "10:20", ["Two guests more next week", "来週の予約を2名から4名に変更"]], [-9, "15:05", ["Asked about allergens (egg)", "アレルギーの問い合わせ（卵）"]]] as [number, string, Both][]).map(([n, hour, text]) => ({ customer, at: `${day(n)}T${hour}`, text: say(text) })));
  put("visits", ([[-1, "17:30", ["Took a birthday cake", "誕生日ケーキの受け取り"], 4200], [-9, "11:10", ["Tasting", "試食会"], 0], [-30, "09:40", ["First visit", "初めての来店"], 860]] as [number, string, Both, number][]).map(([n, hour, what, paid]) => ({ customer, at: `${day(n)}T${hour}`, what: say(what), paid })));
  const spots: [name: Both, lat: number, lng: number, kind: string, at: string][] = [
    [["Store", "倉庫"], 43.5812, 142.4482, "stock", "08:30"], [["Main shop", "本店"], 43.5889, 142.4645, "shop", "08:50"], [["Station", "駅前店"], 43.5916, 142.4627, "shop", "09:05"], [["School", "学校"], 43.5933, 142.4709, "drop", "09:20"], [["Nursery", "保育園"], 43.5868, 142.4731, "drop", "09:40"], [["Hotel", "ホテル"], 43.5846, 142.4668, "drop", "10:00"],
  ];
  put("spots", spots.map(([name, lat, lng, kind, at]) => ({ name: say(name), lat, lng, kind, at })));
  put("tickets", [{ name: say(["Concert under winter stars", "冬の星空コンサート"]), guest: say(["Hanako Yamada", "山田 花子 様"]), day: `${day(12)}T18:30`, seat: say(["Ground floor, row C, seat 12", "1階 C列 12番"]), code: "TK-2026-000482", photo: picture(sign("🎻", "#1f2a52", "#6b4a8f")) }]);
  put("states", ["California", "Texas", "New York", "Florida", "Washington", "Illinois", "Colorado", "Hawaii", "Massachusetts", "Oregon", "Georgia"].map((state, i) => ({ state, amount: 9000 - i * 640 + chance(900) })));
}
