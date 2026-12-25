/*
 * ---- The ground of a map, drawn here ----
 * What the server gives are no pictures but what lies where: vector tiles in the scheme of OpenMapTiles, which OpenFreeMap serves for the whole
 * world. So the map wears the light or the dark of the page, writes its names for the reader, and stays sharp however near one goes.
 * MapLibre would do that and much more, with 800 KB and a graphics card.
 */
/** The letters somebody reads besides Latin ones. A name in others is worth less to them than its Latin form. */
const LETTERS = { ja: /[\u3040-\u30ff\u4e00-\u9fff]/, zh: /[\u4e00-\u9fff]/, ko: /[\uac00-\ud7af]/, ru: /[\u0400-\u04ff]/, uk: /[\u0400-\u04ff]/, bg: /[\u0400-\u04ff]/, el: /[\u0370-\u03ff]/, ar: /[\u0600-\u06ff]/, fa: /[\u0600-\u06ff]/, he: /[\u0590-\u05ff]/, th: /[\u0e00-\u0e7f]/ }[lang.slice(0, 2)];
const MINE = `name:${lang.slice(0, 2)}`;
const calledOf = (one) => one[MINE] || (LETTERS?.test(one.name) && one.name) || one["name:latin"] || one.name;

/**
 * What a tile (Mapbox Vector Tile 2.1, written as protocol buffers) holds. Gives a function from the name of a layer to its things: what is said of
 * each, its kind (1 points, 2 lines, 3 areas) and its lines, the whole tile being 1 wide. A layer is read when it is first asked for.
 */
function tileOf(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const letters = new TextDecoder();
  let p = 0;
  const number = () => { let v = 0, by = 1, c; do { c = bytes[p++]; v += (c & 127) * by; by *= 128; } while (c > 127); return v; };
  const signed = () => { const v = number(); return v % 2 ? -(v + 1) / 2 : v / 2; };
  /** Goes through the fields up to an end. Whatever take reads of one, the next is found. */
  const fields = (end, take) => {
    while (p < end) {
      const key = number();
      const kind = key & 7;
      const long = kind === 2 ? number() : 0;
      const start = p;
      if (kind === 0) number();
      const stop = kind === 0 ? p : start + (kind === 2 ? long : kind === 5 ? 4 : 8);
      p = start;
      take(key >> 3, stop);
      p = stop;
    }
  };
  const said = (end) => letters.decode(bytes.subarray(p, end));
  const value = (stop) => { let v; fields(stop, (kind, end) => (v = kind === 1 ? said(end) : kind === 2 ? view.getFloat32(p, true) : kind === 3 ? view.getFloat64(p, true) : kind === 6 ? signed() : number())); return v; };
  function layer(from, end) {
    let extent = 4096;
    const [keys, values, things] = [[], [], []];
    p = from;
    fields(end, (field, stop) => {
      if (field === 2) things.push([p, stop]);
      else if (field === 3) keys.push(said(stop));
      else if (field === 4) values.push(value(stop));
      else if (field === 5) extent = number();
    });
    return things.map(([start, stop]) => {
      const one = { kind: 0, lines: [] };
      p = start;
      fields(stop, (field, end) => {
        if (field === 2) while (p < end) { const key = keys[number()]; one[key] = values[number()]; }
        else if (field === 3) one.kind = number();
        else if (field === 4) one.lines = shape(end, extent);
      });
      return one;
    });
  }
  function shape(end, extent) {
    const lines = [];
    let [x, y, line] = [0, 0, []];
    while (p < end) {
      const command = number();
      if ((command & 7) === 7) { line.push(line[0], line[1]); continue; }
      for (let i = command >> 3; i > 0; i--) {
        x += signed();
        y += signed();
        if ((command & 7) === 1) lines.push((line = []));
        line.push(x / extent, y / extent);
      }
    }
    return lines;
  }
  const layers = new Map();
  fields(bytes.length, (field, end) => {
    if (field !== 3) return;
    const start = p;
    fields(end, (f, stop) => f === 1 && layers.set(said(stop), () => layer(start, end)));
  });
  return (name) => {
    const one = layers.get(name);
    if (typeof one !== "function") return one ?? [];
    const read = one();
    layers.set(name, read);
    return read;
  };
}

