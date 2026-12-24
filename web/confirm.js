/**
 * Show and answer one confirmation, from any page you build. An ES module with no dependencies.
 *
 *   import { open } from "https://your-workspace.example/confirm.js";
 *   const request = await open("https://your-workspace.example/ask/ask_…");
 *   request.view.title;            // what to show: see docs/pages.md
 *   await request.approve();       // the device checks the person, unless it just did, then answers
 *
 * The workspace checks the passkey itself, and that the data still leads to the change that was shown,
 * so a page made with this can show things badly but cannot approve anything on its own.
 */
const base64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Posts JSON and returns the answer. A refusal is thrown, with its code and the message to show. */
export async function post(url, body, lang) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...(lang ? { "Accept-Language": lang } : {}) }, body: JSON.stringify(body) });
  const answer = await res.json();
  if (answer.error) throw Object.assign(new Error(), answer.error, { message: answer.error.text ?? answer.error.message });
  return answer;
}

/** Asks the device for a signature that shows the person is there. */
export async function prove(challenge, site = location.hostname) {
  const c = await navigator.credentials.get({ publicKey: { challenge: new TextEncoder().encode(challenge), rpId: site, userVerification: "required", timeout: 120000 } });
  return { id: c.id, clientData: base64(c.response.clientDataJSON), authData: base64(c.response.authenticatorData), signature: base64(c.response.signature) };
}

/** Opens one request. url is the link from the workspace; lang is a language tag, by default the browser's. */
export async function open(url, { lang } = {}) {
  const link = String(new URL(url, location.href));
  const request = {
    view: await post(link, {}, lang),
    approve: (options) => answer("approve", options),
    decline: (options) => answer("decline", options),
    /** Shows the parts the one who asked may not see. Only for someone who may decide. */
    reveal: () => answer("view"),
  };
  return request;

  async function answer(how, { note } = {}) {
    try {
      const proof = request.view.open ? { open: true } : { passkey: await prove(request.view.challenges[how], request.view.site) };
      return (request.view = { ...request.view, ...(await post(link, { answer: how, round: request.view.round, ...proof, ...(note ? { note } : {}) }, lang)) });
    } catch (e) {
      // A challenge works once, and the request may have changed meanwhile. Read it again before the next try.
      const fresh = await post(link, {}, lang).catch(() => null);
      // What was shown in full stays, unless it is another question by now.
      if (fresh) request.view = request.view.full && fresh.round === request.view.round && !fresh.open && fresh.state === "waiting" ? { ...request.view, open: false, site: fresh.site, challenges: fresh.challenges } : fresh;
      throw e;
    }
  }
}
