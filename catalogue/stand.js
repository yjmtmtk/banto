// Runs in the frame of a display before web/card.js. The day there is the day of the example, and what it fetches (the ground of the map) comes from
// the page around it, which holds a small piece.
(now) => {
  const Real = Date;
  const apart = now - Real.now();
  window.Date = class extends Real {
    constructor(...given) { given.length ? super(...given) : super(Real.now() + apart); }
    static now() { return Real.now() + apart; }
  };
  const ask = parent.postMessage.bind(parent);
  window.fetch = (url) => new Promise((yes) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => { port1.close(); yes(data ? new Response(data) : new Response(null, { status: 404 })); };
    ask({ fetch: String(url) }, "*", [port2]);
  });
}
