/* ---- Places, without asking anybody for a map ---- */
Object.assign(t, ja ? { nowhere: (n) => `地図にない所：${n}` } : { nowhere: (n) => `Not on the map: ${n}` });
// What each is called, and where it stands among the squares: column and row. The prefectures are in the order of their codes.
const JAPAN = `北海道,Hokkaido,13,0 青森県,Aomori,13,2 岩手県,Iwate,13,3 宮城県,Miyagi,13,4 秋田県,Akita,12,3 山形県,Yamagata,12,4 福島県,Fukushima,12,5 茨城県,Ibaraki,13,6 栃木県,Tochigi,12,6 群馬県,Gunma,11,6 埼玉県,Saitama,11,7 千葉県,Chiba,13,7 東京都,Tokyo,12,7 神奈川県,Kanagawa,11,8 新潟県,Niigata,11,5 富山県,Toyama,9,5 石川県,Ishikawa,8,5 福井県,Fukui,8,6 山梨県,Yamanashi,10,7 長野県,Nagano,10,6 岐阜県,Gifu,9,6 静岡県,Shizuoka,10,8 愛知県,Aichi,9,7 三重県,Mie,9,8 滋賀県,Shiga,8,7 京都府,Kyoto,7,7 大阪府,Osaka,7,8 兵庫県,Hyogo,6,7 奈良県,Nara,8,8 和歌山県,Wakayama,7,9 鳥取県,Tottori,5,7 島根県,Shimane,4,7 岡山県,Okayama,5,8 広島県,Hiroshima,4,8 山口県,Yamaguchi,3,8 徳島県,Tokushima,5,10 香川県,Kagawa,5,9 愛媛県,Ehime,4,9 高知県,Kochi,4,10 福岡県,Fukuoka,2,9 佐賀県,Saga,1,9 長崎県,Nagasaki,0,9 熊本県,Kumamoto,1,10 大分県,Oita,2,10 宮崎県,Miyazaki,2,11 鹿児島県,Kagoshima,1,11 沖縄県,Okinawa,0,13`;
const USA = `AK,Alaska,0,0 ME,Maine,10,0 VT,Vermont,9,1 NH,New_Hampshire,10,1 WA,Washington,0,2 ID,Idaho,1,2 MT,Montana,2,2 ND,North_Dakota,3,2 MN,Minnesota,4,2 IL,Illinois,5,2 WI,Wisconsin,6,2 MI,Michigan,7,2 NY,New_York,8,2 RI,Rhode_Island,9,2 MA,Massachusetts,10,2 OR,Oregon,0,3 NV,Nevada,1,3 WY,Wyoming,2,3 SD,South_Dakota,3,3 IA,Iowa,4,3 IN,Indiana,5,3 OH,Ohio,6,3 PA,Pennsylvania,7,3 NJ,New_Jersey,8,3 CT,Connecticut,9,3 CA,California,0,4 UT,Utah,1,4 CO,Colorado,2,4 NE,Nebraska,3,4 MO,Missouri,4,4 KY,Kentucky,5,4 WV,West_Virginia,6,4 VA,Virginia,7,4 MD,Maryland,8,4 DE,Delaware,9,4 AZ,Arizona,1,5 NM,New_Mexico,2,5 KS,Kansas,3,5 AR,Arkansas,4,5 TN,Tennessee,5,5 NC,North_Carolina,6,5 SC,South_Carolina,7,5 DC,District_of_Columbia,8,5 OK,Oklahoma,3,6 LA,Louisiana,4,6 MS,Mississippi,5,6 AL,Alabama,6,6 GA,Georgia,7,6 HI,Hawaii,0,7 TX,Texas,3,7 FL,Florida,8,7`;
/** 東京, 東京都, Tokyo, tokyo-to and 13 are all the same. */
const plainName = (v) => String(v).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[\s_.]/g, "").replace(/[-](ken|to|fu|do)$/, "").replace(/(prefecture|pref)$/, "").replace(/(?<=..)[都府県]$/, "");
const tiled = (all, codes) => (view) => {
  const [m] = view.measures;
  const places = all.split(" ").map((one, i) => { const [a, b, x, y] = one.split(","); return { a, b: b.replace(/_/g, " "), x: Number(x), y: Number(y), keys: [a, b, ...(codes ? [String(i + 1), String(i + 1).padStart(2, "0")] : [])].map(plainName) }; });
  const says = h("p.saying", { "aria-live": "polite" });
  let usual = "";
  const part = plain("div", (rows) => {
    const known = new Map();
    const lost = [];
    for (const r of rows) {
      const name = groupName(view, r);
      const id = plainName(name);
      const at = places.find((p) => p.keys.includes(id));
      if (at) known.set(at, (known.get(at) ?? 0) + Number(r[m.name] ?? 0));
      else if (r[m.name]) lost.push(name);
    }
    if (!known.size && !lost.length) return (says.textContent = ""), [];
    const high = Math.max(...known.values(), 0) || 1;
    const name = (p) => (codes && ja ? p.a : p.b);
    const said = (p) => `${name(p)}  ${measured(m, known.get(p) ?? 0)}`;
    const order = [...known].sort((a, b) => b[1] - a[1]);
    says.textContent = usual = order.length ? said(order[0][0]) : "";
    const label = (p) => (codes ? (ja ? p.a.replace(/(?<=..)[都府県]$/, "") : p.b.slice(0, 3)) : p.a);
    return [h(`div.tilemap${codes ? ".japan" : ""}`, {}, places.map((p) => { const v = known.get(p) ?? 0; return h("i", { "data-says": said(p), title: said(p), style: `grid-area:${p.y + 1}/${p.x + 1};--part:${v > 0 ? Math.round(16 + (62 * v) / high) : 0}%` }, h("span", {}, label(p))); })),
      h("ol.rank", {}, order.slice(0, 10).map(([p, v]) => h("li", {}, h("span", {}, name(p)), h("b", {}, measured(m, v))))), lost.length > 0 && h("p.dim", {}, t.nowhere([...new Set(lost)].slice(0, 12).join(ja ? "、" : ", ")))];
  });
  const say = (e) => { const cell = e.target.closest("[data-says]"); if (cell) says.textContent = cell.dataset.says; };
  part.box.addEventListener("pointerover", say);
  part.box.addEventListener("click", say);
  part.box.classList.add("country");
  part.el.prepend(says);
  return part;
};

