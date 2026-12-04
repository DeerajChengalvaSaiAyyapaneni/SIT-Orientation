// Microsoft Graph (app-only) helpers: Outlook email, OneDrive/SharePoint upload, Word -> PDF conversion.
import { Buffer } from 'node:buffer';

let cachedToken = null;

export function graphEnabled(env) {
  return !!(env.GRAPH_TENANT_ID && env.GRAPH_CLIENT_ID && env.GRAPH_CLIENT_SECRET && env.GRAPH_MAIL_FROM);
}

async function token(env) {
  if (cachedToken && cachedToken.exp > Date.now() + 60000) return cachedToken.value;
  const res = await fetch(`https://login.microsoftonline.com/${env.GRAPH_TENANT_ID}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GRAPH_CLIENT_ID,
      client_secret: env.GRAPH_CLIENT_SECRET,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }),
  });
  if (!res.ok) throw new Error(`Graph token failed: ${res.status} ${await res.text()}`);
  const j = await res.json();
  cachedToken = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return cachedToken.value;
}

async function graph(env, path, init = {}) {
  const t = await token(env);
  const res = await fetch(`https://graph.microsoft.com/v1.0/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${t}`, ...(init.headers || {}) },
  });
  if (!res.ok) throw new Error(`Graph ${path.split('?')[0]} failed: ${res.status} ${(await res.text()).slice(0, 400)}`);
  return res;
}

function driveBase(env) {
  if (env.GRAPH_DRIVE_ID) return `drives/${env.GRAPH_DRIVE_ID}`;
  return `users/${encodeURIComponent(env.GRAPH_MAIL_FROM)}/drive`;
}

const safe = (s) => String(s || '').replace(/[\\/:*?"<>|#%]+/g, '-').replace(/\s+/g, ' ').trim();

/** Upload (or overwrite) a file; returns { id, webUrl }. */
export async function uploadFile(env, folder, filename, bytes, mime) {
  const root = env.GRAPH_FOLDER || 'Orientation Portal';
  const path = [root, ...folder.map(safe), safe(filename)].map(encodeURIComponent).join('/');
  const res = await graph(env, `${driveBase(env)}/root:/${path}:/content?@microsoft.graph.conflictBehavior=replace`, {
    method: 'PUT', headers: { 'content-type': mime }, body: bytes,
  });
  const j = await res.json();
  return { id: j.id, webUrl: j.webUrl };
}

/** Word -> PDF using Microsoft's own renderer (same output as Word). */
export async function convertToPdf(env, itemId) {
  const res = await graph(env, `${driveBase(env)}/items/${itemId}/content?format=pdf`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Send an Outlook email from GRAPH_MAIL_FROM. attachments: [{ name, mime, bytes }] */
export async function sendMail(env, { to, subject, html, attachments = [] }) {
  const recipients = (Array.isArray(to) ? to : String(to).split(/[;,]/)).map((s) => s.trim()).filter(Boolean);
  if (!recipients.length) throw new Error('No recipients configured');
  await graph(env, `users/${encodeURIComponent(env.GRAPH_MAIL_FROM)}/sendMail`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: 'HTML', content: html },
        toRecipients: recipients.map((address) => ({ emailAddress: { address } })),
        attachments: attachments.map((a) => ({
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: a.name, contentType: a.mime,
          contentBytes: Buffer.from(a.bytes).toString('base64'),
        })),
      },
      saveToSentItems: true,
    }),
  });
}

export function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}