/** Where tiles come from, as functions from a place to its bytes: null where there is none. From a server that says itself how it is asked, */
function served(address) {
  // Its address changes with every new state of the map, so it is asked for. When that fails, whoever comes by again asks again.
  let where = null;
  return async (z, x, y) => {
    where ??= asked(address).then((res) => res.json()).then((said) => said.tiles[0]);
    try { return await (await asked((await where).replace("{z}", z).replace("{x}", x).replace("{y}", y))).arrayBuffer(); } catch (e) { where = null; throw e; }
  };
}
const asked = async (url, init) => { const res = await fetch(url, { credentials: "omit", ...init }); if (!res.ok) throw new Error(`${res.status}`); return res; };
/** or from one file that holds all of them (PMTiles 3), read in pieces. src/plugins/view/region.ts writes it. */
function filed(address) {
  const FIRST = 16384;
  const part = async (from, length) => { const res = await asked(address, { headers: { Range: `bytes=${from}-${from + length - 1}` } }); if (res.status !== 206) throw new Error("no parts"); return res.arrayBuffer(); };
  const unpacked = (bytes) => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  /** Lines of a directory: from which tile on, how many are the same (none: it leads to another directory), how long and where. */
  const lines = async (packed) => {
    const bytes = new Uint8Array(await unpacked(packed));
    let p = 0;
    const number = () => { let v = 0, by = 1, c; do { c = bytes[p++]; v += (c & 127) * by; by *= 128; } while (c > 127); return v; };
    const many = number();
    const column = (read) => Array.from({ length: many }, read);
    let id = 0;
    const [ids, runs, lengths] = [column(() => (id += number())), column(number), column(number)];
    let end = 0;
    const places = column((_, i) => { const at = number(); const from = at ? at - 1 : end; end = from + lengths[i]; return from; });
    return { ids, runs, lengths, places };
  };
  const idOf = (z, x, y) => {
    let id = (4 ** z - 1) / 3;
    for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
      const [right, down] = [x & s ? 1 : 0, y & s ? 1 : 0];
      id += s * s * ((3 * right) ^ down);
      if (!down) { if (right) { x = s - 1 - (x & (s - 1)); y = s - 1 - (y & (s - 1)); } [x, y] = [y, x]; }
    }
    return id;
  };
  let head = null;
  const further = new Map();
  const once = (key, read) => { if (!further.has(key)) { const one = read(); one.catch(() => further.delete(key)); further.set(key, one); } return further.get(key); };
  return async (z, x, y) => {
    head ??= part(0, FIRST).then(async (bytes) => { const v = new DataView(bytes); const at = (i) => Number(v.getBigUint64(i, true)); return { root: await lines(bytes.slice(at(8), at(8) + at(16))), leaves: at(40), data: at(56) }; });
    head.catch(() => (head = null));
    const { root, leaves, data } = await head;
    const id = idOf(z, x, y);
    for (let one = root; ; ) {
      let [low, high] = [0, one.ids.length];
      while (low < high) { const middle = (low + high) >> 1; if (one.ids[middle] > id) high = middle; else low = middle + 1; }
      const i = low - 1;
      if (i < 0) return null;
      const [from, length, run] = [one.places[i], one.lengths[i], one.runs[i]];
      if (run) return id < one.ids[i] + run ? unpacked(await part(data + from, length)) : null;
      one = await once(from, () => part(leaves + from, length).then(lines));
    }
  };
}

