import { get, getCircuit, onActivity, isAuthenticated, login, logout } from './api.js';
import { ReplayFeed, LiveFeed, sessionIsLive } from './feeds.js';
import { ms } from './store.js';
import { TrackMap } from './trackmap.js';

const $ = (id) => document.getElementById(id);
const els = {
  meetingName: $('meetingName'), sessionName: $('sessionName'), flag: $('flag'),
  modeBadge: $('modeBadge'), trackStatus: $('trackStatus'), lapCounter: $('lapCounter'),
  clock: $('clock'), clockLabel: $('clockLabel'), weather: $('weather'), banner: $('banner'),
  tower: $('tower'), gapHead: $('gapHead'), telemetry: $('telemetry'), raceControl: $('raceControl'),
  fastestLap: $('fastestLap'), replayControls: $('replayControls'), liveControls: $('liveControls'),
  playPause: $('playPause'), scrub: $('scrub'), playTime: $('playTime'), speed: $('speed'),
  lapTicks: $('lapTicks'), delay: $('delay'), apiStatus: $('apiStatus'),
};

const state = {
  feed: null,
  meeting: null,
  playhead: 0,
  playing: false,
  speed: 1,
  selected: null,
  rowEls: new Map(),
  lastUi: 0,
  rcCount: 0,
  gridPos: new Map(),
};

// ---------- Formatting ----------
const fmtLap = (s) => {
  if (s == null || !Number.isFinite(s)) return '—';
  const m = Math.floor(s / 60);
  const r = (s - m * 60).toFixed(3).padStart(6, '0');
  return m ? `${m}:${r}` : r;
};
const fmtGap = (g) => {
  if (g == null) return '';
  if (typeof g === 'string') return g; // e.g. "+1 LAP"
  if (g === 0) return '';
  return `${g < 0 ? '-' : '+'}${Math.abs(g).toFixed(3)}`;
};
const fmtClock = (msVal) => {
  if (!Number.isFinite(msVal)) return '—';
  const neg = msVal < 0;
  const s = Math.floor(Math.abs(msVal) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${neg ? '-' : ''}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
};
const localTime = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function cssColours() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  return { bg: v('--panel'), text: v('--text'), muted: v('--faint'), label: v('--muted'), track: v('--track'), trackEdge: v('--track-edge') };
}
let colours = cssColours();
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => (colours = cssColours()));

// ---------- Track map ----------
const map = new TrackMap($('map'), { onPick: (n) => select(n) });

// ---------- Banner ----------
function banner(html, { error = false, actions = [] } = {}) {
  if (!html) {
    els.banner.hidden = true;
    return;
  }
  els.banner.hidden = false;
  els.banner.className = `banner${error ? ' error' : ''}`;
  els.banner.innerHTML = html;
  for (const [label, fn] of actions) {
    const b = document.createElement('button');
    b.className = 'btn';
    b.textContent = label;
    b.onclick = fn;
    els.banner.appendChild(b);
  }
}

