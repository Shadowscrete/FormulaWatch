// Data feeds: ReplayFeed (historical session, local playback) and LiveFeed (polling).
import { get, isAuthenticated } from './api.js';
import { Store, ms } from './store.js';

const iso = (t) => new Date(t).toISOString();

class BaseFeed {
  constructor(session, { onStatus } = {}) {
    this.session = session;
    this.key = session.session_key;
    this.store = new Store(session);
    this.abort = new AbortController();
    this.onStatus = onStatus || (() => {});
    this.selected = null; // driver number for telemetry
    this.errors = 0;
  }

  req(endpoint, params = {}, priority = 0) {
    return get(endpoint, { session_key: this.key, ...params }, { priority, signal: this.abort.signal });
  }

  destroy() {
    this.abort.abort();
  }

  /** Load data that is small enough to fetch for the whole session. */
  async loadBase() {
    const s = this.store;
    const steps = [
      ['drivers', (r) => s.addDrivers(r)],
      ['race_control', (r) => s.addRaceControl(r)],
      ['laps', (r) => s.addLaps(r)],
      ['position', (r) => s.addPosition(r)],
      ['stints', (r) => s.setStints(r)],
      ['pit', (r) => s.addPits(r)],
      ['weather', (r) => s.addWeather(r)],
    ];
    let done = 0;
    this.onStatus({ loading: true, text: `Loading session data (0/${steps.length})` });
    await Promise.all(
      steps.map(([ep, apply]) =>
        this.req(ep, {}, 5)
          .then(apply)
          .catch((e) => {
            if (e.name === 'AbortError') throw e;
            console.warn(`[${ep}]`, e);
            this.lastError = e;
          })
          .finally(() => {
            done++;
            this.onStatus({ loading: done < steps.length, text: `Loading session data (${done}/${steps.length})` });
          }),
      ),
    );
  }

  setSelected(n) {
    this.selected = n;
  }
}

export class ReplayFeed extends BaseFeed {
  constructor(session, opts) {
    super(session, opts);
    this.mode = 'replay';
  }

  async init() {
    await this.loadBase();
    if (this.abort.signal.aborted) return;
    const s = this.store;
    this.req('session_result', {}, 1).then((r) => s.setResults(r)).catch(() => {});

    // Playback range: just before the first lap until just after the last lap ends.
    let start = s.earliestTime();
    let end = -Infinity;
    for (const laps of s.laps.values()) {
      for (const l of laps.values()) {
        if (!Number.isNaN(l.end)) end = Math.max(end, l.end);
        else if (!Number.isNaN(l.start)) end = Math.max(end, l.start + 120_000);
      }
    }
    const sStart = ms(this.session.date_start);
    const sEnd = ms(this.session.date_end);
    if (!Number.isFinite(start)) start = sStart;
    if (!Number.isFinite(end)) end = sEnd;
    // Include the formation / pre-lap phase for races, capped at 5 minutes.
    this.start = Math.max(start - 5 * 60_000, sStart - 10 * 60_000);
    this.end = end + 60_000;
    if (!(this.end > this.start)) throw new Error('No timing data available for this session yet.');
  }

  // High-frequency data is loaded in time windows around the playhead.
  // Measured (gzip): a 60s all-driver /location window ~2s, a 5 min /intervals window ~1s,
  // whereas the full-session /intervals payload takes 45s+. One all-driver request per window
  // also keeps us well inside the free tier's 30 req/min.
  windows(speed) {
    const look = (w) => Math.max(w, speed * 12_000);
    const out = [{ ep: 'location', w: 60_000, look: look(60_000), priority: 4 }];
    if (this.store.isRace) out.push({ ep: 'intervals', w: 5 * 60_000, look: look(5 * 60_000), priority: 3 });
    if (this.selected != null) out.push({ ep: 'car_data', w: 5 * 60_000, look: look(5 * 60_000), priority: 5, driver: this.selected });
    return out;
  }

  /** Make sure location / intervals / selected car data around the playhead are loaded. */
  ensure(t, speed) {
    const now = performance.now();
    if (this._lastEnsure && now - this._lastEnsure < 250) return;
    this._lastEnsure = now;
    for (const spec of this.windows(speed)) this.ensureRange(spec, t);

    // Free memory far behind the playhead.
    if (!this._lastPrune || Math.abs(t - this._lastPrune) > 60_000) {
      this._lastPrune = t;
      const cut = t - 10 * 60_000;
      for (const ser of [...this.store.location.values(), ...this.store.carData.values()]) ser.pruneBefore(cut);
      for (const r of this.ranges.values()) if (r.from < cut) r.from = Math.min(cut, r.next);
    }
  }

  get ranges() {
    return (this._ranges ||= new Map());
  }

  ensureRange({ ep, w, look, priority, driver }, t) {
    const key = `${ep}:${driver ?? 'all'}`;
    let r = this.ranges.get(key);
    // Seeked outside what we have (or have requested): restart the range at the playhead.
    if (!r || t < r.from || t > r.next + w) {
      if (r?.retryAt > Date.now()) return;
      r?.ctrl.abort();
      const from = Math.max(this.start, t - 3_000);
      r = { from, next: from, inflight: 0, ctrl: new AbortController() };
      this.ranges.set(key, r);
    }
    const signal = AbortSignal.any([this.abort.signal, r.ctrl.signal]);
    while (r.inflight < 3 && r.next < this.end && r.next < t + look) {
      const from = r.next;
      const to = Math.min(from + w, this.end);
      r.next = to;
      r.inflight++;
      const params = { session_key: this.key, 'date>=': iso(from), 'date<': iso(to) };
      if (driver != null) params.driver_number = driver;
      // The window containing the playhead jumps the queue.
      const p = from <= t ? priority + 2 : priority;
      get(ep, params, { priority: p, signal })
        .then((rows) => {
          if (ep === 'location') this.store.addLocation(rows);
          else if (ep === 'intervals') this.store.addIntervals(rows);
          else this.store.addCarData(rows);
        })
        .catch((e) => {
          if (e.name === 'AbortError') return;
          this.lastError = e;
          // Drop the range so it is rebuilt from the playhead after a short back-off.
          r.ctrl.abort();
          this.ranges.set(key, { from: Infinity, next: -Infinity, inflight: 0, ctrl: new AbortController(), retryAt: Date.now() + 5_000 });
        })
        .finally(() => r.inflight--);
    }
  }