/* What is drawn, from the bottom to the top. The colours are quiet, since the pins are what somebody came for. */
const GROUND = {
  land: ["#f4f3f0", "#1d2126"], wood: ["#d9e8cf", "#20302a"], grass: ["#e3edd8", "#222e29"], sand: ["#f3ecd6", "#2c2b26"], ice: ["#fbfdfe", "#2d343c"], farm: ["#eff0e2", "#21272a"], town: ["#eceae7", "#22262c"], works: ["#e9e6ea", "#25262e"], care: ["#f6e6e4", "#30272b"], school: ["#efeadb", "#2b2a29"],
  water: ["#b5d4e8", "#0f2b3f"], house: ["#e2dfda", "#2b3037"], air: ["#dfdfe6", "#2c2f38"], border: ["#a59fae", "#6b7280"],
  edge: ["#d3cec6", "#14171b"], small: ["#ffffff", "#353b44"], middle: ["#fff4c9", "#474a4b"], large: ["#fbdc93", "#5d5542"], fast: ["#f6bd78", "#6f5a3d"], path: ["#cfc8bd", "#3d444d"], rail: ["#a9a7ad", "#5a616c"],
  say: ["#33373e", "#e3e6ea"], quiet: ["#6b6f78", "#9da4ae"], wet: ["#3f7396", "#7fb0d0"], stop: ["#35548c", "#a9c1ee"], halo: ["#fffffff0", "#16191df0"],
};
const LANDS = { wood: "wood", grass: "grass", farmland: "farm", sand: "sand", ice: "ice", wetland: "grass", rock: "town", park: "grass", cemetery: "grass", pitch: "grass", playground: "grass", garden: "grass", golf_course: "grass", residential: "town", commercial: "works", retail: "works", industrial: "works", railway: "works", garages: "works", hospital: "care", school: "school", university: "school", college: "school", kindergarten: "school", library: "school" };
/** How wide a road is on the screen at zoom 6, 10, 13, 16 and 19, in pixels. The first zoom is where it begins. */
const WAYS = [
  ["path", 15, "path", [0, 0, 0.6, 1.4, 3]],
  ["service", 14, "small", [0, 0, 0.6, 3.5, 13]],
  ["minor", 12.5, "small", [0, 0, 1.1, 6.5, 26]],
  ["tertiary", 11, "small", [0, 0.6, 2, 9, 32]],
  ["secondary", 9, "middle", [0, 0.8, 2.4, 10, 36]],
  ["primary", 7.5, "middle", [0.6, 1.2, 2.8, 11, 38]],
  ["trunk", 6, "large", [0.7, 1.4, 3, 11.5, 40]],
  ["motorway", 5, "fast", [0.8, 1.6, 3.2, 11, 40]],
];
const STEPS = [6, 10, 13, 16, 19];
/** Between two of them it grows evenly, so that nothing jumps as one comes nearer. */
const wideAt = (sizes, z) => { const at = STEPS.findIndex((s) => z <= s); const j = at < 0 ? STEPS.length - 1 : Math.max(at, 1); const [a, b] = [sizes[j - 1], sizes[j]]; const share = Math.max(0, Math.min(1, (z - STEPS[j - 1]) / (STEPS[j] - STEPS[j - 1]))); return a > 0 && b > 0 ? a * (b / a) ** share : a + (b - a) * share; };

