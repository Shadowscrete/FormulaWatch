// In-memory store of session data plus "state at time t" derivation.

export const ms = (iso) => (iso ? Date.parse(iso) : NaN);

/** Sorted-by-time series of rows; each row gets a numeric `t` (ms). */
export class Series {
  constructor() {
    this.ts = [];
    this.rows = [];
  }
  get length() {
    return this.rows.length;
  }
  get last() {
    return this.rows[this.rows.length - 1];
  }
  add(rows) {
    if (!rows.length) return;
    const lastT = this.ts.length ? this.ts[this.ts.length - 1] : -Infinity;
    let ordered = true;
    let prev = lastT;
    for (const r of rows) {
      if (r.t < prev) ordered = false;
      prev = r.t;
    }
    if (ordered) {
      for (const r of rows) {
        this.ts.push(r.t);
        this.rows.push(r);
      }
      return;
    }
    // Merge, dropping exact-time duplicates.
    const all = this.rows.concat(rows).sort((a, b) => a.t - b.t);
    this.rows = [];
    this.ts = [];
    for (const r of all) {
      if (this.ts.length && this.ts[this.ts.length - 1] === r.t) continue;
      this.rows.push(r);
      this.ts.push(r.t);
    }
  }
  /** Index of last row with t <= time, or -1. */
  index(time) {
    const ts = this.ts;
    let lo = 0;
    let hi = ts.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] <= time) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  }
  at(time) {
    const i = this.index(time);
    return i >= 0 ? this.rows[i] : undefined;
  }
  /** Rows with t <= time (a prefix). */
  until(time) {
    return this.rows.slice(0, this.index(time) + 1);
  }
  pruneBefore(time) {
    const i = this.index(time);
    if (i > 0) {
      this.rows.splice(0, i);
      this.ts.splice(0, i);
    }
  }
  pruneAfter(time) {
    const i = this.index(time);
    this.rows.length = i + 1;
    this.ts.length = i + 1;
  }
}