// ---------- Session loading ----------
async function loadSession(session, { live = false, offset = null, driver = null } = {}) {
  state.feed?.destroy();
  state.rowEls.forEach((el) => el.remove());
  state.rowEls.clear();
  state.rcCount = 0;
  state.gridPos.clear();
  els.raceControl.innerHTML = '';
  els.lapTicks.innerHTML = '';
  state.selected = null;
  renderTelemetry(null);
  banner(null);
  map.reset();

  const Feed = live ? LiveFeed : ReplayFeed;
  const feed = new Feed(session, {
    onStatus: ({ text, loading }) => (els.sessionName.textContent = loading ? text : sessionLabel(session)),
  });
  state.feed = feed;
  location.hash = `session=${session.session_key}`;

  els.sessionName.textContent = sessionLabel(session);
  els.modeBadge.textContent = live ? 'LIVE' : 'REPLAY';
  els.modeBadge.classList.toggle('live', live);
  els.replayControls.hidden = live;
  els.liveControls.hidden = !live;
  els.gapHead.textContent = feed.store.isRace ? 'Gap' : 'Gap (best)';

  // Meeting + circuit info in parallel with the data load.
  get('meetings', { meeting_key: session.meeting_key }, { priority: 6 })
    .then(([m]) => {
      if (state.feed !== feed || !m) return;
      state.meeting = m;
      els.meetingName.textContent = m.meeting_name || m.meeting_official_name;
      document.title = `${m.meeting_name} · ${session.session_name} — FormulaWatch`;
      if (m.country_flag) {
        els.flag.src = m.country_flag;
        els.flag.hidden = false;
      }
    })
    .catch(() => {});
  els.meetingName.textContent = `${session.location || session.circuit_short_name} ${session.year}`;
  getCircuit(session.circuit_key, session.year).then((c) => state.feed === feed && c && map.setCircuit(c));

  try {
    await feed.init();
  } catch (e) {
    if (e.name === 'AbortError') return;
    banner(esc(e.message), { error: true, actions: [['Choose another session', openPicker]] });
    return;
  }
  if (state.feed !== feed) return;
  els.sessionName.textContent = sessionLabel(session);

  if (feed.lastError && feed.store.drivers.size === 0) {
    const authNeeded = [401, 403].includes(feed.lastError.status);
    banner(
      authNeeded
        ? 'Real-time OpenF1 data needs an account. Sign in, or watch a replay of a finished session.'
        : `Couldn't load data: ${esc(feed.lastError.message)}`,
      { error: true, actions: authNeeded ? [['Sign in', openAuth], ['Pick a replay', openPicker]] : [['Retry', () => loadSession(session, { live })]] },
    );
  }

  if (!live) {
    state.playhead = feed.start;
    // Start a race replay at lights out rather than at the formation lap.
    const firstLap = feed.store.earliestTime();
    if (Number.isFinite(firstLap)) state.playhead = Math.max(feed.start, firstLap - 30_000);
    if (offset) state.playhead = Math.min(feed.end, Math.max(feed.start, feed.start + offset * 1000));
    feed.seek(state.playhead);
    drawLapTicks();
    setPlaying(true);
  }
  if (driver && feed.store.drivers.has(driver)) select(driver);
  // Starting grid order for position change arrows.
  const t0 = live ? feed.start : feed.store.earliestTime() || feed.start;
  for (const [n, s] of feed.store.position) {
    const p = s.at(t0 + 5000) || s.rows[0];
    if (p) state.gridPos.set(n, p.position);
  }
}

const sessionLabel = (s) => `${s.session_name} · ${new Date(s.date_start).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`;

function drawLapTicks() {
  const feed = state.feed;
  els.lapTicks.innerHTML = '';
  if (!feed || feed.mode !== 'replay') return;
  // Lap start times of the eventual winner (or anyone with the most laps).
  let best = null;
  for (const laps of feed.store.laps.values()) if (!best || laps.size > best.size) best = laps;
  if (!best) return;
  const span = feed.end - feed.start;
  const frag = document.createDocumentFragment();
  for (const l of best.values()) {
    if (Number.isNaN(l.start)) continue;
    const i = document.createElement('i');
    if (l.lap_number % 10 === 0) i.className = 'major';
    i.style.left = `${((l.start - feed.start) / span) * 100}%`;
    i.title = `Lap ${l.lap_number}`;
    frag.appendChild(i);
  }
  els.lapTicks.appendChild(frag);
}

