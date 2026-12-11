import { useEffect, useRef, type RefObject } from "react";

/*
  Units: pixels and frames. Physics runs in fixed 60 Hz steps.

  The water is a rectangular tank that moves with the browser window:
  - Big motion = standing "slosh" modes  η(x) = Σ aₙ·cos(nπx/W)
      ω² = g·k·tanh(k·d)  with k = nπ/W  (linear wave dispersion for depth d)
      aₙ'' = −ω²aₙ − 2ζωaₙ' + βₙ·a_window   (window acceleration drives odd modes)
  - Small motion = 1D wave equation on columns (splashes, drops, bubbles, finger ripples)
  - Letters are rigid bodies: Archimedes buoyancy per slice, torque, water drag
  - Grabbing a letter attaches a damped spring to the exact point under the pointer.
    Gravity acts at the centre of mass, the spring acts at the grab point, so the
    letter swings until its centre of mass hangs straight below your finger.
*/

type Body = {
  el: HTMLElement;
  x: number; y: number; vx: number; vy: number;
  a: number; w: number; bw: number; bh: number;
  live: boolean; held: boolean; wet: boolean;
  ox: number; oy: number; // grab point in the letter's own (rotated) frame, relative to its centre
};
type Drop = { x: number; y: number; vx: number; vy: number; r: number };
type Bubble = { x: number; y: number; r: number; vy: number; s: number };

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

const G = 0.45;     // gravity, px/frame²
const FILL = 0.2;   // water fills 20% of the viewport height (shallow)
const RHO = 0.6;    // water density ÷ letter density; below 1 means the letters sink to the bed
const DX = 6;       // ripple column spacing, px
const C2 = 0.2;     // (c·dt/dx)², must stay below 0.5 for a stable wave equation
const ZETA = 0.05;  // slosh damping ratio (higher = waves die out faster)
const WAVE = 0.3;   // overall wave strength; lower = calmer water

// Grab spring (per unit mass). Sag under gravity ≈ G / GRAB_K ≈ 4.5 px.
const GRAB_K = 0.1;   // stiffness
const GRAB_C = 0.3;   // damping of the grab point's velocity
const GRAB_MAX = 4;   // force cap so a fast flick can't explode the simulation

// Seeded random, so the seabed stays the same after a resize
const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

type Props = {
  letters: RefObject<(HTMLElement | null)[]>;
  anchor: RefObject<HTMLElement | null>;
  onSettled: () => void;
};