const labelsMost = 40;
/** Where each lies, as far apart as they are. North is above. */
function places(view) {
  const { pick, el: holder } = pickable(view);
  let rows = [];
  const { el, again } = sized((box, width, size) => {
    const [lng, lat] = [(r) => r[view.x.name], (r) => r[view.y.name]];
    const up = (v) => (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, v)) * Math.PI) / 360));
    const [xs, ys] = [rows.map(lng), rows.map((r) => up(lat(r)))];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const pad = size * 3;
    const scale = Math.min((width - 2 * pad) / (x1 - x0 || 1e-9), 520 / (y1 - y0 || 1e-9), 4e5);
    const height = Math.max(240, (y1 - y0) * scale + 2 * pad);
    const x = (v) => width / 2 + (v - (x0 + x1) / 2) * scale;
    const y = (v) => height / 2 - (up(v) - (y0 + y1) / 2) * scale;
    const svg = svgOf(width, height, view.title);
    svg.append(s("rect", { class: "ground", width, height, rx: 12 }));
    // How far it is, in a round number.
    const metre = (scale * 360) / (40075016.7 * Math.cos((lat(rows[0]) * Math.PI) / 180));
    const ten = 10 ** Math.floor(Math.log10((width * 0.25) / metre));
    const long = [5, 2, 1].map((n) => n * ten).find((n) => n * metre <= width * 0.25) ?? ten;
    svg.append(s("path", { class: "scale1", d: `M${size} ${height - size * 1.6}v6h${long * metre}v-6` }), s("text", { x: size + 4, y: height - size * 1.6 }, long >= 1000 ? `${numbers.format(long / 1000)} km` : `${numbers.format(long)} m`), s("text", { x: width - size * 1.6, y: size * 1.6, "text-anchor": "middle" }, "N"), s("path", { class: "scale1", d: `M${width - size * 1.6} ${size * 3.6}v${-size * 1.6}m-4 5l4 -5l4 5` }));
    const taken = [];
    const names = [];
    for (const r of rows) {
      const [px, py] = [x(lng(r)), y(lat(r))];
      const dot = s("circle", { class: `pin ${hue(view, r)}`, r: rows.length > 300 ? 4 : 7, cx: px, cy: py, "data-id": r.id }, s("title", {}, titleOf(view, r)));
      dot.addEventListener("click", (e) => pick.press(r, e.currentTarget));
      svg.append(dot);
      if (rows.length > labelsMost) continue;
      const name = cutTo(titleOf(view, r), 12);
      const w = wideOf(name) * size;
      const left = px + 11 + w > width - 4 ? px - 11 - w : px + 11;
      const here = [left, py - size * 0.7, left + w, py + size * 0.7];
      if (taken.some((o) => o[0] < here[2] && o[2] > here[0] && o[1] < here[3] && o[3] > here[1])) continue;
      taken.push(here);
      names.push(s("text", { class: "ink halo", x: left, y: py + size * 0.35 }, name));
    }
    svg.append(...names);
    box.replaceChildren(svg);
    pick.mark();
  });
  holder.prepend(el);
  const part = complete(view, "div", (all) => { rows = all.filter((r) => Math.abs(r[view.x.name] ?? 999) <= 180 && Math.abs(r[view.y.name] ?? 999) <= 90); el.hidden = !rows.length; if (rows.length) again(); return rows.length ? [h("span", {})] : []; });
  return { ...part, el: h("div", {}, h("div", {}, legendOf(view)), holder, part.el) };
}

Object.assign(kinds, { japan: tiled(JAPAN, true), usa: tiled(USA, false), places });
css.push(`
.saying{margin:0 0 .5em;font-weight:600;font-variant-numeric:tabular-nums;font-size:1.15em}.country{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,19em),1fr));gap:1em 2em;align-items:start}.tilemap{display:grid;grid-template-columns:repeat(11,1fr);gap:3px;max-width:36em}.tilemap.japan{grid-template-columns:repeat(14,1fr);gap:2px}.tilemap i{aspect-ratio:1;display:grid;place-items:center;border-radius:4px;font-style:normal;background:color-mix(in srgb,var(--main) var(--part),color-mix(in srgb,var(--ink) 6%,var(--card)));cursor:pointer;overflow:hidden}.tilemap i:hover{outline:2px solid var(--ink)}.tilemap span{font-size:.75em;line-height:1.05;text-align:center;overflow-wrap:anywhere}.japan span{font-size:clamp(.6em,1.6cqi,.75em)}
.rank{margin:0;padding-left:2em}.rank li{padding:.3em 0;border-bottom:1px solid var(--line)}.rank li::marker{color:var(--dim)}.rank span{display:inline-block;width:calc(100% - 9em)}.rank b{display:inline-block;width:9em;text-align:right;font-variant-numeric:tabular-nums}
.ground{fill:color-mix(in srgb,var(--ink) 4%,var(--card))}.scale1{fill:none;stroke:var(--dim);stroke-width:1.5}.pin{fill:currentColor;stroke:var(--card);stroke-width:2}
`);
