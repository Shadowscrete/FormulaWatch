// Canvas track map: circuit outline + interpolated car positions.

export class TrackMap {
  constructor(canvas, { onPick } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.circuit = null;
    this.fallback = []; // outline built from location samples if no circuit data
    this.bounds = null;
    this.rotation = 0;
    this.onPick = onPick;
    this.hits = [];
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('click', (e) => this.pick(e));
    this.resize();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.dpr = dpr;
  }

  setCircuit(circuit) {
    this.circuit = circuit;
    this.fallback = [];
    this.rotation = circuit?.rotation || 0;
    this.bounds = null;
    if (circuit) this.computeBounds(circuit.x.map((x, i) => ({ x, y: circuit.y[i] })));
  }

  reset() {
    this.setCircuit(null);
  }

  rot(p) {
    const a = (this.rotation * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
  }

  computeBounds(points) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
      const q = this.rot(p);
      minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
    }
    if (Number.isFinite(minX)) this.bounds = { minX, minY, maxX, maxY };
  }

  /** Build an outline from raw location samples when no circuit file is available. */
  learn(store) {
    if (this.circuit || this.fallback.length > 400) return;
    let best = null;
    for (const s of store.location.values()) if (!best || s.length > best.length) best = s;
    if (!best || best.length < 200) return;
    const pts = [];
    for (const r of best.rows) {
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(r.x - last.x, r.y - last.y) > 60) pts.push({ x: r.x, y: r.y });
    }
    this.fallback = pts;
    this.computeBounds(pts);
  }

  transform() {
    const { width: W, height: H } = this.canvas;
    const b = this.bounds;
    const pad = 28 * this.dpr;
    const sx = (W - pad * 2) / (b.maxX - b.minX || 1);
    const sy = (H - pad * 2) / (b.maxY - b.minY || 1);
    const k = Math.min(sx, sy);
    const ox = (W - (b.maxX - b.minX) * k) / 2;
    const oy = (H - (b.maxY - b.minY) * k) / 2;
    return (p) => {
      const q = this.rot(p);
      // Flip Y: F1 coordinates are y-up, canvas is y-down.
      return { x: ox + (q.x - b.minX) * k, y: H - (oy + (q.y - b.minY) * k) };
    };
  }

  draw(store, t, { selected, rows, colours }) {
    const ctx = this.ctx;
    const { width: W, height: H } = this.canvas;
    ctx.clearRect(0, 0, W, H);
    this.learn(store);
    if (!this.bounds) {
      ctx.fillStyle = colours.muted;
      ctx.font = `${13 * this.dpr}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('Waiting for position data…', W / 2, H / 2);
      return;
    }
    const tf = this.transform();
    const dpr = this.dpr;

    // Outline
    const pts = this.circuit ? this.circuit.x.map((x, i) => ({ x, y: this.circuit.y[i] })) : this.fallback;
    if (pts.length > 1) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      pts.forEach((p, i) => {
        const q = tf(p);
        i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y);
      });
      if (this.circuit) ctx.closePath();
      ctx.strokeStyle = colours.trackEdge;
      ctx.lineWidth = 14 * dpr;
      ctx.stroke();
      ctx.strokeStyle = colours.track;
      ctx.lineWidth = 8 * dpr;
      ctx.stroke();
      // Start/finish marker
      const s0 = tf(pts[0]);
      ctx.fillStyle = colours.text;
      ctx.fillRect(s0.x - 2 * dpr, s0.y - 2 * dpr, 4 * dpr, 4 * dpr);
    }

    // Corner numbers
    if (this.circuit?.corners?.length) {
      ctx.fillStyle = colours.muted;
      ctx.font = `600 ${9 * dpr}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const c of this.circuit.corners) {
        const p = c.trackPosition;
        if (!p) continue;
        // Offset the label outward from the track along the corner angle.
        const a = ((c.angle + this.rotation) * Math.PI) / 180;
        const base = tf(p);
        const off = 16 * dpr;
        ctx.fillText(String(c.number), base.x + Math.cos(a) * off, base.y - Math.sin(a) * off);
      }
    }

    // Cars: draw back-markers first so the leader sits on top.
    this.hits = [];
    const order = [...rows].reverse();
    for (const r of order) {
      const n = r.driver.number;
      const loc = store.locationAt(n, t);
      if (!loc) continue;
      const q = tf(loc);
      const isSel = n === selected;
      const rad = (isSel ? 8 : 6) * dpr;
      ctx.beginPath();
      ctx.arc(q.x, q.y, rad, 0, Math.PI * 2);
      ctx.fillStyle = r.driver.colour;
      ctx.fill();
      ctx.lineWidth = (isSel ? 3 : 1.5) * dpr;
      ctx.strokeStyle = isSel ? colours.text : colours.bg;
      ctx.stroke();
      if (isSel || (r.position && r.position <= 20)) {
        ctx.font = `${isSel ? 700 : 600} ${(isSel ? 12 : 10) * dpr}px system-ui, sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const label = r.driver.code;
        const lx = q.x + rad + 3 * dpr;
        ctx.lineWidth = 3 * dpr;
        ctx.strokeStyle = colours.bg;
        ctx.strokeText(label, lx, q.y);
        ctx.fillStyle = isSel ? colours.text : colours.label;
        ctx.fillText(label, lx, q.y);
      }
      this.hits.push({ n, x: q.x, y: q.y });
    }
  }

  pick(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) * this.dpr;
    const y = (e.clientY - r.top) * this.dpr;
    let best = null;
    let bd = 18 * this.dpr;
    for (const h of this.hits) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d < bd) { bd = d; best = h; }
    }
    if (best && this.onPick) this.onPick(best.n);
  }
}