export default function Water({ letters, anchor, onSettled }: Props) {
  const backRef = useRef<HTMLCanvasElement>(null);
  const frontRef = useRef<HTMLCanvasElement>(null);
  const settled = useRef(onSettled);
  useEffect(() => { settled.current = onSettled; });

  useEffect(() => {
    const back = backRef.current!, front = frontRef.current!;
    const bctx = back.getContext("2d")!, fctx = front.getContext("2d")!;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

    let W = 0, H = 0, level = 0, depth = 0, sand = 0, N = 0;
    let h = new Float32Array(0), v = new Float32Array(0);
    const modes = [1, 2, 3].map((n) => ({ n, a: 0, v: 0, w: 0, beta: 0 }));
    let rocks: { x: number; r: number; s: number }[] = [];
    let weeds: { x: number; len: number; p: number }[] = [];

    const bedY = (x: number) => H - sand + Math.sin(x * 0.004 + 1.3) * 6 + Math.sin(x * 0.013 + 4.1) * 3;

    const resize = () => {
      W = back.clientWidth;
      H = back.clientHeight;
      depth = H * FILL;
      level = H - depth;
      sand = clamp(depth * 0.18, 22, 56);
      const dpr = Math.min(devicePixelRatio || 1, 2);
      for (const [c, ctx] of [[back, bctx], [front, fctx]] as const) {
        c.width = W * dpr;
        c.height = H * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      N = Math.max(2, Math.ceil(W / DX) + 1);
      h = new Float32Array(N);
      v = new Float32Array(N);
      for (const m of modes) {
        const k = (m.n * Math.PI) / W;
        m.w = Math.sqrt(G * k * Math.tanh(k * depth));
        // A steady sideways push tilts the surface by slope a/g; projected onto cos(nπx/W)
        // that gives a static amplitude of 4W·a/(n²π²g), so β = ω²·4W/(n²π²g) for odd n
        m.beta = m.n % 2 ? (m.w * m.w * 4 * W) / (m.n * m.n * Math.PI * Math.PI * G) : 0;
        m.a = m.v = 0;
      }
      const rnd = seeded(7);
      rocks = Array.from({ length: Math.ceil(W / 150) }, () => ({ x: rnd() * W, r: 7 + rnd() * 16, s: 0.5 + rnd() * 0.4 }));
      weeds = Array.from({ length: Math.ceil(W / 60) }, () => ({ x: rnd() * W, len: depth * (0.2 + rnd() * 0.35), p: rnd() * 6.28 }));
    };
    resize();

    const eta = (x: number) => {
      const p = clamp(x / DX, 0, N - 1.001), i = Math.floor(p);
      let e = h[i] + (h[i + 1] - h[i]) * (p - i);
      for (const m of modes) e += m.a * Math.cos((m.n * Math.PI * x) / W);
      return e;
    };
    const surface = (x: number) => level - eta(x);
    const poke = (x: number, f: number) => {
      const c = Math.round(x / DX);
      for (let j = -2; j <= 2; j++) if (c + j >= 0 && c + j < N) v[c + j] += f * (1 - Math.abs(j) / 3);
    };

    // Letters
    const bodies: Body[] = (letters.current ?? [])
      .filter((el): el is HTMLElement => !!el)
      .map((el) => ({ el, x: 0, y: 0, vx: 0, vy: 0, a: 0, w: 0, bw: 0, bh: 0, live: false, held: false, wet: false, ox: 0, oy: 0 }));

    const place = () => {
      for (const b of bodies) { b.bw = b.el.offsetWidth; b.bh = b.el.offsetHeight; }
      const gap = 6;
      const total = bodies.reduce((s, b) => s + b.bw + gap, -gap);
      const top = (anchor.current?.getBoundingClientRect().bottom ?? H * 0.2) + 8;
      let x = (W - total) / 2;
      for (const b of bodies) {
        b.x = x + b.bw / 2;
        x += b.bw + gap;
        b.y = calm ? level : top + b.bh / 2;
        b.el.style.opacity = "1";
      }
    };
    place();
    document.fonts?.ready.then(() => { if (!bodies.some((b) => b.live)) place(); });

    const drops: Drop[] = [], bubbles: Bubble[] = [];
    const entered = new Set<Body>(), touched = new Set<Body>();
    let told = false, fallback = false, frameNo = 0;

    const splash = (b: Body, speed: number) => {
      const count = Math.round(clamp(speed * 2.5, 6, 26));
      for (let k = 0; k < count; k++) {
        const x = b.x + (Math.random() - 0.5) * b.bw * 1.1;
        drops.push({
          x, y: surface(x) - 2,
          vx: (Math.random() - 0.5) * speed * 0.7 + b.vx * 0.3,
          vy: -(0.3 + Math.random()) * speed * 0.4,
          r: 1 + Math.random() * 2.2,
        });
      }
      // Air dragged under by the impact
      for (let k = 0; k < 18; k++)
        bubbles.push({ x: b.x + (Math.random() - 0.5) * b.bw, y: surface(b.x) + Math.random() * b.bh * 0.8, r: 1 + Math.random() * 3, vy: 0.5, s: Math.random() * 6 });
      poke(b.x, -Math.min(speed, 12) * 0.22);
    };

    // Window and phone motion
    let sx = window.screenX, sy = window.screenY, wvx = 0, wvy = 0;
    let ax = 0, ay = 0, pax = 0, pay = 0, px = 0, py = 0;
    let grabbed: Body | null = null;

    const step = () => {
      frameNo++;
      const nvx = window.screenX - sx, nvy = window.screenY - sy;
      sx = window.screenX;
      sy = window.screenY;
      const rax = nvx - wvx, ray = nvy - wvy;
      wvx = nvx;
      wvy = nvy;
      ax += (clamp(rax * 0.06, -1.2, 1.2) + pax - ax) * 0.35;
      ay += (clamp(ray * 0.06, -0.3, 0.3) + pay - ay) * 0.35;
      pax *= 0.9;
      pay *= 0.9;
      if (calm) ax = ay = 0;
      const ge = G - ay; // effective gravity inside the moving tank

      // Slosh modes; vertical shaking changes g (parametric forcing)
      for (const m of modes) {
        const w2 = m.w * m.w * (ge / G);
        m.v += -w2 * m.a - 2 * ZETA * m.w * m.v + m.beta * ax * WAVE;
        m.a = clamp(m.a + m.v, -depth * 0.15, depth * 0.15);
      }

      // Ripples: discrete wave equation with reflecting walls
      for (let i = 0; i < N; i++) {
        const l = h[i ? i - 1 : 1], r = h[i < N - 1 ? i + 1 : N - 2];
        v[i] = (v[i] + C2 * (l + r - 2 * h[i])) * 0.985 - 0.002 * h[i];
      }
      for (let i = 0; i < N; i++) h[i] += v[i];
      if (!calm && Math.random() < 0.25) poke(Math.random() * W, (Math.random() - 0.5) * 0.06); // light breeze
      if (Math.abs(ay) > 0.05) poke(Math.random() * W, ay * 1);

      // Letters
      const K = 7;
      for (const b of bodies) {
        if (!b.live) continue;
        const I = (b.bw * b.bw + b.bh * b.bh) / 12; // moment of inertia per unit mass (rectangle)
        const cos = Math.cos(b.a), sin = Math.sin(b.a);

        // Gravity always acts at the centre of mass, held or not
        b.vy += ge;
        b.vx -= ax; // inertia: the tank moves, the letter wants to stay

        if (b.held) {
          // Grab point in world space (the exact spot you picked up)
          const rx = cos * b.ox - sin * b.oy, ry = sin * b.ox + cos * b.oy;
          // Velocity of that point: v + ω × r
          const gvx = b.vx - b.w * ry, gvy = b.vy + b.w * rx;
          let fx = (px - (b.x + rx)) * GRAB_K - gvx * GRAB_C;
          let fy = (py - (b.y + ry)) * GRAB_K - gvy * GRAB_C;
          const fm = Math.hypot(fx, fy);
          if (fm > GRAB_MAX) { fx *= GRAB_MAX / fm; fy *= GRAB_MAX / fm; }
          b.vx += fx;
          b.vy += fy;
          // Off-centre pull creates torque: τ = r × F, α = τ / I
          b.w += (rx * fy - ry * fx) / I;
          b.w *= 0.994; // a little extra air resistance on the swing
        }

        let under = 0;
        for (let i = 0; i < K; i++) {
          const lx = ((i + 0.5) / K - 0.5) * b.bw, ly = b.bh / 2;
          const x = b.x + cos * lx - sin * ly, y = b.y + sin * lx + cos * ly; // bottom of this slice
          const s = clamp((y - surface(x)) / b.bh, 0, 1);
          under += s / K;
          if (s > 0) {
            const f = (ge * RHO * s) / K; // Archimedes: weight of displaced water
            b.vy -= f;
            b.w -= ((x - b.x) * f) / I;   // off-centre lift turns the letter
          }
          if (s > 0 && s < 1) poke(x, -clamp(b.vy, -6, 6) * 0.005);
        }
        if (under > 0 && !b.wet) {
          const speed = Math.hypot(b.vx, b.vy);
          if (speed > 2) splash(b, speed);
          entered.add(b);
        }
        b.wet = under > 0;

        // Quadratic drag in water, a little air drag
        b.vx *= 1 - (0.015 + 0.004 * Math.abs(b.vx)) * under - 0.001;
        b.vy *= 1 - (0.05 + 0.006 * Math.abs(b.vy)) * under - 0.001;
        b.w *= 1 - 0.09 * under - 0.004;
        // Floating things slide down the slope of the surface
        if (under > 0) b.vx += ((surface(b.x + 6) - surface(b.x - 6)) / 12) * ge * 0.3 * under;

        b.x += b.vx;
        b.y += b.vy;
        b.a += b.w;
        const hw = b.bw / 2;
        if (b.x < hw) { b.x = hw; b.vx = Math.abs(b.vx) * 0.4; }
        if (b.x > W - hw) { b.x = W - hw; b.vx = -Math.abs(b.vx) * 0.4; }
        if (b.y < b.bh / 2) { b.y = b.bh / 2; b.vy = Math.abs(b.vy) * 0.3; }

        // Sea floor: test the four corners so a letter can land on an edge and tip over
        {
          const cs = Math.cos(b.a), sn = Math.sin(b.a);
          let maxPen = 0;
          const hits: number[] = [];
          for (const [kx, ky] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
            const rx = kx * hw, ry = (ky * b.bh) / 2;
            const wx = b.x + cs * rx - sn * ry, wy = b.y + sn * rx + cs * ry;
            const pen = wy - bedY(clamp(wx, 0, W));
            if (pen > 0) { maxPen = Math.max(maxPen, pen); hits.push(wx - b.x); }
          }
          if (hits.length) {
            b.y -= maxPen;
            for (const r of hits) {
              const vc = b.vy + b.w * r; // vertical speed of the touching corner
              if (vc > 0) {
                const j = (1.12 * vc) / (1 + (r * r) / I);
                b.vy -= j;
                b.w -= (j * r) / I;
              }
            }
            b.vx *= 0.9; b.w *= 0.9; // sand friction
            if (!b.held) touched.add(b);
          }
        }
      }

      // Letters bump into each other: push apart gradually along the shallower overlap
      for (let i = 0; i < bodies.length; i++)
        for (let j = i + 1; j < bodies.length; j++) {
          const p = bodies[i], q = bodies[j];
          if (!p.live || !q.live) continue;
          const dx = q.x - p.x, dy = q.y - p.y;
          // Size of each letter's box after rotation, so a letter lying on its side is measured correctly
          const ext = (b: Body) => {
            const c = Math.abs(Math.cos(b.a)), n = Math.abs(Math.sin(b.a));
            return { w: c * b.bw * 0.8 + n * b.bh * 0.76, h: n * b.bw * 0.8 + c * b.bh * 0.76 };
          };
          const pe = ext(p), qe = ext(q);
          const ox = (pe.w + qe.w) / 2 - Math.abs(dx);
          const oy = (pe.h + qe.h) / 2 - Math.abs(dy);
          if (ox <= 0 || oy <= 0) continue;
          // A held letter is still a real body, so both share the push equally
          if (oy < ox) {
            // stacking: one letter lands on the other
            const sg = dy < 0 ? -1 : 1;
            const c = Math.min(oy * 0.3, 3);
            p.y -= sg * c * 0.5;
            q.y += sg * c * 0.5;
            const rel = (q.vy - p.vy) * sg;
            if (rel < 0) { const d = rel * 0.5; p.vy += sg * d; q.vy -= sg * d; }
            const top = sg > 0 ? p : q, under = sg > 0 ? q : p;
            const off = top.x - under.x;
            top.vx += off * 0.0015;   // slides off the edge it landed on
            top.w += off * 0.00008;   // and tips
            top.vx *= 0.98;
          } else {
            const sg = dx < 0 ? -1 : 1;
            const c = Math.min(ox * 0.3, 3);
            p.x -= sg * c * 0.5;
            q.x += sg * c * 0.5;
            const rel = (q.vx - p.vx) * sg;
            if (rel < 0) { const d = rel * 0.55; p.vx += sg * d; q.vx -= sg * d; }
          }
        }

      for (const b of bodies)
        b.el.style.transform = `translate(${b.x - b.bw / 2}px, ${b.y - b.bh / 2}px) rotate(${b.a}rad)`;

      if (!told && bodies.length && touched.size === bodies.length) {
        told = true;
        timers.push(window.setTimeout(() => settled.current(), 700));
      } else if (!told && !fallback && bodies.length && entered.size === bodies.length) {
        fallback = true; // never wait longer than 6 s for the letters to come to rest
        timers.push(window.setTimeout(() => { if (!told) { told = true; settled.current(); } }, 6000));
      }

      // Drops
      for (let i = drops.length - 1; i >= 0; i--) {
        const d = drops[i];
        d.vy += ge;
        d.vx = (d.vx - ax) * 0.995;
        d.x += d.vx;
        d.y += d.vy;
        if (d.vy > 0 && d.y > surface(d.x)) { poke(d.x, -d.r * 0.06); drops.splice(i, 1); }
        else if (d.x < -10 || d.x > W + 10) drops.splice(i, 1);
      }

      // Bubbles: a few rise from the sand, all pop at the surface
      if (!calm && Math.random() < 0.03) {
        const x = Math.random() * W;
        bubbles.push({ x, y: bedY(x) - 2, r: 1 + Math.random() * 2.5, vy: 0, s: Math.random() * 6 });
      }
      for (let i = bubbles.length - 1; i >= 0; i--) {
        const u = bubbles[i];
        u.vy = Math.max(u.vy - 0.03, -(0.5 + u.r * 0.35)); // terminal speed grows with size
        u.y += u.vy;
        u.x += Math.sin(frameNo * 0.08 + u.s) * 0.3 - ax * 2;
        if (u.y - u.r < surface(u.x)) { poke(u.x, u.r * 0.02); bubbles.splice(i, 1); }
      }
    };

    // Colours from CSS, refreshed when the theme changes
    let col = { top: "", deep: "", sand: "", sandDeep: "", weed: "" };
    const readColors = () => {
      const css = getComputedStyle(document.documentElement);
      const g = (n: string) => css.getPropertyValue(n).trim();
      col = { top: g("--water-top"), deep: g("--water-deep"), sand: g("--sand"), sandDeep: g("--sand-deep"), weed: g("--weed") };
    };
    readColors();
    const themeWatch = new MutationObserver(readColors);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    const waterPath = (c: CanvasRenderingContext2D) => {
      c.beginPath();
      c.moveTo(0, H);
      for (let x = 0; x <= W; x += DX) c.lineTo(x, surface(x));
      c.lineTo(W, surface(W));
      c.lineTo(W, H);
      c.closePath();
    };
    const surfaceLine = (c: CanvasRenderingContext2D) => {
      c.beginPath();
      for (let x = 0; x <= W; x += DX) c.lineTo(x, surface(x));
      c.lineTo(W, surface(W));
    };

    // Behind the letters: water column, rocks, sand, sea grass
    const drawBack = (t: number) => {
      const c = bctx;
      c.clearRect(0, 0, W, H);
      const g = c.createLinearGradient(0, level - 20, 0, H);
      g.addColorStop(0, `rgb(${col.top})`);
      g.addColorStop(1, `rgb(${col.deep})`);
      c.fillStyle = g;
      waterPath(c);
      c.fill();

      for (const r of rocks) {
        const y = bedY(r.x);
        const rg = c.createRadialGradient(r.x - r.r * 0.3, y - r.r * 0.6, 1, r.x, y, r.r * 1.2);
        rg.addColorStop(0, `rgb(${col.sand} / .85)`);
        rg.addColorStop(1, `rgb(${col.deep})`);
        c.fillStyle = rg;
        c.beginPath();
        c.ellipse(r.x, y, r.r, r.r * r.s, 0, 0, Math.PI * 2);
        c.fill();
      }

      const sg = c.createLinearGradient(0, H - sand - 10, 0, H);
      sg.addColorStop(0, `rgb(${col.sand})`);
      sg.addColorStop(1, `rgb(${col.sandDeep})`);
      c.fillStyle = sg;
      c.beginPath();
      c.moveTo(0, H);
      for (let x = 0; x <= W; x += 12) c.lineTo(x, bedY(x));
      c.lineTo(W, bedY(W));
      c.lineTo(W, H);
      c.fill();

      // Grass bends with the current under the slosh (horizontal velocity ∝ aₙ'·sin(nπx/W))
      c.strokeStyle = `rgb(${col.weed} / .9)`;
      c.lineCap = "round";
      for (const wd of weeds) {
        const base = bedY(wd.x) + 4;
        let sway = Math.sin(t * 0.9 + wd.p) * 5;
        for (const m of modes) sway -= m.v * Math.sin((m.n * Math.PI * wd.x) / W) * 40;
        sway = clamp(sway, -wd.len * 0.7, wd.len * 0.7);
        let x0 = wd.x, y0 = base;
        for (let s = 1; s <= 6; s++) {
          const f = s / 6;
          const x1 = wd.x + sway * f * f + Math.sin(t * 1.7 + wd.p + f * 3) * 3 * f;
          const y1 = base - wd.len * f;
          c.lineWidth = 5 * (1 - f) + 1;
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.stroke();
          x0 = x1;
          y0 = y1;
        }
      }
    };

    // In front of the letters: water tint, sky reflection, surface glints, bubbles, drops
    const drawFront = () => {
      const c = fctx;
      c.clearRect(0, 0, W, H);
      const g = c.createLinearGradient(0, level - 20, 0, H);
      g.addColorStop(0, `rgb(${col.top} / .3)`);
      g.addColorStop(1, `rgb(${col.deep} / .42)`);
      c.fillStyle = g;
      waterPath(c);
      c.fill();

      // Fresnel: the surface reflects more light at grazing angles, a bright band just below it
      c.save();
      waterPath(c);
      c.clip();
      c.translate(0, 6);
      surfaceLine(c);
      c.lineWidth = 12;
      c.strokeStyle = "rgb(255 255 255 / .08)";
      c.stroke();
      c.restore();

      // Glints are brighter where the surface is steeper
      c.lineWidth = 1.5;
      let prev = surface(0);
      for (let x = DX; x <= W + DX; x += DX) {
        const xx = Math.min(x, W), y = surface(xx);
        c.strokeStyle = `rgb(255 255 255 / ${clamp(0.35 + (Math.abs(y - prev) / DX) * 4, 0.35, 0.95)})`;
        c.beginPath();
        c.moveTo(xx - DX, prev);
        c.lineTo(xx, y);
        c.stroke();
        prev = y;
      }

      c.lineWidth = 1;
      for (const u of bubbles) {
        c.beginPath();
        c.arc(u.x, u.y, u.r, 0, Math.PI * 2);
        c.fillStyle = "rgb(255 255 255 / .1)";
        c.fill();
        c.strokeStyle = "rgb(255 255 255 / .55)";
        c.stroke();
      }
      for (const d of drops) {
        c.beginPath();
        c.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        c.fillStyle = `rgb(${col.top} / .9)`;
        c.fill();
        c.strokeStyle = "rgb(255 255 255 / .6)";
        c.stroke();
      }
    };

    let frame = 0, last = performance.now(), acc = 0;
    const loop = (now: number) => {
      acc += Math.min(now - last, 100);
      last = now;
      while (acc >= 1000 / 60) { step(); acc -= 1000 / 60; }
      drawBack(now / 1000);
      drawFront();
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);

    // Release the letters one by one; they free-fall into the water
    const timers: number[] = [];
    if (calm) {
      for (const b of bodies) { b.live = b.wet = true; entered.add(b); }
    } else {
      bodies.forEach((b, i) =>
        timers.push(window.setTimeout(() => {
          if (b.live) return; // already picked up by the visitor
          b.live = true;
          b.vx = (Math.random() - 0.5) * 2;
          b.a = (Math.random() - 0.5) * 0.4;
          b.w = (Math.random() < 0.5 ? -1 : 1) * (0.012 + Math.random() * 0.02);
        }, 900 + i * 280))
      );
    }

    // Drag and throw letters; a pointer skimming the surface makes ripples
    const downs = bodies.map((b) => (e: PointerEvent) => {
      b.el.setPointerCapture(e.pointerId);
      grabbed = b;
      b.held = b.live = true;
      px = e.clientX;
      py = e.clientY;
      // Store the grab point in the letter's own frame so it stays on the same spot as the letter turns
      const dx = px - b.x, dy = py - b.y, c = Math.cos(b.a), s = Math.sin(b.a);
      b.ox = c * dx + s * dy;
      b.oy = -s * dx + c * dy;
    });
    bodies.forEach((b, i) => b.el.addEventListener("pointerdown", downs[i]));
    const move = (e: PointerEvent) => {
      px = e.clientX;
      py = e.clientY;
      if (!grabbed && Math.abs(py - surface(px)) < 30) poke(px, clamp(-e.movementY * 0.04 - Math.abs(e.movementX) * 0.015, -1, 1));
    };
    const up = () => { if (grabbed) grabbed.held = false; grabbed = null; };

    const motion = (e: DeviceMotionEvent) => {
      pax = clamp((e.acceleration?.x ?? 0) * 0.05, -1, 1);
      pay = clamp(-(e.acceleration?.y ?? 0) * 0.02, -0.3, 0.3);
    };
    // iOS only sends motion after a tap grants permission
    const allow = () => {
      const D = window.DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
      D?.requestPermission?.().catch(() => {});
    };
    const onResize = () => { resize(); if (!bodies.some((b) => b.live)) place(); };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("resize", onResize);
    window.addEventListener("devicemotion", motion);
    window.addEventListener("click", allow, { once: true });
    return () => {
      cancelAnimationFrame(frame);
      timers.forEach(clearTimeout);
      themeWatch.disconnect();
      bodies.forEach((b, i) => b.el.removeEventListener("pointerdown", downs[i]));
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("devicemotion", motion);
      window.removeEventListener("click", allow);
    };
  }, [letters, anchor]);

  return (
    <>
      <canvas ref={backRef} className="water water-back" aria-hidden="true" />
      <canvas ref={frontRef} className="water water-front" aria-hidden="true" />
    </>
  );
}