main.append(h("style", {}, css.join("")));
const parts = views.map((view) => {
  const part = kinds[view.show](view);
  const el = h("section.view.fresh", {}, view.title && h("h2", {}, view.title), part.el);
  main.append(el);
  return { view, part, el };
});
let begun = false;
banto.show((data) => {
  // Once a record has gone, so has its place.
  for (const [key, { box }] of opened) if (!box.isConnected) opened.delete(key);
  for (const { view, part } of parts) part.show(data[view.key] ?? [], data.more.includes(view.key), data);
  // Bars and lines grow once. Whatever changes later is simply there.
  if (!begun) setTimeout(() => parts.forEach(({ el }) => el.classList.remove("fresh")), 900);
  begun = true;
  for (const { box, read } of opened.values()) if (box.isConnected) read();
});