  setSelected(n) {
    super.setSelected(n);
    for (const [k, r] of this.ranges) {
      if (k.startsWith('car_data:')) {
        r.ctrl.abort();
        this.ranges.delete(k);
      }
    }
  }

  /** Seeks are handled lazily by ensureRange(); nothing to do up front. */
  seek() {}

  destroy() {
    for (const r of this.ranges.values()) r.ctrl.abort();
    super.destroy();
  }
}

// Poll cadence (seconds) when authenticated; free tier is doubled to fit 30 req/min.
const CADENCE = {
  location: 5,
  position: 8,
  intervals: 8,
  car_data: 5,
  laps: 15,
  race_control: 10,
  pit: 30,
  stints: 30,
  weather: 60,
};

export class LiveFeed extends BaseFeed {
  constructor(session, opts) {
    super(session, opts);
    this.mode = 'live';
    this.cursor = {}; // endpoint -> last seen ISO date
    this.nextAt = {};
    this.busy = new Set();
    this.delay = 6_000;
  }

  async init() {
    await this.loadBase();
    if (this.abort.signal.aborted) return;
    const s = this.store;
    const lastOf = (series) => {
      let t = -Infinity;
      for (const x of series.values()) if (x.length) t = Math.max(t, x.last.t);
      return t;
    };
    const set = (k, t) => { if (Number.isFinite(t)) this.cursor[k] = iso(t); };
    set('position', lastOf(s.position));
    set('race_control', s.raceControl.last?.t);
    set('pit', s.pits.last?.t);
    set('weather', s.weather.last?.t);
    // Location and intervals are huge for a whole session — only start from a few seconds ago.
    this.cursor.location = iso(Date.now() - 20_000);
    this.cursor.intervals = iso(Date.now() - 60_000);
    this.start = ms(this.session.date_start);
    this.end = ms(this.session.date_end);
    this.timer = setInterval(() => this.poll(), 500);
    this.poll();
  }

  destroy() {
    clearInterval(this.timer);
    super.destroy();
  }

  setSelected(n) {
    super.setSelected(n);
    this.cursor.car_data = iso(Date.now() - 20_000);
    this.nextAt.car_data = 0;
  }

  poll() {
    const now = Date.now();
    const mult = isAuthenticated() ? 1 : 2;
    for (const [ep, sec] of Object.entries(CADENCE)) {
      if (ep === 'car_data' && this.selected == null) continue;
      if (this.busy.has(ep) || (this.nextAt[ep] || 0) > now) continue;
      this.nextAt[ep] = now + sec * mult * 1000;
      this.busy.add(ep);
      this.pollOne(ep).finally(() => this.busy.delete(ep));
    }
  }

  async pollOne(ep) {
    const s = this.store;
    const params = {};
    if (this.cursor[ep]) params['date>'] = this.cursor[ep];
    if (ep === 'car_data') params.driver_number = this.selected;
    if (ep === 'laps') {
      // Re-fetch the last couple of laps so in-progress laps get their durations.
      params['date_start>'] = iso(Date.now() - 6 * 60_000);
      delete params['date>'];
    }
    if (ep === 'stints') delete params['date>'];
    try {
      const rows = await this.req(ep, params, ep === 'location' ? 4 : 2);
      this.errors = 0;
      this.lastError = null;
      if (!rows.length) return;
      if (rows[0].date && ep !== 'laps') {
        let maxT = 0;
        for (const r of rows) maxT = Math.max(maxT, ms(r.date));
        this.cursor[ep] = iso(maxT);
      }
      ({
        location: () => s.addLocation(rows),
        position: () => s.addPosition(rows),
        intervals: () => s.addIntervals(rows),
        car_data: () => s.addCarData(rows),
        laps: () => s.addLaps(rows),
        race_control: () => s.addRaceControl(rows),
        pit: () => s.addPits(rows),
        stints: () => s.setStints(rows),
        weather: () => s.addWeather(rows),
      })[ep]();
      if (ep === 'location') {
        for (const ser of s.location.values()) ser.pruneBefore(Date.now() - 120_000);
      }
      if (ep === 'car_data') {
        for (const ser of s.carData.values()) ser.pruneBefore(Date.now() - 120_000);
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
      this.errors++;
      this.lastError = e;
    }
  }

  /** Playhead for live mode: wall clock minus a buffer, clamped to data we actually have. */
  playhead() {
    const want = Date.now() - this.delay;
    const latest = this.store.latestTime();
    if (Number.isFinite(latest) && latest < want - 30_000) return latest; // feed lagging
    return want;
  }
}

export function sessionIsLive(session, now = Date.now()) {
  const start = ms(session.date_start);
  const end = ms(session.date_end);
  return now >= start - 15 * 60_000 && now <= end + 30 * 60_000;
}
