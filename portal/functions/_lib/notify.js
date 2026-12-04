// Teams (Workflows webhook) and generic Power Automate flow notifications.
import { toBase64 } from './graph.js';

/** Post an Adaptive Card to a Teams channel/chat through a Teams "Workflows" webhook URL. */
export async function postTeamsCard(url, { title, facts = [], text = '', actions = [] }) {
  const card = {
    type: 'AdaptiveCard', $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', version: '1.4',
    body: [
      { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true },
      ...(text ? [{ type: 'TextBlock', text, wrap: true }] : []),
      { type: 'FactSet', facts: facts.filter((f) => f.value).map((f) => ({ title: f.title, value: String(f.value) })) },
    ],
    actions: actions.map((a) => ({ type: 'Action.OpenUrl', title: a.title, url: a.url })),
  };
  const res = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: card }] }),
  });
  if (!res.ok && res.status !== 202) throw new Error(`Teams webhook ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

/** POST a JSON payload (with the files base64-encoded) to a Power Automate "When an HTTP request is received" flow. */
export async function postFlow(url, payload, files = []) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...payload, files: files.map((f) => ({ name: f.name, contentType: f.mime, contentBase64: toBase64(f.bytes) })) }),
  });
  if (!res.ok && res.status !== 202) throw new Error(`Flow ${res.status}: ${(await res.text()).slice(0, 300)}`);
}