// ---------- Playback ----------
function setPlaying(p) {
  state.playing = p;
  els.playPause.textContent = p ? '❚❚' : '▶';
}
function seekTo(t) {
  const feed = state.feed;
  if (!feed || feed.mode !== 'replay') return;
  const nt = Math.min(feed.end, Math.max(feed.start, t));
  if (Math.abs(nt - state.playhead) > 30_000) feed.seek(nt);
  state.playhead = nt;
  state.lastUi = 0;
}
els.playPause.onclick = () => setPlaying(!state.playing);
$('back30').onclick = () => seekTo(state.playhead - 30_000);
$('fwd30').onclick = () => seekTo(state.playhead + 30_000);
els.speed.onchange = () => (state.speed = Number(els.speed.value));
els.scrub.oninput = () => {
  const f = state.feed;
  if (f?.mode === 'replay') seekTo(f.start + (els.scrub.value / 1000) * (f.end - f.start));
};
els.delay.onchange = () => state.feed?.mode === 'live' && (state.feed.delay = Number(els.delay.value));
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea, dialog')) return;
  if (state.feed?.mode !== 'replay') return;
  if (e.code === 'Space') { e.preventDefault(); setPlaying(!state.playing); }
  if (e.code === 'ArrowLeft') seekTo(state.playhead - (e.shiftKey ? 5_000 : 30_000));
  if (e.code === 'ArrowRight') seekTo(state.playhead + (e.shiftKey ? 5_000 : 30_000));
});