/** Draws one tile on c, size wide, whose left upper corner lies at x, y of it. Roads and rivers of a rough one would lie where there are none, so they are left out. */
function paint(c, layer, z, size, x, y, colors, rough) {
  // Near by, a tile shows only a small part of what came, and what lies outside costs nothing.
  const [left, top, right, bottom] = [x - 200, y - 200, x + 712, y + 712].map((v) => v / size);
  const beyond = (l) => {
    l.box ??= l.reduce((b, v, i) => { const at = i % 2; if (v < b[at]) b[at] = v; if (v > b[at + 2]) b[at + 2] = v; return b; }, [9, 9, -9, -9]);
    return l.box[0] > right || l.box[2] < left || l.box[1] > bottom || l.box[3] < top;
  };
  // An area closes by itself when it is filled. Saying so made Chrome fifty times slower.
  const trace = (ones) => {
    c.beginPath();
    for (const { lines } of ones) for (const l of lines) {
      if (beyond(l)) continue;
      c.moveTo(l[0] * size - x, l[1] * size - y);
      for (let i = 2; i < l.length; i += 2) c.lineTo(l[i] * size - x, l[i + 1] * size - y);
    }
  };
  const fill = (ones, color) => { if (!ones.length) return; trace(ones); c.fillStyle = colors[color]; c.fill(); };
  const stroke = (ones, color, width, dash = []) => { if (!ones.length || width <= 0) return; trace(ones); c.strokeStyle = colors[color]; c.lineWidth = width; c.setLineDash(dash); c.stroke(); };
  const sorted = (ones, keys) => { const by = {}; for (const one of ones) { const to = keys(one); if (to) (by[to] ??= []).push(one); } return by; };
  c.lineJoin = "round";
  c.lineCap = "butt";
  c.fillStyle = colors.land;
  c.fillRect(0, 0, c.canvas.width, c.canvas.height);
  const areas = (name) => layer(name).filter((one) => one.kind === 3);
  const lands = sorted([...areas("landuse"), ...areas("landcover")], (one) => LANDS[one.class]);
  for (const color of ["town", "works", "farm", "care", "school", "ice", "sand", "grass", "wood"]) fill(lands[color] ?? [], color);
  if (z < 12) fill(areas("park").filter((one) => one.class === "national_park"), "grass");
  fill(areas("water").filter((w) => w.brunnel !== "tunnel"), "water");
  const streams = sorted((rough ? [] : layer("waterway")).filter((w) => w.brunnel !== "tunnel"), (w) => (w.class === "river" || w.class === "canal" ? "river" : z >= 13 && "stream"));
  stroke(streams.river ?? [], "water", wideAt([0.6, 1, 2, 5, 12], z));
  stroke(streams.stream ?? [], "water", wideAt([0, 0.4, 0.8, 2, 5], z));
  fill(areas("aeroway"), "air");
  for (const [kind, sizes] of [["taxiway", [0, 0.3, 1.5, 9, 40]], ["runway", [0, 1.5, 5, 32, 160]]]) stroke(layer("aeroway").filter((a) => a.kind === 2 && a.class === kind), "air", wideAt(sizes, z));
  if (z >= 14) fill(areas("building"), "house");

  const ways = rough ? [] : layer("transportation");
  fill(ways.filter((w) => w.kind === 3 && w.class !== "bridge" && w.subclass !== "platform"), "small");
  const lines = ways.filter((w) => w.kind === 2 && !/construction/.test(w.class));
  const of = sorted(lines, (w) => (w.class === "raceway" || w.class === "track" || w.class === "busway" ? "service" : w.class));
  c.globalAlpha = 0.4;
  if (z >= 9) stroke(of.ferry ?? [], "wet", 0.8, [4, 4]);
  const drawn = WAYS.filter(([name, from]) => z >= from && of[name]);
  // What runs below the ground is there and does not count: pale, and under everything.
  const hidden = (w) => w.brunnel === "tunnel";
  for (const [name, , color, sizes] of drawn) stroke(of[name].filter(hidden), color === "small" ? "edge" : color, wideAt(sizes, z) * 0.7);
  c.globalAlpha = 1;
  c.lineCap = "round";
  const open = drawn.map(([name, , color, sizes]) => [of[name].filter((w) => !hidden(w)), color, wideAt(sizes, z), name]);
  for (const [ones, , width, name] of open) if (name !== "path" && width >= 1.4) for (const ramp of [true, false]) stroke(ones.filter((w) => !!w.ramp === ramp), "edge", width * (ramp ? 0.6 : 1) + Math.min(2, 0.6 + width / 8));
  for (const [ones, color, width, name] of open) {
    if (name === "path") { c.lineCap = "butt"; stroke(ones, color, width, [3, 2]); c.lineCap = "round"; continue; }
    // Nobody sees a thin white line on a pale ground, so it takes the colour of the edge.
    const seen = width < 1.4 && color === "small" ? "edge" : color;
    stroke(ones.filter((w) => w.ramp), seen, width * 0.6);
    stroke(ones.filter((w) => !w.ramp), seen, width);
  }
  c.lineCap = "butt";
  const rails = [...(of.rail ?? []), ...(of.transit ?? [])].filter((w) => !hidden(w) && (z >= 14 || !w.service));
  stroke(rails, "rail", wideAt([0.5, 0.9, 1.4, 3, 6], z));
  if (z >= 13) stroke(rails, "land", wideAt([0, 0, 0.7, 1.8, 4], z), [6, 6]);
  const borders = sorted(layer("boundary").filter((b) => !b.maritime), (b) => (b.admin_level <= 2 && !b.disputed ? "land" : b.admin_level <= 4 && z >= 4 && "part"));
  stroke(borders.land ?? [], "border", z < 7 ? 1.1 : 1.8);
  stroke(borders.part ?? [], "border", 0.9, [5, 3]);
  c.setLineDash([]);
}

