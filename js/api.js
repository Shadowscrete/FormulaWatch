// OpenF1 API client with a client-side rate limiter and optional bearer auth.
// Free tier: 3 req/s and 30 req/min. Authenticated (sponsor) tier: 6 req/s, 60 req/min.

const BASE = 'https://api.openf1.org/v1';
const TOKEN_KEY = 'fw.token';

const LIMITS = {
  free: { perSecond: 3, perMinute: 30 },
  auth: { perSecond: 6, perMinute: 60 },
};

let token = loadToken();
const sent = []; // timestamps of recent requests
const queue = [];
let pumping = false;
const listeners = new Set();

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function loadToken() {
  try {
    const raw = sessionStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const t = JSON.parse(raw);
    return t.expires > Date.now() ? t : null;
  } catch {
    return null;
  }
}

export function isAuthenticated() {
  if (token && token.expires <= Date.now()) token = null;
  return !!token;
}

export async function login(username, password) {
  const res = await fetch('https://api.openf1.org/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.detail || `Login failed (${res.status})`);
  const ttl = Number(body.expires_in || 3600) * 1000;
  token = { value: body.access_token, expires: Date.now() + ttl - 60_000 };
  try { sessionStorage.setItem(TOKEN_KEY, JSON.stringify(token)); } catch {}
  return token;
}

export function logout() {
  token = null;
  try { sessionStorage.removeItem(TOKEN_KEY); } catch {}
}

/** Subscribe to request activity: fn({ pending, lastError }) */
export function onActivity(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit(extra = {}) {
  for (const fn of listeners) fn({ pending: queue.length, ...extra });
}

function limits() {
  return isAuthenticated() ? LIMITS.auth : LIMITS.free;
}

function waitTime() {
  const now = Date.now();
  while (sent.length && now - sent[0] > 60_000) sent.shift();
  const { perSecond, perMinute } = limits();
  let wait = 0;
  const lastSec = sent.filter((t) => now - t < 1000);
  if (lastSec.length >= perSecond) wait = Math.max(wait, 1000 - (now - lastSec[0]) + 20);
  if (sent.length >= perMinute) wait = Math.max(wait, 60_000 - (now - sent[0]) + 20);
  return wait;
}

async function pump() {
  if (pumping) return;
  pumping = true;
  while (queue.length) {
    const wait = waitTime();
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    // Highest priority first, FIFO within a priority.
    queue.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
    const job = queue.shift();
    if (job.signal?.aborted) {
      job.reject(new DOMException('Aborted', 'AbortError'));
      continue;
    }
    sent.push(Date.now());
    emit();
    run(job);
  }
  pumping = false;
}

async function run(job) {
  try {
    const headers = { Accept: 'application/json' };
    if (isAuthenticated()) headers.Authorization = `Bearer ${token.value}`;
    const res = await fetch(job.url, { headers, signal: job.signal });
    if (res.status === 429 && job.retries < 3) {
      job.retries++;
      sent.push(Date.now(), Date.now()); // penalise the bucket a bit
      setTimeout(() => enqueue(job), 2000 * job.retries);
      return;
    }
    const body = await res.json().catch(() => null);
    if (res.status === 404 && body?.detail === 'No results found.') return job.resolve([]);
    if (!res.ok) {
      const msg = body?.detail || body?.error || `HTTP ${res.status}`;
      throw new ApiError(res.status, typeof msg === 'string' ? msg : JSON.stringify(msg));
    }
    job.resolve(Array.isArray(body) ? body : body ? [body] : []);
    emit();
  } catch (err) {
    if (err.name !== 'AbortError') emit({ lastError: err });
    job.reject(err);
  }
}

let seq = 0;
function enqueue(job) {
  queue.push(job);
  pump();
}

/**
 * GET an OpenF1 endpoint.
 * params: object whose keys may include comparison operators, e.g. { 'date>': iso, session_key: 123 }
 */
export function get(endpoint, params = {}, { priority = 0, signal } = {}) {
  const parts = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const m = /^(.*?)(>=|<=|>|<)$/.exec(k);
    const key = encodeURIComponent(m ? m[1] : k);
    const op = m ? m[2] : '=';
    parts.push(`${key}${op}${encodeURIComponent(v)}`);
  }
  const url = `${BASE}/${endpoint}${parts.length ? '?' + parts.join('&') : ''}`;
  return new Promise((resolve, reject) => {
    enqueue({ url, priority, signal, resolve, reject, retries: 0, seq: seq++ });
  });
}

/** Circuit outline from MultiViewer (same coordinate space as OpenF1 /location). */
export async function getCircuit(circuitKey, year) {
  try {
    const res = await fetch(`https://api.multiviewer.app/api/v1/circuits/${circuitKey}/${year}`);
    if (!res.ok) return null;
    const j = await res.json();
    if (!Array.isArray(j.x) || !j.x.length) return null;
    return { x: j.x, y: j.y, rotation: j.rotation || 0, corners: j.corners || [] };
  } catch {
    return null;
  }
}