const groupBy = (rows, key) => {
  const m = new Map();
  for (const r of rows) {
    const k = r[key];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
};

const withT = (rows, field = 'date') => {
  const out = [];
  for (const r of rows) {
    const t = ms(r[field]);
    if (!Number.isNaN(t)) out.push({ ...r, t });
  }
  return out;
};

export class Store {
  constructor(session) {
    this.session = session;
    this.drivers = new Map(); // number -> driver
    this.position = new Map(); // number -> Series
    this.intervals = new Map();
    this.location = new Map();
    this.carData = new Map();
    this.laps = new Map(); // number -> Map(lap_number -> lap)
    this.stints = new Map(); // number -> stints[]
    this.pits = new Series();
    this.raceControl = new Series();
    this.weather = new Series();
    this.results = new Map();
    this.version = 0;
  }

  get isRace() {
    const s = this.session;
    return /^(race|sprint)$/i.test(s.session_name || '') || /^race$/i.test(s.session_type || '');
  }

  bump() {
    this.version++;
  }

  series(map, n) {
    let s = map.get(n);
    if (!s) map.set(n, (s = new Series()));
    return s;
  }

  addDrivers(rows) {
    for (const d of rows) {
      this.drivers.set(d.driver_number, {
        number: d.driver_number,
        code: d.name_acronym || String(d.driver_number),
        name: d.full_name || d.broadcast_name || `#${d.driver_number}`,
        first: d.first_name || '',
        last: d.last_name || d.broadcast_name || '',
        team: d.team_name || '',
        colour: d.team_colour ? `#${d.team_colour}` : '#888888',
        headshot: d.headshot_url || null,
      });
    }
    this.bump();
  }

  ensureDriver(n) {
    if (!this.drivers.has(n)) {
      this.drivers.set(n, {
        number: n, code: String(n), name: `#${n}`, first: '', last: `#${n}`,
        team: '', colour: '#888888', headshot: null,
      });
    }
  }

  addTimed(map, rows) {
    for (const [n, list] of groupBy(withT(rows), 'driver_number')) {
      if (n == null) continue;
      this.ensureDriver(n);
      this.series(map, n).add(list);
    }
    this.bump();
  }

  addPosition(rows) { this.addTimed(this.position, rows); }
  addIntervals(rows) { this.addTimed(this.intervals, rows); }
  addLocation(rows) { this.addTimed(this.location, rows); }
  addCarData(rows) { this.addTimed(this.carData, rows); }

  addLaps(rows) {
    for (const l of rows) {
      const n = l.driver_number;
      this.ensureDriver(n);
      if (!this.laps.has(n)) this.laps.set(n, new Map());
      const start = ms(l.date_start);
      const end = l.lap_duration != null && !Number.isNaN(start) ? start + l.lap_duration * 1000 : NaN;
      this.laps.get(n).set(l.lap_number, { ...l, start, end });
    }
    this.bump();
  }

  setStints(rows) {
    this.stints = new Map();
    for (const [n, list] of groupBy(rows, 'driver_number')) {
      this.stints.set(n, list.sort((a, b) => a.stint_number - b.stint_number));
    }
    this.bump();
  }

  addPits(rows) { this.pits.add(withT(rows)); this.bump(); }
  addRaceControl(rows) { this.raceControl.add(withT(rows)); this.bump(); }
  addWeather(rows) { this.weather.add(withT(rows)); this.bump(); }
  setResults(rows) {
    this.results = new Map(rows.map((r) => [r.driver_number, r]));
    this.bump();
  }

  /** Latest timestamp we have for any timing data (used for live mode). */
  latestTime() {
    let t = -Infinity;
    for (const s of this.position.values()) if (s.length) t = Math.max(t, s.last.t);
    for (const s of this.location.values()) if (s.length) t = Math.max(t, s.last.t);
    return t;
  }

  /** Earliest timestamp of meaningful timing data. */
  earliestTime() {
    let t = Infinity;
    for (const laps of this.laps.values()) {
      for (const l of laps.values()) if (!Number.isNaN(l.start)) t = Math.min(t, l.start);
    }
    return t;
  }

  /** Interpolated {x, y} for a driver at time t, or null. */
  locationAt(n, t) {
    const s = this.location.get(n);
    if (!s || !s.length) return null;
    const i = s.index(t);
    if (i < 0) return null;
    const a = s.rows[i];
    const b = s.rows[i + 1];
    if (t - a.t > 5000 && !b) return null; // stale
    if (!b || b.t - a.t > 3000) return { x: a.x, y: a.y };
    const k = (t - a.t) / (b.t - a.t);
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  }

  /** Full timing snapshot at time t. */
  snapshot(t) {
    const isRace = this.isRace;
    const rows = [];
    let fastest = null;

    const pitsSoFar = this.pits.until(t + 30 * 60_000);
    const pitCount = new Map();
    const inPit = new Set();
    for (const p of pitsSoFar) {
      if (p.t <= t) pitCount.set(p.driver_number, (pitCount.get(p.driver_number) || 0) + 1);
      // OpenF1 stamps a pit record at pit-lane exit; lane_duration is the time spent before that.
      const lane = (p.lane_duration ?? p.pit_duration ?? 0) * 1000;
      if (lane && t >= p.t - lane && t <= p.t) inPit.add(p.driver_number);
    }

    for (const d of this.drivers.values()) {
      const n = d.number;
      const pos = this.position.get(n)?.at(t);
      const iv = this.intervals.get(n)?.at(t);
      const laps = this.laps.get(n);
      let currentLap = 0;
      let last = null;
      let best = null;
      const bestSectors = [null, null, null];
      if (laps) {
        for (const l of laps.values()) {
          if (!Number.isNaN(l.start) && l.start <= t && l.lap_number > currentLap) currentLap = l.lap_number;
          if (!Number.isNaN(l.end) && l.end <= t) {
            if (!last || l.lap_number > last.lap_number) last = l;
            if (l.lap_duration && (!best || l.lap_duration < best.lap_duration)) best = l;
            ['duration_sector_1', 'duration_sector_2', 'duration_sector_3'].forEach((k, i) => {
              if (l[k] && (!bestSectors[i] || l[k] < bestSectors[i])) bestSectors[i] = l[k];
            });
          }
        }
      }
      const stints = this.stints.get(n) || [];
      let stint = null;
      for (const s of stints) {
        if (s.lap_start <= Math.max(currentLap, 1)) stint = s;
      }
      const tyreAge = stint ? (stint.tyre_age_at_start || 0) + Math.max(0, currentLap - stint.lap_start) : null;
      if (best && (!fastest || best.lap_duration < fastest.lap_duration)) fastest = best;

      rows.push({
        driver: d,
        position: pos?.position ?? null,
        gap: iv?.gap_to_leader ?? null,
        interval: iv?.interval ?? null,
        lap: currentLap,
        last,
        best,
        bestSectors,
        stint,
        stints: stints.filter((s) => s.lap_start <= Math.max(currentLap, 1)),
        tyreAge,
        pits: pitCount.get(n) || 0,
        inPit: inPit.has(n),
        result: this.results.get(n) || null,
      });
    }

    rows.sort((a, b) => (a.position ?? 99) - (b.position ?? 99) || a.driver.number - b.driver.number);

    // For practice/qualifying, gaps come from best laps.
    if (!isRace) {
      const leaderBest = rows[0]?.best?.lap_duration;
      let prevBest = leaderBest;
      for (const r of rows) {
        const b = r.best?.lap_duration;
        r.gap = b && leaderBest ? b - leaderBest : null;
        r.interval = b && prevBest ? b - prevBest : null;
        if (b) prevBest = b;
      }
    }

    const leaderLap = rows.reduce((m, r) => Math.max(m, r.lap), 0);
    let qualiPhase = null;
    for (const m of this.raceControl.until(t)) if (m.qualifying_phase) qualiPhase = m.qualifying_phase;
    return {
      t,
      isRace,
      rows,
      fastest,
      leaderLap,
      qualiPhase,
      track: this.trackStatus(t),
      weather: this.weather.at(t) || null,
      messages: this.raceControl.until(t),
    };
  }

  trackStatus(t) {
    let status = 'NONE';
    for (const m of this.raceControl.until(t)) {
      const msg = (m.message || '').toUpperCase();
      if (m.category === 'SafetyCar') {
        if (msg.includes('VIRTUAL SAFETY CAR DEPLOYED')) status = 'VSC';
        else if (msg.includes('VIRTUAL SAFETY CAR ENDING')) status = 'VSC_END';
        else if (msg.includes('SAFETY CAR DEPLOYED')) status = 'SC';
        else if (msg.includes('SAFETY CAR IN THIS LAP')) status = 'SC_END';
      } else if (m.flag && (m.scope === 'Track' || m.scope == null) && m.category === 'Flag') {
        if (m.flag === 'GREEN' || m.flag === 'CLEAR') status = 'GREEN';
        else if (m.flag === 'RED') status = 'RED';
        else if (m.flag === 'CHEQUERED') status = 'CHEQUERED';
        else if (m.flag === 'YELLOW' || m.flag === 'DOUBLE YELLOW') {
          if (m.scope === 'Track') status = 'YELLOW';
        }
      }
    }
    return status;
  }
}