/** Whose names come first, how large, and in which look. The first that finds room stays. */
const PLACES = { country: [1, 15, 2, 8], state: [3, 12, 5, 9], province: [3, 12, 5, 10], city: [4, 14, 3, 15], town: [6, 13, 8, 16], village: [8, 12, 10.5, 17], suburb: [9, 12, 11.5, 17], quarter: [10, 11.5, 13, 18], neighbourhood: [12, 11, 14.5, 21], hamlet: [12, 11, 13, 21], isolated_dwelling: [14, 11, 15, 21], island: [9, 11.5, 9, 18], islet: [14, 11, 14, 21] };
const SIGHTS = { railway: 14, aerialway: 14, ferry_terminal: 14.5, hospital: 15.5, town_hall: 15.5, college: 15.5, attraction: 16, museum: 16, park: 16, school: 16, castle: 15, place_of_worship: 16.5, police: 16.5, post: 16.5, library: 16.5, lodging: 16.5, bus: 17.5, stadium: 15.5, zoo: 15, golf: 15 };
function namesIn(layer, z) {
  const names = [];
  const add = (one, weight, size, color, more) => { const text = calledOf(one); if (text) names.push({ text, weight, size, color, x: one.lines[0][0], y: one.lines[0][1], ...more }); };
  const inside = (one) => one.kind === 1 && one.lines[0] && one.lines[0][0] >= 0 && one.lines[0][0] < 1 && one.lines[0][1] >= 0 && one.lines[0][1] < 1;
  for (const one of layer("place").filter(inside)) {
    const [weight, size, from, to] = PLACES[one.class] ?? [];
    if (weight === undefined || z < from || z > to) continue;
    const rank = one.rank ?? 20;
    const large = one.class === "city" ? Math.max(0, 6 - rank) * 0.6 : 0;
    add(one, weight + rank / 40 - (one.capital === 2 ? 1 : 0), size + large, one.class === "island" || weight >= 9 ? "quiet" : "say", { bold: weight <= 6 });
  }
  for (const one of layer("water_name").filter(inside)) if (z >= 3) add(one, /ocean|sea/.test(one.class) ? 2 : 7, 12, "wet", { slanted: true });
  if (z >= 11) for (const one of layer("mountain_peak").filter(inside)) if (one.class === "peak" || one.class === "volcano") add(one, 7.5 + (one.rank ?? 5) / 20, 11, "quiet", { sign: "▲" });
  if (z >= 10) for (const one of layer("aerodrome_label").filter(inside)) if (one.class === "international" || z >= 12) add(one, 5, 11.5, "stop", { sign: "✈" });
  if (z >= 13.5) for (const one of layer("poi").filter(inside)) {
    const from = SIGHTS[one.class];
    const rank = one.rank ?? 99;
    if (from === undefined || z < from || (rank > 30 && z < 17.5) || (one.subclass === "clinic" && z < 17.5) || one.subclass === "subway_entrance") continue;
    const train = one.class === "railway" || one.class === "aerialway";
    add(one, train ? 5.5 + rank / 100 : 11 + from / 20 + rank / 100, train ? 12 : 11, train || one.class === "ferry_terminal" ? "stop" : "quiet", { sign: "•", bold: train });
  }
  if (z >= 12) for (const one of layer("transportation_name")) {
    if (one.kind !== 2 || !calledOf(one)) continue;
    const order = WAYS.findIndex(([name]) => name === one.class);
    if (order < 2 || z < WAYS[order][1] + 2.5) continue;
    for (const line of one.lines) names.push({ text: calledOf(one), weight: 10 + (7 - order) / 2, size: order > 3 ? 11.5 : 11, color: "quiet", line });
  }
  return names;
}
/** The longest piece of a line that is as good as straight, for a name to stand on. In pixels, from x, y, turned by angle. */
function straight(line, size) {
  let best = { long: 0 };
  for (let i = 0; i < line.length - 2; i += 2) {
    const [x, y] = [line[i] * size, line[i + 1] * size];
    const turn = Math.atan2(line[i + 3] * size - y, line[i + 2] * size - x);
    for (let j = i + 2; j < line.length; j += 2) {
      const [dx, dy] = [line[j] * size - x, line[j + 1] * size - y];
      const last = Math.atan2(line[j + 1] - line[j - 1], line[j] - line[j - 2]);
      if (Math.cos(last - turn) < 0.985) break;
      const long = Math.hypot(dx, dy);
      if (long > best.long) best = { long, x: x + dx / 2, y: y + dy / 2, angle: Math.atan2(dy, dx) };
    }
  }
  return best;
}

