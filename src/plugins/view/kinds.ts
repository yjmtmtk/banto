/** One way to show something. What it takes besides show, of, where and title stands here and nowhere else, so what an AI reads, what is refused and what the page loads agree. */
export interface Kind {
  /** What it is good for, and what to give it. An AI that got it wrong reads this. */
  say: string;
  takes: string[];
  /** The files in web/view/ that draw it. The page brings no others. */
  parts: Part[];
  /** It needs no wide page. */
  narrow?: true;
}
export type Part = "figures" | "records" | "days" | "compare" | "shares" | "trend" | "spread" | "flow" | "lists" | "states" | "plans" | "trees" | "paper" | "maps" | "leaflet" | "ground" | "streets";

const one = ["fields", "with"];
const many = ["fields", "sort", "limit", "with"];
const sum = ["by", "measures", "unit", "limit"];

/** All of them, by what somebody wants to know. The order is the one an AI reads them in. */
export const PURPOSES = {
  "one or a few figures": {
    numbers: { say: "large figures: measures, and than to compare, such as { \"Last month\": condition }", takes: ["measures", "unit", "than"], parts: ["figures"], narrow: true },
    gauge: { say: "one figure on a dial against a goal: one measure, goal a number or an expression such as sum(budget)", takes: ["measures", "unit", "goal"], parts: ["compare"], narrow: true },
    countdown: { say: "how many days are left until each date, the nearest first: by is a date field", takes: ["by", ...many], parts: ["lists"], narrow: true },
  },
  "compare amounts": {
    bars: { say: "a bar for each: by, one measure, split for the parts of a bar", takes: [...sum, "split", "sort"], parts: ["figures"], narrow: true },
    columns: { say: "standing bars for a few short names: by, one measure, split", takes: [...sum, "split", "sort"], parts: ["figures"] },
    dumbbell: { say: "two figures of each on one line, such as this year and last: by, two measures", takes: [...sum, "sort"], parts: ["compare"], narrow: true },
    targets: { say: "a bar for each with a mark where it should be: by, two measures, what is and what should be", takes: [...sum, "sort"], parts: ["compare"], narrow: true },
    movers: { say: "what went up and what went down: by, one measure, where for now, than for then", takes: [...sum, "than"], parts: ["compare"], narrow: true },
    slope: { say: "a line for each from then to now: by, one measure, where for now, than for then", takes: [...sum, "than"], parts: ["compare"], narrow: true },
    podium: { say: "the first three on a podium and the others below: by, one measure", takes: sum, parts: ["compare"], narrow: true },
    pareto: { say: "the few that make up most (ABC analysis): by, one measure", takes: sum, parts: ["compare"], narrow: true },
    radar: { say: "strengths and weaknesses on 3 to 8 axes: by for the axes, one measure, split for up to 3 to compare", takes: [...sum, "split"], parts: ["figures", "compare"], narrow: true },
    pyramid: { say: "two sides against each other, such as age groups of men and women: by for the rows, split with two values", takes: [...sum, "split"], parts: ["figures", "compare"], narrow: true },
    likert: { say: "answers from bad to good on both sides of a middle: by is the question, split the answer, a select field in order", takes: [...sum, "split"], parts: ["figures", "compare"], narrow: true },
    pictogram: { say: "a row of pictures for each: by, one measure, icon a sign such as 🍎, step how much one stands for", takes: [...sum, "icon", "step"], parts: ["compare"], narrow: true },
    bubbles: { say: "circles as large as the amount: by, one measure", takes: sum, parts: ["shares"], narrow: true },
    words: { say: "words as large as they are frequent, such as tags: by", takes: sum, parts: ["shares"], narrow: true },
    matrix: { say: "figures by two things: by for the rows, across for the columns, one measure", takes: [...sum, "across"], parts: ["figures"] },
  },
  "parts of a whole": {
    pie: { say: "shares in a ring: by, one measure", takes: sum, parts: ["shares"], narrow: true },
    waffle: { say: "shares as 100 squares: by, one measure", takes: sum, parts: ["shares"], narrow: true },
    treemap: { say: "many shares as areas: by, one measure, split for groups", takes: [...sum, "split"], parts: ["shares"], narrow: true },
    sunburst: { say: "shares in two rings: by inside, split outside, one measure", takes: [...sum, "split"], parts: ["shares"], narrow: true },
    mosaic: { say: "shares in both directions: by for the widths, split for the heights, one measure", takes: [...sum, "split"], parts: ["figures", "shares"], narrow: true },
    waterfall: { say: "what adds to a sum and what takes from it: by and one measure, or up to 8 measures as steps, such as sum(sales) and sum(-cost)", takes: [...sum, "sort"], parts: ["compare"], narrow: true },
  },
  "over time": {
    line: { say: "by is a time such as month(day), up to 3 measures, split", takes: [...sum, "split"], parts: ["figures"] },
    area: { say: "a total and its parts over time: by is a time, one measure, split", takes: [...sum, "split"], parts: ["figures", "trend"] },
    shares: { say: "how shares change: by is a time, one measure, split", takes: [...sum, "split"], parts: ["figures", "trend"] },
    cumulative: { say: "a running total: by is a time, one measure, split, goal a number", takes: [...sum, "split", "goal"], parts: ["figures", "trend"] },
    years: { say: "month by month, this year over earlier ones: by is a date field, one measure", takes: ["by", "measures", "unit"], parts: ["figures", "trend"] },
    control: { say: "whether a value stays within its usual limits: by is a time, one measure", takes: sum, parts: ["figures", "trend"] },
    candles: { say: "open, high, low and close of each day: by is a date field, open, high, low, close number fields", takes: ["by", "open", "high", "low", "close", "unit"], parts: ["figures", "trend"] },
    sparks: { say: "a small line for each of many: by is a time, split what the lines are of, one measure", takes: [...sum, "split"], parts: ["figures", "trend"] },
    bump: { say: "how the ranking changes: by is a time, split who is ranked, one measure", takes: [...sum, "split"], parts: ["figures", "trend"] },
    heatmap: { say: "a year of days, the more the darker: by is a date field, one measure", takes: ["by", "measures", "unit"], parts: ["trend"] },
    punchcard: { say: "the busy hours of a week: by is a time field, one measure", takes: ["by", "measures", "unit"], parts: ["trend"] },
    cohort: { say: "how many come back month after month: from is the first date, such as customer.joined, by the date of what happened, one measure", takes: ["from", "by", "measures", "unit"], parts: ["figures", "trend"] },
  },
  "how numbers are spread": {
    histogram: { say: "how often which size occurs: by is a number field, step the width of a column", takes: ["by", "step", "measures", "unit"], parts: ["figures", "spread"] },
    boxes: { say: "the middle and the range of each group: by is what to group by, value a number field", takes: ["by", "value", "unit"], parts: ["figures", "spread"], narrow: true },
    strip: { say: "each record as a dot, by group: by, value a number field", takes: ["by", "value", "unit", ...one], parts: ["figures", "spread"], narrow: true },
    scatter: { say: "whether two numbers go together: x and y are number fields, size and color", takes: ["x", "y", "size", "color", ...one], parts: ["figures", "spread"] },
  },
  "steps and flows": {
    funnel: { say: "how many get from step to step: by is a select field, steps its values in order, without those that are no step, such as lost", takes: ["by", "steps", "measures", "unit"], parts: ["flow"], narrow: true },
    sankey: { say: "how much goes from where to where: by, across, one measure", takes: [...sum, "across"], parts: ["flow"] },
    flow: { say: "work in the order it depends on: after is the field that refers to what comes before, color", takes: ["after", "color", ...one], parts: ["flow"] },
  },
  "records": {
    table: { say: "records in rows: fields, sort, limit", takes: many, parts: ["records"] },
    cards: { say: "a block for each: fields, image a file field", takes: ["image", ...many], parts: ["records"], narrow: true },
    list: { say: "short lines under headings: by is what the headings are, fields", takes: ["by", ...many], parts: ["lists"], narrow: true },
    record: { say: "one in full, where says which, with the collections that belong to it", takes: ["sort", "limit", "with"], parts: ["records"] },
    paper: { say: "one as a document, such as an invoice: where says which, with its lines, sum the field to total", takes: ["with", "sum", "unit"], parts: ["paper"] },
    compare: { say: "2 to 6 side by side, with what differs: where says which, fields", takes: many, parts: ["lists"] },
    feed: { say: "newest first, with long text and pictures: by is a date field", takes: ["by", "fields", "limit", "with"], parts: ["records"] },
    history: { say: "all that happened to one record, over several collections: where says which, with such as [\"calls\", \"orders\"]", takes: ["with"], parts: ["lists"], narrow: true },
    timeline: { say: "milestones in their order: by is a date field, fields, color", takes: ["by", "color", ...many], parts: ["lists"], narrow: true },
    contacts: { say: "people with phone and mail: fields, the name first, by for the headings", takes: ["by", "image", ...many], parts: ["lists"], narrow: true },
    menu: { say: "names with prices: by is what the headings are, value the price, image", takes: ["by", "value", "unit", "image", ...many], parts: ["lists"], narrow: true },
    reviews: { say: "what people wrote, with stars: value is the number of stars, fields, the text first", takes: ["value", ...many], parts: ["lists"], narrow: true },
    faq: { say: "questions that open to their answers: fields, the question first, by for the headings", takes: ["by", ...many], parts: ["lists"], narrow: true },
    gallery: { say: "pictures first: image a file field, fields", takes: ["image", ...many], parts: ["lists"] },
    slides: { say: "one after the other in large, for a screen on the wall: image, fields, step the seconds until the next", takes: ["image", "step", ...many], parts: ["lists"] },
    pairs: { say: "before and after, one picture over the other: image and image2 are file fields", takes: ["image", "image2", ...many], parts: ["lists"] },
  },
  "how things stand": {
    board: { say: "a column for each state: by is a select field, fields", takes: ["by", ...many], parts: ["records"] },
    swimlanes: { say: "a board with a row for each person or project: by is a select field, lane", takes: ["by", "lane", "fields", "sort", "with"], parts: ["states"] },
    progress: { say: "how much of a goal: value a number field, goal a number field or a number", takes: ["value", "goal", "unit", ...many], parts: ["records"], narrow: true },
    checklist: { say: "what is done and what is not: value is a yes/no field, by for the headings", takes: ["by", "value", ...many], parts: ["states"], narrow: true },
    deadlines: { say: "overdue, today, this week, later: by is a date field, where without what is done", takes: ["by", ...many], parts: ["states"], narrow: true },
    levels: { say: "stock against its least: value a number field, low and goal number fields or numbers, the emptiest first", takes: ["value", "low", "goal", "unit", ...many], parts: ["states"], narrow: true },
    plan: { say: "every seat, room or table with its state: color is a select or yes/no field, by puts them in groups such as floors, row and column are number fields that say where each one is", takes: ["by", "color", "row", "column", ...one], parts: ["states"] },
    queue: { say: "large numbers for a screen on the wall, such as who is called: by is a select field, steps the values to show", takes: ["by", "steps", "fields", "sort"], parts: ["states"] },
  },
  "dates and hours": {
    calendar: { say: "a month: by is a date field, to or until for what takes several days, color", takes: ["by", "to", "until", "color", ...one], parts: ["days"] },
    agenda: { say: "what comes next, day by day: by is a date field, color", takes: ["by", "color", ...many], parts: ["plans"], narrow: true },
    year: { say: "twelve months with their days in color: from, to, color", takes: ["from", "to", "until", "color", ...one], parts: ["days", "plans"] },
    week: { say: "seven days by the hour: from and to are time fields, color", takes: ["from", "to", "color", ...one], parts: ["days"] },
    day: { say: "one day by the hour with a column for each person or room: from, to, lane, color", takes: ["from", "to", "lane", "color", ...one], parts: ["days", "plans"] },
    planner: { say: "who does what on which day, such as a list of shifts: by is a date field, lane, color, span week or month", takes: ["by", "lane", "color", "span", ...one], parts: ["days", "plans"] },
    attendance: { say: "a mark for each person and day, with sums: by is a date field, lane, color is a select or yes/no field", takes: ["by", "lane", "color", "span", ...one], parts: ["days", "plans"] },
    timetable: { say: "the same every week: by is the weekday, 1 for Monday, row the hour or period, color", takes: ["by", "row", "color", ...one], parts: ["plans"] },
    gantt: { say: "bars over time: from and to (the last day) or until (free again from then on), lane whom or what they belong to, span day, week, month, quarter or year, color, value and goal fill the bars, after draws lines from what comes before", takes: ["from", "to", "until", "lane", "span", "color", "value", "goal", "after", ...one], parts: ["days"] },
  },
  "what belongs to what": {
    tree: { say: "what stands under what: parent refers to the same collection, value a number field to add up", takes: ["parent", "value", "unit", ...one], parts: ["trees"], narrow: true },
    org: { say: "the same as boxes from top to bottom, such as an organisation: parent, image", takes: ["parent", "image", ...one], parts: ["trees"] },
    mindmap: { say: "the same as branches from the middle: parent", takes: ["parent", ...one], parts: ["trees"] },
    network: { say: "who is connected with whom: by and across, two references or fields, one measure for how much", takes: [...sum, "across"], parts: ["trees"] },
  },
  "places": {
    japan: { say: "the prefectures, the more the darker: by is the prefecture, one measure", takes: ["by", "measures", "unit"], parts: ["maps"] },
    usa: { say: "the states, the more the darker: by is the state, one measure", takes: ["by", "measures", "unit"], parts: ["maps"] },
    map: { say: "pins on a map with streets, once map is in the settings of the plugin: x is the longitude, y the latitude, both number fields, color, route a field in whose order they are numbered and joined, such as the time of a delivery", takes: ["x", "y", "color", "route", ...one], parts: ["leaflet", "ground", "streets"] },
    places: { say: "points where they lie, without streets: x is the longitude, y the latitude, both number fields, color", takes: ["x", "y", "color", ...one], parts: ["maps"] },
  },
  "to print or to scan": {
    labels: { say: "labels with a QR code: code is the field in the code, fields, value the price", takes: ["code", "value", "unit", ...many], parts: ["paper"] },
    ticket: { say: "one large ticket or card with a QR code: where says which, code, image, fields", takes: ["code", "image", ...many], parts: ["paper"], narrow: true },
  },
} as const satisfies Record<string, Record<string, Kind>>;

type Purposes = typeof PURPOSES;
export type Show = { [P in keyof Purposes]: keyof Purposes[P] }[keyof Purposes];
export const KINDS = Object.assign({}, ...Object.values(PURPOSES)) as Record<Show, Kind>;
export const usage = (show: Show): string => `${show}: ${KINDS[show].say}. It takes ${[...EACH.slice(1), ...KINDS[show].takes].join(", ")}`;
export const EACH = ["show", "of", "where", "title"];