let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(250, now - lastFrame);
  lastFrame = now;
  const feed = state.feed;
  if (feed?.start != null) {
    if (feed.mode === 'replay') {
      if (state.playing) {
        state.playhead += dt * state.speed;
        if (state.playhead >= feed.end) {
          state.playhead = feed.end;
          setPlaying(false);
        }
      }
      feed.ensure(state.playhead, state.speed);
    } else {
      state.playhead = feed.playhead();
    }
    map.draw(feed.store, state.playhead, { selected: state.selected, rows: state.rows || [], colours });
    if (now - state.lastUi > 250) {
      state.lastUi = now;
      updateUi();
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- UI rendering ----------
function updateUi() {
  const feed = state.feed;
  const t = state.playhead;
  const snap = feed.store.snapshot(t);
  state.rows = snap.rows;

  // Header
  const statusText = { NONE: '—', GREEN: 'GREEN', YELLOW: 'YELLOW', RED: 'RED FLAG', SC: 'SAFETY CAR', SC_END: 'SC IN THIS LAP', VSC: 'VSC', VSC_END: 'VSC ENDING', CHEQUERED: 'CHEQUERED' };
  els.trackStatus.dataset.status = snap.track;
  els.trackStatus.textContent = statusText[snap.track] || snap.track;
  const total = snap.isRace ? Math.max(0, ...[...feed.store.results.values()].map((r) => r.number_of_laps || 0)) : 0;
  if (snap.isRace || !snap.qualiPhase) {
    els.lapCounter.previousElementSibling.textContent = 'Lap';
    const lap = total ? Math.min(snap.leaderLap, total) : snap.leaderLap;
    els.lapCounter.textContent = lap ? `${lap}${total ? ` / ${total}` : ''}` : '—';
  } else {
    els.lapCounter.previousElementSibling.textContent = 'Phase';
    els.lapCounter.textContent = `Q${snap.qualiPhase}`;
  }
  const sStart = ms(feed.session.date_start);
  const sEnd = ms(feed.session.date_end);
  if (snap.isRace) {
    els.clockLabel.textContent = localTime(t);
    els.clock.textContent = fmtClock(t - (feed.store.earliestTime() || sStart));
  } else {
    els.clockLabel.textContent = 'Remaining';
    els.clock.textContent = fmtClock(Math.max(0, sEnd - t));
  }
  renderWeather(snap.weather);

  // Footer
  if (feed.mode === 'replay') {
    els.scrub.value = Math.round(((t - feed.start) / (feed.end - feed.start)) * 1000);
    els.playTime.textContent = fmtClock(t - feed.start);
  }

  renderTower(snap);
  renderRaceControl(snap.messages);
  renderTelemetry(snap);
  const fl = snap.fastest;
  els.fastestLap.innerHTML = fl
    ? `Fastest lap <b class="purple">${fmtLap(fl.lap_duration)}</b> · ${esc(feed.store.drivers.get(fl.driver_number)?.code)} · L${fl.lap_number}`
    : '';

  if (feed.mode === 'live' && feed.lastError && feed.store.drivers.size) {
    const authNeeded = [401, 403].includes(feed.lastError.status);
    if (authNeeded && els.banner.hidden) {
      banner('OpenF1 is refusing real-time requests without an account, so the data has stopped updating.', { error: true, actions: [['Sign in', openAuth]] });
    }
  }
}

function renderWeather(w) {
  if (!w) {
    els.weather.innerHTML = '';
    return;
  }
  els.weather.innerHTML = `
    <span>Air <b>${w.air_temperature?.toFixed(1)}°</b></span>
    <span>Track <b>${w.track_temperature?.toFixed(1)}°</b></span>
    <span>Hum <b>${Math.round(w.humidity)}%</b></span>
    <span>Wind <b>${w.wind_speed?.toFixed(1)} m/s</b></span>
    ${w.rainfall ? '<span class="rain"><b>RAIN</b></span>' : ''}`;
}

function renderTower(snap) {
  const seen = new Set();
  const rowH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-h')) || 34;
  const fastestId = snap.fastest ? `${snap.fastest.driver_number}:${snap.fastest.lap_number}` : null;

  snap.rows.forEach((r, i) => {
    const n = r.driver.number;
    seen.add(n);
    let el = state.rowEls.get(n);
    if (!el) {
      el = document.createElement('div');
      el.className = 'row';
      el.innerHTML = `
        <span class="c-pos"></span>
        <span class="c-drv"><span class="team-bar"></span><span class="code"></span><span class="dname"></span><span class="tag pit" hidden>PIT</span></span>
        <span class="c-gap"></span><span class="c-int"></span><span class="c-last"></span><span class="c-best"></span>
        <span class="c-tyre"></span><span class="c-pit"></span>`;
      el.onclick = () => select(n);
      el.style.transform = `translateY(${i * rowH}px)`;
      els.tower.appendChild(el);
      state.rowEls.set(n, el);
    }
    const q = (s) => el.querySelector(s);
    el.style.transform = `translateY(${i * rowH}px)`;
    el.classList.toggle('selected', n === state.selected);
    q('.team-bar').style.background = r.driver.colour;
    q('.code').textContent = r.driver.code;
    q('.dname').textContent = r.driver.last;
    q('.tag.pit').hidden = !r.inPit;

    const grid = state.gridPos.get(n);
    let change = '';
    if (snap.isRace && grid && r.position) {
      const d = grid - r.position;
      if (d > 0) change = `<span class="change up">▲${d}</span>`;
      if (d < 0) change = `<span class="change down">▼${-d}</span>`;
    }
    q('.c-pos').innerHTML = `${r.position ?? '–'}${change}`;

    const res = r.result;
    // Retired: classified DNF/DNS/DSQ and no lap completed for 3 minutes (or the flag is out).
    const lastEnd = r.last?.end ?? -Infinity;
    const out = res && (res.dnf || res.dns || res.dsq) && (snap.track === 'CHEQUERED' || snap.t - lastEnd > 180_000);
    if (out) {
      q('.c-gap').innerHTML = `<span class="tag out">${res.dsq ? 'DSQ' : res.dns ? 'DNS' : 'DNF'}</span>`;
    } else {
      q('.c-gap').textContent = i === 0 ? (snap.isRace ? 'Leader' : fmtLap(r.best?.lap_duration)) : fmtGap(r.gap);
    }
    q('.c-int').textContent = i === 0 ? '' : fmtGap(r.interval);

    const last = q('.c-last');
    last.textContent = fmtLap(r.last?.lap_duration);
    const lastIsFastest = r.last && fastestId === `${n}:${r.last.lap_number}`;
    const lastIsPb = r.last && r.best && r.last.lap_number === r.best.lap_number;
    last.className = `c-last${lastIsFastest ? ' purple' : lastIsPb ? ' green' : ''}`;
    const best = q('.c-best');
    best.textContent = fmtLap(r.best?.lap_duration);
    best.className = `c-best${r.best && fastestId === `${n}:${r.best.lap_number}` ? ' purple' : ''}`;

    const comp = r.stint?.compound || null;
    q('.c-tyre').innerHTML = comp
      ? `<span class="tyre tyre-${esc(comp)}" title="${esc(comp)}">${esc(comp[0])}</span><span class="tyre-age">${r.tyreAge ?? ''}</span>`
      : '';
    q('.c-pit').textContent = r.pits || '';
  });

  for (const [n, el] of state.rowEls) {
    if (!seen.has(n)) {
      el.remove();
      state.rowEls.delete(n);
    }
  }
  els.tower.style.height = `${snap.rows.length * rowH}px`;
}

function renderRaceControl(messages) {
  if (messages.length === state.rcCount) return;
  const fresh = messages.length > state.rcCount && state.rcCount > 0;
  const frag = document.createDocumentFragment();
  const list = messages.slice(-80).reverse();
  list.forEach((m, i) => {
    const li = document.createElement('li');
    if (m.flag) li.dataset.flag = m.flag;
    li.dataset.cat = m.category || '';
    if (fresh && i < messages.length - state.rcCount) li.classList.add('fresh');
    li.innerHTML = `<span class="rc-time">${localTime(m.t).slice(0, 5)}${m.lap_number ? `<span class="rc-lap">Lap ${m.lap_number}</span>` : ''}</span><span>${esc(m.message)}</span>`;
    frag.appendChild(li);
  });
  els.raceControl.replaceChildren(frag);
  state.rcCount = messages.length;
}

function select(n) {
  state.selected = state.selected === n ? null : n;
  state.feed?.setSelected(state.selected);
  state.lastUi = 0;
}

function renderTelemetry(snap) {
  const n = state.selected;
  const feed = state.feed;
  if (n == null || !feed || !snap) {
    if (!els.telemetry.querySelector('.empty')) {
      els.telemetry.innerHTML = '<p class="empty">Pick a driver on the timing tower or the map to see their telemetry.</p>';
    }
    delete els.telemetry.dataset.driver;
    return;
  }
  const row = snap.rows.find((r) => r.driver.number === n);
  if (!row) return;
  const d = row.driver;
  if (els.telemetry.dataset.driver !== String(n)) {
    els.telemetry.dataset.driver = String(n);
    els.telemetry.innerHTML = `
      <div class="tele-head">
        ${d.headshot ? `<img src="${esc(d.headshot)}" alt="">` : ''}
        <span class="num" style="color:${esc(d.colour)}">${n}</span>
        <div class="who"><b>${esc(d.first)} ${esc(d.last)}</b><span>${esc(d.team)}</span></div>
      </div>
      <div class="gauges">
        <div class="gauge"><div class="stat-label">Speed</div><div class="stat-value" data-k="speed">—</div></div>
        <div class="gauge"><div class="stat-label">Gear</div><div class="stat-value" data-k="gear">—</div></div>
        <div class="gauge"><div class="stat-label">RPM</div><div class="stat-value" data-k="rpm">—</div></div>
        <div class="bars">
          <div class="bar"><span>Throttle</span><div class="bar-track"><div class="bar-fill throttle" data-k="thr"></div></div><span data-k="thrv"></span></div>
          <div class="bar"><span>Brake</span><div class="bar-track"><div class="bar-fill brake" data-k="brk"></div></div><span data-k="brkv"></span></div>
          <div class="bar"><span>DRS</span><span><span class="drs" data-k="drs">DRS</span></span><span></span></div>
        </div>
      </div>
      <div class="laps"><table class="laps-table"><thead><tr><th>Lap</th><th>S1</th><th>S2</th><th>S3</th><th>Time</th></tr></thead><tbody data-k="laps"></tbody></table>
      <div class="stint-bar" data-k="stints"></div></div>`;
  }
  const q = (k) => els.telemetry.querySelector(`[data-k="${k}"]`);
  const car = feed.store.carData.get(n)?.at(state.playhead);
  const fresh = car && state.playhead - car.t < 5000;
  q('speed').textContent = fresh ? `${car.speed}` : '—';
  q('gear').textContent = fresh ? (car.n_gear === 0 ? 'N' : car.n_gear) : '—';
  q('rpm').textContent = fresh ? car.rpm.toLocaleString() : '—';
  const thr = fresh ? Math.max(0, Math.min(100, car.throttle)) : 0;
  const brk = fresh ? (car.brake > 0 ? 100 : 0) : 0;
  q('thr').style.width = `${thr}%`;
  q('thrv').textContent = fresh ? `${thr}%` : '';
  q('brk').style.width = `${brk}%`;
  q('brkv').textContent = fresh ? (brk ? 'ON' : '') : '';
  const drs = q('drs');
  // DRS codes: 10/12/14 = open, 8 = eligible next zone.
  drs.className = `drs${fresh && car.drs >= 10 ? ' on' : fresh && car.drs === 8 ? ' ready' : ''}`;

  // Recent laps
  const laps = [...(feed.store.laps.get(n)?.values() || [])]
    .filter((l) => !Number.isNaN(l.end) && l.end <= state.playhead)
    .sort((a, b) => b.lap_number - a.lap_number)
    .slice(0, 5);
  const bs = row.bestSectors;
  const fmtS = (v, i) => `<td class="${v && bs[i] === v ? 'green' : ''}">${v ? v.toFixed(3) : '—'}</td>`;
  q('laps').innerHTML = laps
    .map((l) => `<tr><td>${l.lap_number}${l.is_pit_out_lap ? ' <small>OUT</small>' : ''}</td>${fmtS(l.duration_sector_1, 0)}${fmtS(l.duration_sector_2, 1)}${fmtS(l.duration_sector_3, 2)}<td>${fmtLap(l.lap_duration)}</td></tr>`)
    .join('') || '<tr><td colspan="5" style="text-align:left;color:var(--muted)">No completed laps yet</td></tr>';

  const tyreColour = { SOFT: '#ff3b3b', MEDIUM: '#ffd23f', HARD: '#e8e8e8', INTERMEDIATE: '#3ccf4e', WET: '#2b8cff' };
  const lapNow = Math.max(row.lap, 1);
  q('stints').innerHTML = row.stints
    .map((s) => {
      const len = Math.max(1, Math.min(s.lap_end ?? lapNow, lapNow) - s.lap_start + 1);
      return `<div title="${esc(s.compound)} · laps ${s.lap_start}–${Math.min(s.lap_end ?? lapNow, lapNow)}" style="flex:${len};background:${tyreColour[s.compound] || '#777'}"></div>`;
    })
    .join('');
}

// ---------- API status ----------
let lastErr = null;
onActivity(({ pending, lastError }) => {
  if (lastError) lastErr = { e: lastError, t: Date.now() };
  const recentErr = lastErr && Date.now() - lastErr.t < 15_000;
  els.apiStatus.classList.toggle('err', !!recentErr);
  els.apiStatus.textContent = recentErr
    ? `API: ${lastErr.e.message}`
    : `${isAuthenticated() ? 'Signed in' : 'Free tier'}${pending ? ` · ${pending} queued` : ''}`;
});
els.apiStatus.textContent = isAuthenticated() ? 'Signed in' : 'Free tier';

// ---------- Session picker ----------
const dlg = $('sessionDialog');
const yearSelect = $('yearSelect');
const meetingList = $('meetingList');
const sessionList = $('sessionList');
const thisYear = new Date().getFullYear();
for (let y = thisYear; y >= 2023; y--) yearSelect.add(new Option(String(y), String(y)));

function openPicker() {
  if (state.feed) yearSelect.value = String(state.feed.session.year);
  dlg.showModal();
  loadMeetings();
}
$('pickSessionBtn').onclick = openPicker;
yearSelect.onchange = loadMeetings;
$('goLiveBtn').onclick = () => {
  dlg.close();
  start({ latest: true });
};

async function loadMeetings() {
  meetingList.innerHTML = '<p class="hint">Loading…</p>';
  sessionList.innerHTML = '';
  try {
    const meetings = (await get('meetings', { year: yearSelect.value }, { priority: 9 }))
      .filter((m) => !/test/i.test(m.meeting_name))
      .sort((a, b) => ms(b.date_start) - ms(a.date_start));
    meetingList.innerHTML = '';
    for (const m of meetings) {
      const future = ms(m.date_start) > Date.now();
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `pick-item${future ? ' disabled' : ''}${state.feed?.session.meeting_key === m.meeting_key ? ' active' : ''}`;
      b.innerHTML = `<span>${esc(m.meeting_name)}</span><small>${new Date(m.date_start).toLocaleDateString([], { day: 'numeric', month: 'short' })}</small>`;
      b.onclick = () => {
        meetingList.querySelectorAll('.active').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        loadSessions(m.meeting_key);
      };
      meetingList.appendChild(b);
    }
    const active = meetingList.querySelector('.active') || meetingList.querySelector('.pick-item:not(.disabled)');
    active?.click();
  } catch (e) {
    meetingList.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

async function loadSessions(meetingKey) {
  sessionList.innerHTML = '<p class="hint">Loading…</p>';
  try {
    const sessions = (await get('sessions', { meeting_key: meetingKey }, { priority: 9 })).sort((a, b) => ms(a.date_start) - ms(b.date_start));
    sessionList.innerHTML = '';
    for (const s of sessions) {
      const live = sessionIsLive(s);
      const future = ms(s.date_start) > Date.now() + 15 * 60_000;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `pick-item${future || s.is_cancelled ? ' disabled' : ''}${state.feed?.session.session_key === s.session_key ? ' active' : ''}`;
      b.innerHTML = `<span>${esc(s.session_name)}${live ? ' <span class="badge live">LIVE</span>' : ''}</span><small>${new Date(s.date_start).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</small>`;
      if (!future && !s.is_cancelled) {
        b.onclick = () => {
          dlg.close();
          loadSession(s, { live });
        };
      }
      sessionList.appendChild(b);
    }
  } catch (e) {
    sessionList.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

// ---------- Auth dialog ----------
const authDlg = $('authDialog');
const authForm = $('authForm');
function refreshAuthBtn() {
  $('authBtn').textContent = isAuthenticated() ? 'Account ✓' : 'Sign in';
  $('logoutBtn').hidden = !isAuthenticated();
}
function openAuth() {
  $('authError').hidden = true;
  authDlg.showModal();
}
$('authBtn').onclick = openAuth;
authDlg.querySelector('[data-close]').onclick = () => authDlg.close();
$('logoutBtn').onclick = () => {
  logout();
  refreshAuthBtn();
  authDlg.close();
};
authForm.onsubmit = async (e) => {
  e.preventDefault();
  const fd = new FormData(authForm);
  try {
    await login(fd.get('username'), fd.get('password'));
    authForm.reset();
    authDlg.close();
    refreshAuthBtn();
    banner(null);
    if (state.feed?.mode === 'live') loadSession(state.feed.session, { live: true });
  } catch (err) {
    $('authError').textContent = err.message;
    $('authError').hidden = false;
  }
};
refreshAuthBtn();

// ---------- Boot ----------
async function start({ latest = false } = {}) {
  const hash = new URLSearchParams(location.hash.slice(1));
  const hashKey = !latest && Number(hash.get('session'));
  try {
    const [session] = await get('sessions', hashKey ? { session_key: hashKey } : { session_key: 'latest' }, { priority: 10 });
    if (!session) throw new Error('No session found.');
    const live = sessionIsLive(session);
    await loadSession(session, { live, offset: hashKey ? Number(hash.get('t')) || null : null, driver: Number(hash.get('driver')) || null });
    if (!live && !hashKey) {
      banner(`No session is running right now. Replaying the most recent one: <b>${esc(session.session_name)}</b>.`, {
        actions: [['Choose another', openPicker]],
      });
    }
  } catch (e) {
    banner(`Couldn't reach OpenF1: ${esc(e.message)}`, { error: true, actions: [['Retry', () => start()]] });
  }
}
start();
