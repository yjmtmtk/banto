/**
 * Answers what a display asks for, from what a workspace said when the catalogue was made. There is no workspace behind the page, so what depends on
 * what somebody does was asked beforehand: every record that can be opened, and all that lies in the months one can turn to.
 *
 * known: { rows } always the same, { by: { id: rows } } for one record, or { rows, from, to, whole } for what lies in a window of time.
 */
export function answer(known, input = {}, offset = "+09:00") {
  if (known.by) return known.by[input.id] ?? [];
  if (known.from && input.from) {
    const at = (v) => (/^\d{4}-\d\d-\d\d$/.test(v) ? Date.parse(`${v}T00:00:00${offset}`) : Date.parse(v));
    const [from, to] = [at(input.from), at(input.to)];
    const ends = (r) => { const end = r[known.to]; return end === null || end === undefined || (known.whole ? at(end) >= from : at(end) > from); };
    return known.rows.filter((r) => at(r[known.from]) < to && (known.to ? ends(r) : at(r[known.from]) >= from));
  }
  if (input.q) return known.rows.filter((r) => JSON.stringify(Object.values(r)).toLowerCase().includes(String(input.q).toLowerCase()));
  return input.after ? [] : known.rows;
}
