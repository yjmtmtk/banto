// What our own pages draw with. Data only ever goes in as text.
const main = document.querySelector("#page");
const words = JSON.parse(document.querySelector("#words").textContent);
const t = (key, values = {}) => words[key].replace(/\{(\w+)\}/g, (whole, name) => values[name] ?? whole);
const h = (tag, props, ...children) => {
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(props || {})) if (v !== null && v !== undefined && v !== false) k.startsWith("on") ? el.addEventListener(k.slice(2), v) : (el[k] = v);
  el.append(...children.flat(4).filter((c) => c !== null && c !== undefined && c !== false && c !== ""));
  return el;
};