/** The ground as layers of a map: what lies there, in tiles, and over it the names, on one canvas, since they go over the edges of tiles. */
function groundOf(source, board) {
  const DEEPEST = 14;
  const SIZE = 512;
  const sharp = Math.min(2, devicePixelRatio || 1);
  /** The tiles as they came, those used last at the end. */
  const kept = new Map();
  const KEPT_MOST = 48;
  /** So many zooms farther out, a tile is no map of a place any more. */
  const ROUGH = 2;
  const bytesOf = source.file ? filed(source.file) : served(source.tiles);
  function tile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let one = kept.get(key);
    kept.delete(key);
    if (!one) {
      one = { up: 0 };
      one.ready = bytesOf(z, x, y).then(async (bytes) => {
        if (bytes || !z) return void (one.layer = tileOf(bytes ?? new ArrayBuffer(0)));
        // Outside of the area of a copy, what is seen from farther away has to do.
        const above = tile(z - 1, x >> 1, y >> 1);
        await above.ready;
        Object.assign(one, { layer: above.layer, up: above.up + 1 });
      });
      one.ready.catch(() => kept.delete(key));
    }
    kept.set(key, one);
    if (kept.size > KEPT_MOST) kept.delete(kept.keys().next().value);
    return one;
  }
  /**
   * Which tile of the server holds a tile of the map, and where in it. Beyond the deepest one, several share it. Ours are twice as wide as usual,
   * so theirs are of one zoom less.
   */
  const partOf = ({ x, y, z }) => { const by = 2 ** Math.max(0, z - 1 - DEEPEST); return { z: Math.min(z - 1, DEEPEST), x: Math.floor(x / by), y: Math.floor(y / by), by, left: (x % by) * SIZE, top: (y % by) * SIZE }; };
  let colors = {};
  let dark = null;
  /** What the page wears now is what the browser makes of a colour that has both. */
  function wear() {
    board.style.accentColor = "light-dark(#fff,#000)";
    const now = getComputedStyle(board).accentColor.replace(/\s/g, "") === "rgb(0,0,0)";
    board.style.accentColor = "";
    if (now === dark) return false;
    dark = now;
    colors = Object.fromEntries(Object.entries(GROUND).map(([name, both]) => [name, both[dark ? 1 : 0]]));
    board.classList.toggle("night1", dark);
    return true;
  }
  wear();

  const Ground = L.GridLayer.extend({
    // Each is drawn a pixel larger than its place, or a thin line shows between them on screens that divide pixels.
    createTile(at, done) {
      const canvas = h("canvas", { width: (SIZE + 1) * sharp, height: (SIZE + 1) * sharp });
      const part = partOf(at);
      const one = tile(part.z, part.x, part.y);
      canvas.again = () => {
        const c = canvas.getContext("2d");
        c.setTransform(sharp, 0, 0, sharp, 0, 0);
        const far = 2 ** one.up;
        paint(c, one.layer, at.z, SIZE * part.by * far, part.left + (part.x % far) * SIZE * part.by, part.top + (part.y % far) * SIZE * part.by, colors, one.up > ROUGH);
      };
      one.ready.then(() => { canvas.rough = one.up > ROUGH; canvas.again(); done(null, canvas); }, (e) => done(e, canvas));
      return canvas;
    },
  });
  const Names = L.Renderer.extend({
    _initContainer() { this._container = h("canvas", {}); this._container.style.zIndex = 2; },
    _updatePaths() {},
    _update() {
      if (this._map._animatingZoom && this._bounds) return;
      L.Renderer.prototype._update.call(this);
      const { min } = this._bounds;
      const { x: width, y: height } = this._bounds.getSize();
      const canvas = this._container;
      L.DomUtil.setPosition(canvas, min);
      Object.assign(canvas, { width: width * sharp, height: height * sharp });
      Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` });
      this.write(canvas.getContext("2d"), min, width, height);
    },
    write(c, min, width, height) {
      const zoom = this._map.getZoom();
      const from = this._map.getPixelOrigin().add(min);
      const level = Math.min(DEEPEST, Math.round(zoom) - 1);
      const size = SIZE * 2 ** (zoom - 1 - level);
      const around = 2 ** level;
      const names = [];
      c.setTransform(sharp, 0, 0, sharp, 0, 0);
      for (let ty = Math.floor(from.y / size); ty * size < from.y + height; ty++) for (let tx = Math.floor(from.x / size); tx * size < from.x + width; tx++) {
        const x = ((tx % around) + around) % around;
        const one = kept.get(`${level}/${x}/${ty}`);
        if (!one?.layer) continue;
        const far = 2 ** one.up;
        for (const name of namesIn(one.layer, zoom)) names.push({ ...name, wide: size * far, left: (tx - (x % far)) * size - from.x, top: (ty - (ty % far)) * size - from.y });
      }
      names.sort((a, b) => a.weight - b.weight);
      this.place(c, names, min, width, height);
    },
    /** Where the pins stand no name is written. */
    leave(boxes) { this.boxes = boxes; this._update(); },
    place(c, names, min, width, height) {
      const taken = (this.boxes ?? []).map(([a, b, x, y]) => [a - min.x, b - min.y, x - min.x, y - min.y]);
      const free = (box) => !taken.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1]);
      const said = new Map();
      const family = getComputedStyle(board).fontFamily;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.lineJoin = "round";
      for (const { text, line, left, top, wide: size, size: px, color, bold, slanted, sign, ...at } of names) {
        const spot = line ? straight(line, size) : { x: at.x * size, y: at.y * size, angle: 0 };
        const [x, y] = [spot.x + left, spot.y + top];
        if (!(x > -80 && y > -20 && x < width + 80 && y < height + 20)) continue;
        // One name does not stand twice next to itself: a road comes in pieces.
        if (said.get(text)?.some(([a, b]) => Math.hypot(a - x, b - y) < (line ? 260 : 120))) continue;
        c.font = `${slanted ? "italic " : ""}${bold ? 600 : 500} ${px}px ${family}`;
        const rows = line ? [text] : inRows(text);
        const long = Math.max(...rows.map((row) => c.measureText(row).width));
        if (line && spot.long < long + 8) continue;
        // Upright for whoever reads: never on its head.
        const angle = Math.abs(spot.angle) > Math.PI / 2 ? spot.angle + Math.PI : spot.angle;
        const tall = px * 1.2 * rows.length;
        const down = sign ? px * 0.6 + tall / 2 : 0;
        const boxes = line ? alongOf(x, y, angle, long, px) : [[x - long / 2 - 4, y - (sign ? px / 2 : tall / 2) - 2, x + long / 2 + 4, y + down + tall / 2 + 2]];
        if (!boxes.every(free)) continue;
        taken.push(...boxes);
        said.set(text, [...(said.get(text) ?? []), [x, y]]);
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.strokeStyle = colors.halo;
        c.lineWidth = 3.2;
        c.fillStyle = colors[color];
        const write = (what, dy) => { c.strokeText(what, 0, dy); c.fillText(what, 0, dy); };
        if (sign) write(sign, 0);
        rows.forEach((row, i) => write(row, down + (i - (rows.length - 1) / 2) * px * 1.2));
        c.restore();
      }
    },
  });
  const ground = new Ground({ tileSize: SIZE, minZoom: source.min, maxZoom: source.max, className: "ground2" });
  const names = new Names({ pane: "tilePane", padding: 0.15 });
  let soon = 0;
  ground.on("tileload", () => { cancelAnimationFrame(soon); soon = requestAnimationFrame(() => names._map && names._update()); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => setTimeout(() => {
    if (!wear()) return;
    board.querySelectorAll(".ground2 canvas").forEach((canvas) => canvas.again?.());
    names._update();
  }, 100));
  return { ground, names };
}
/** A long name in two rows: at the space nearest to its middle. */
function inRows(text) {
  if (text.length < 14) return [text];
  const spaces = [...text.matchAll(/ /g)].map((m) => m.index);
  if (!spaces.length) return [text];
  const cut = spaces.reduce((best, i) => (Math.abs(i - text.length / 2) < Math.abs(best - text.length / 2) ? i : best));
  return [text.slice(0, cut), text.slice(cut + 1)];
}
css.push(".ground2 canvas{width:513px!important;height:513px!important}");
/** What a slanting name takes, as small squares along it. */
const alongOf = (x, y, angle, wide, px) => { const n = Math.max(1, Math.ceil(wide / px)); return Array.from({ length: n }, (_, i) => { const far = ((i + 0.5) / n - 0.5) * wide; const [a, b] = [x + Math.cos(angle) * far, y + Math.sin(angle) * far]; return [a - px * 0.6, b - px * 0.6, a + px * 0.6, b + px * 0.6]; }); };
