import { useEffect, useRef, type RefObject } from "react";

/*
  Units: pixels and frames. Physics runs in fixed 60 Hz steps.

  Water
  - Big motion = standing "slosh" modes  η(x) = Σ aₙ·cos(nπx/W), driven by window/phone motion
  - Small motion = 1D wave equation on columns (splashes, drops, bubbles, finger ripples)

  Letters (rigid boxes fitted to each glyph's real ink bounds)
  - Gravity acts at the centre of mass (the centre of the ink box)
  - Archimedes buoyancy sampled on a grid inside each box, water drag
  - Contacts with the seabed, the walls and each other are solved with impulses:
    a normal impulse stops boxes passing through each other, a Coulomb friction impulse
    lets them slide when the surface is steep enough. Box-on-box contacts are found with
    the separating-axis test and face clipping, so a letter landing flat gets two contact
    points and stays flat. It only tips when its centre of mass is past the edge it rests on.
  - Grabbing a letter attaches a damped spring to the exact point under the pointer.
*/

type Body = {
  el: HTMLElement;
  ghost: SVGTextElement | null;
  x: number; y: number; vx: number; vy: number; // centre of mass (centre of the ink box)
  a: number; w: number;                          // angle, angular velocity
  hx: number; hy: number;                        // half size of the collision box (glyph ink)
  cx: number; cy: number;                        // centre of mass inside the span box
  bw: number; bh: number; base: number;          // span size and baseline
  sx: number; sy: number;                        // span's resting top-left inside the SOON slot
  iu: number; im: number; ii: number;            // inertia per unit mass, inverse mass, inverse inertia
  live: boolean; held: boolean; wet: boolean; touching: boolean;
  ox: number; oy: number;                        // grab point in the letter's own frame
};
type Contact = {
  a: Body | null; b: Body;    // normal points from a to b; a = null is the seabed or a wall
  nx: number; ny: number; px: number; py: number; depth: number; mu: number;
  rax: number; ray: number; rbx: number; rby: number;
  mn: number; mt: number; bias: number; pn: number; pt: number;
};
type Drop = { x: number; y: number; vx: number; vy: number; r: number };
type Bubble = { x: number; y: number; r: number; vy: number; s: number };
type P = [number, number];

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

const G = 0.45;     // gravity, px/frame²
const FILL = 0.2;   // water fills 20% of the viewport height
const RHO = 0.6;    // water density ÷ letter density; below 1 means the letters sink
const DX = 6;       // ripple column spacing, px
const C2 = 0.2;     // (c·dt/dx)², must stay below 0.5
const ZETA = 0.05;  // slosh damping ratio
const WAVE = 0.3;   // overall wave strength

const GRAB_K = 0.1, GRAB_C = 0.3, GRAB_MAX = 4;

// Contact solver
const ITER = 12;      // impulse iterations per step
const SLOP = 0.5;     // allowed overlap, px (stops jitter)
const PUSH = 0.25;    // share of the overlap removed per step, per contact point
const MU_BED = 0.65;  // sand friction
const MU_BOX = 0.4;   // letter-on-letter friction: slides once the slope passes ~22°
const MU_WALL = 0.15;

const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

const makeContact = (a: Body | null, b: Body, nx: number, ny: number, px: number, py: number, depth: number, mu: number): Contact =>
  ({ a, b, nx, ny, px, py, depth, mu, rax: 0, ray: 0, rbx: 0, rby: 0, mn: 0, mt: 0, bias: 0, pn: 0, pt: 0 });

const corners = (b: Body): P[] => {
  const c = Math.cos(b.a), s = Math.sin(b.a);
  const ux = c * b.hx, uy = s * b.hx, vx = -s * b.hy, vy = c * b.hy;
  return [[b.x - ux - vx, b.y - uy - vy], [b.x + ux - vx, b.y + uy - vy], [b.x + ux + vx, b.y + uy + vy], [b.x - ux + vx, b.y - uy + vy]];
};

// Keep the part of segment pq where p·n <= o
const clip = (p: P, q: P, nx: number, ny: number, o: number): [P, P] | null => {
  const dp = p[0] * nx + p[1] * ny - o, dq = q[0] * nx + q[1] * ny - o;
  if (dp > 0 && dq > 0) return null;
  if (dp <= 0 && dq <= 0) return [p, q];
  const t = dp / (dp - dq);
  const m: P = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  return dp <= 0 ? [p, m] : [m, q];
};

// Oriented box vs oriented box: separating axes, then clip the incident face to the reference face
const boxBox = (A: Body, B: Body, out: Contact[]) => {
  const dx = B.x - A.x, dy = B.y - A.y;
  const ra = Math.hypot(A.hx, A.hy), rb = Math.hypot(B.hx, B.hy);
  if (dx * dx + dy * dy > (ra + rb) * (ra + rb)) return;

  const ca = Math.cos(A.a), sa = Math.sin(A.a), cb = Math.cos(B.a), sb = Math.sin(B.a);
  const reach = (c: number, s: number, hx: number, hy: number, nx: number, ny: number) =>
    hx * Math.abs(c * nx + s * ny) + hy * Math.abs(-s * nx + c * ny);
  const tests = [
    { ref: A, inc: B, n: [ca, sa] as P, t: [-sa, ca] as P, h: A.hx, e: A.hy },
    { ref: A, inc: B, n: [-sa, ca] as P, t: [ca, sa] as P, h: A.hy, e: A.hx },
    { ref: B, inc: A, n: [cb, sb] as P, t: [-sb, cb] as P, h: B.hx, e: B.hy },
    { ref: B, inc: A, n: [-sb, cb] as P, t: [cb, sb] as P, h: B.hy, e: B.hx },
  ];
  let best = tests[0], bestSep = -Infinity;
  for (const k of tests) {
    const [nx, ny] = k.n;
    const sep = Math.abs(dx * nx + dy * ny) - reach(ca, sa, A.hx, A.hy, nx, ny) - reach(cb, sb, B.hx, B.hy, nx, ny);
    if (sep > 0) return;
    if (sep > bestSep + 0.05) { bestSep = sep; best = k; } // small bias keeps the chosen face stable
  }

  const { ref, inc, h, e } = best;
  let [nx, ny] = best.n;
  if ((inc.x - ref.x) * nx + (inc.y - ref.y) * ny < 0) { nx = -nx; ny = -ny; }
  const [tx, ty] = best.t;
  const face = ref.x * nx + ref.y * ny + h;
  const tc = ref.x * tx + ref.y * ty;

  // Incident face: the side of the other box that faces most against the normal
  const ic = Math.cos(inc.a), is = Math.sin(inc.a);
  const du = ic * nx + is * ny, dv = -is * nx + ic * ny;
  let p: P, q: P;
  if (Math.abs(du) > Math.abs(dv)) {
    const s = du > 0 ? -1 : 1;
    const fx = inc.x + s * ic * inc.hx, fy = inc.y + s * is * inc.hx;
    p = [fx - is * inc.hy, fy + ic * inc.hy];
    q = [fx + is * inc.hy, fy - ic * inc.hy];
  } else {
    const s = dv > 0 ? -1 : 1;
    const fx = inc.x - s * is * inc.hy, fy = inc.y + s * ic * inc.hy;
    p = [fx + ic * inc.hx, fy + is * inc.hx];
    q = [fx - ic * inc.hx, fy - is * inc.hx];
  }
  let seg = clip(p, q, -tx, -ty, -(tc - e));
  if (seg) seg = clip(seg[0], seg[1], tx, ty, tc + e);
  if (!seg) return;
  for (const [x, y] of seg) {
    const d = face - (x * nx + y * ny);
    if (d > 0) out.push(makeContact(ref, inc, nx, ny, x + nx * d * 0.5, y + ny * d * 0.5, d, MU_BOX));
  }
};

const relVel = (c: Contact): P => {
  const { a, b } = c;
  let vx = b.vx - b.w * c.rby, vy = b.vy + b.w * c.rbx;
  if (a) { vx -= a.vx - a.w * c.ray; vy -= a.vy + a.w * c.rax; }
  return [vx, vy];
};
const applyImpulse = (c: Contact, jx: number, jy: number) => {
  const { a, b } = c;
  b.vx += jx * b.im; b.vy += jy * b.im; b.w += b.ii * (c.rbx * jy - c.rby * jx);
  if (a) { a.vx -= jx * a.im; a.vy -= jy * a.im; a.w -= a.ii * (c.rax * jy - c.ray * jx); }
};

type Props = {
  letters: RefObject<(HTMLElement | null)[]>;
  ghosts: RefObject<(SVGTextElement | null)[]>;
  slot: RefObject<HTMLElement | null>;
  onSettled: () => void;
};

export default function Water({ letters, ghosts, slot, onSettled }: Props) {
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

    const sizeTank = () => {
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
        m.beta = m.n % 2 ? (m.w * m.w * 4 * W) / (m.n * m.n * Math.PI * Math.PI * G) : 0;
        m.a = m.v = 0;
      }
      const rnd = seeded(7);
      rocks = Array.from({ length: Math.ceil(W / 150) }, () => ({ x: rnd() * W, r: 7 + rnd() * 16, s: 0.5 + rnd() * 0.4 }));
      weeds = Array.from({ length: Math.ceil(W / 60) }, () => ({ x: rnd() * W, len: depth * (0.2 + rnd() * 0.35), p: rnd() * 6.28 }));
    };
    sizeTank();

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
      .map((el, i) => ({ el, ghost: ghosts.current?.[i] ?? null }))
      .filter((p): p is { el: HTMLElement; ghost: SVGTextElement | null } => !!p.el)
      .map(({ el, ghost }) => ({
        el, ghost, x: 0, y: 0, vx: 0, vy: 0, a: 0, w: 0, hx: 10, hy: 10, cx: 0, cy: 0,
        bw: 0, bh: 0, base: 0, sx: 0, sy: 0, iu: 1, im: 1, ii: 1,
        live: false, held: false, wet: false, touching: false, ox: 0, oy: 0,
      }));

    // Fit the collision box to the glyph's real ink, so letters touch where you see them touch
    const meter = document.createElement("canvas").getContext("2d");
    const measure = (b: Body) => {
      const el = b.el;
      b.bw = el.offsetWidth;
      b.bh = el.offsetHeight;
      const probe = document.createElement("span");
      probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
      el.appendChild(probe);
      b.base = probe.offsetTop;
      probe.remove();

      let L = -b.bw * 0.06, R = b.bw * 0.94, A = b.base - b.bh * 0.1, D = 0; // fallback
      if (meter) {
        const cs = getComputedStyle(el);
        meter.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const m = meter.measureText(el.textContent ?? "");
        if (m.actualBoundingBoxLeft + m.actualBoundingBoxRight > 0 && m.actualBoundingBoxAscent > 0) {
          L = m.actualBoundingBoxLeft; R = m.actualBoundingBoxRight;
          A = m.actualBoundingBoxAscent; D = m.actualBoundingBoxDescent;
        }
      }
      b.hx = Math.max(4, (L + R) / 2);
      b.hy = Math.max(4, (A + D) / 2);
      b.cx = (R - L) / 2;
      b.cy = b.base + (D - A) / 2;
      const mass = 4 * b.hx * b.hy * 0.001;
      b.iu = (4 * b.hx * b.hx + 4 * b.hy * b.hy) / 12;
      b.im = 1 / mass;
      b.ii = 1 / (mass * b.iu);
      el.style.transformOrigin = `${b.cx}px ${b.cy}px`;
    };

    // Resting spots inside the SOON slot; the dashed outline is drawn on exactly the same spots
    const layout = () => {
      const r = slot.current?.getBoundingClientRect(), pr = back.getBoundingClientRect();
      const top = r ? r.top - pr.top : H * 0.3;
      const mid = r ? r.left - pr.left + r.width / 2 : W / 2;
      const gap = Math.round((bodies[0]?.bh ?? 100) * 0.04);
      const total = bodies.reduce((s, b) => s + b.bw + gap, -gap);
      let x = mid - total / 2;
      for (const b of bodies) {
        b.sx = x;
        b.sy = top;
        x += b.bw + gap;
        b.ghost?.setAttribute("x", `${b.sx}`);
        b.ghost?.setAttribute("y", `${b.sy + b.base}`);
      }
    };

    const render = (b: Body) => {
      b.el.style.transform = `translate(${b.x - b.cx}px, ${b.y - b.cy}px) rotate(${b.a}rad)`;
    };

    const refresh = () => {
      bodies.forEach(measure);
      layout();
      for (const b of bodies) {
        if (b.live) {
          b.x = clamp(b.x, b.hx, W - b.hx);
          b.y = Math.min(b.y, bedY(b.x) - b.hy);
        } else {
          b.a = b.w = b.vx = b.vy = 0;
          b.x = b.sx + b.cx;
          b.y = b.sy + b.cy;
          b.el.style.opacity = "1";
        }
        render(b);
      }
    };
    refresh();
    document.fonts?.ready.then(refresh);

    const showGhost = (b: Body) => b.ghost?.classList.add("is-shown");

    const drops: Drop[] = [], bubbles: Bubble[] = [];
    const entered = new Set<Body>(), touched = new Set<Body>();
    let told = false, fallback = false, frameNo = 0;

    const splash = (b: Body, speed: number) => {
      const bw = b.hx * 2;
      const count = Math.round(clamp(speed * 2.5, 6, 26));
      for (let k = 0; k < count; k++) {
        const x = b.x + (Math.random() - 0.5) * bw * 1.1;
        drops.push({
          x, y: surface(x) - 2,
          vx: (Math.random() - 0.5) * speed * 0.7 + b.vx * 0.3,
          vy: -(0.3 + Math.random()) * speed * 0.4,
          r: 1 + Math.random() * 2.2,
        });
      }
      for (let k = 0; k < 18; k++)
        bubbles.push({ x: b.x + (Math.random() - 0.5) * bw, y: surface(b.x) + Math.random() * b.hy * 1.6, r: 1 + Math.random() * 3, vy: 0.5, s: Math.random() * 6 });
      poke(b.x, -Math.min(speed, 12) * 0.22);
    };

    let sx = window.screenX, sy = window.screenY, wvx = 0, wvy = 0;
    let ax = 0, ay = 0, pax = 0, pay = 0, px = 0, py = 0;
    let grabbed: Body | null = null;
    const contacts: Contact[] = [];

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
      const ge = G - ay;

      for (const m of modes) {
        const w2 = m.w * m.w * (ge / G);
        m.v += -w2 * m.a - 2 * ZETA * m.w * m.v + m.beta * ax * WAVE;
        m.a = clamp(m.a + m.v, -depth * 0.15, depth * 0.15);
      }
      for (let i = 0; i < N; i++) {
        const l = h[i ? i - 1 : 1], r = h[i < N - 1 ? i + 1 : N - 2];
        v[i] = (v[i] + C2 * (l + r - 2 * h[i])) * 0.985 - 0.002 * h[i];
      }
      for (let i = 0; i < N; i++) h[i] += v[i];
      if (!calm && Math.random() < 0.25) poke(Math.random() * W, (Math.random() - 0.5) * 0.06);
      if (Math.abs(ay) > 0.05) poke(Math.random() * W, ay * 1);

      const live = bodies.filter((b) => b.live);

      // 1. Forces: gravity, grab spring, buoyancy, drag
      const K = 5;
      for (const b of live) {
        const cos = Math.cos(b.a), sin = Math.sin(b.a);
        b.vy += ge;
        b.vx -= ax;

        if (b.held) {
          const rx = cos * b.ox - sin * b.oy, ry = sin * b.ox + cos * b.oy;
          const gvx = b.vx - b.w * ry, gvy = b.vy + b.w * rx;
          let fx = (px - (b.x + rx)) * GRAB_K - gvx * GRAB_C;
          let fy = (py - (b.y + ry)) * GRAB_K - gvy * GRAB_C;
          const fm = Math.hypot(fx, fy);
          if (fm > GRAB_MAX) { fx *= GRAB_MAX / fm; fy *= GRAB_MAX / fm; }
          b.vx += fx;
          b.vy += fy;
          b.w += (rx * fy - ry * fx) / b.iu;
          b.w *= 0.994;
        }

        // Buoyancy acts where the water is: sample the box on a grid
        let under = 0;
        const f = (ge * RHO) / (K * K);
        for (let i = 0; i < K; i++)
          for (let j = 0; j < K; j++) {
            const lx = ((i + 0.5) / K - 0.5) * 2 * b.hx, ly = ((j + 0.5) / K - 0.5) * 2 * b.hy;
            const x = b.x + cos * lx - sin * ly, y = b.y + sin * lx + cos * ly;
            if (y > surface(x)) {
              under += 1 / (K * K);
              b.vy -= f;
              b.w -= ((x - b.x) * f) / b.iu;
            }
          }
        if (under > 0 && under < 1) poke(b.x, -clamp(b.vy, -6, 6) * 0.02);
        if (under > 0 && !b.wet) {
          const speed = Math.hypot(b.vx, b.vy);
          if (speed > 2) splash(b, speed);
          entered.add(b);
        }
        b.wet = under > 0;

        b.vx *= 1 - (0.015 + 0.004 * Math.abs(b.vx)) * under - 0.001;
        b.vy *= 1 - (0.05 + 0.006 * Math.abs(b.vy)) * under - 0.001;
        b.w *= 1 - 0.09 * under - 0.004;
        b.w = clamp(b.w, -0.3, 0.3);
        if (under > 0) b.vx += ((surface(b.x + 6) - surface(b.x - 6)) / 12) * ge * 0.3 * under;
      }

      // 2. Contacts
      contacts.length = 0;
      for (const b of live) {
        for (const [x, y] of corners(b)) {
          const gx = clamp(x, 0, W);
          const slope = (bedY(gx + 2) - bedY(gx - 2)) / 4;
          const len = Math.hypot(slope, 1);
          const d = (y - bedY(gx)) / len;
          if (d > 0) contacts.push(makeContact(null, b, slope / len, -1 / len, x, y, d, MU_BED));
          if (x < 0) contacts.push(makeContact(null, b, 1, 0, x, y, -x, MU_WALL));
          if (x > W) contacts.push(makeContact(null, b, -1, 0, x, y, x - W, MU_WALL));
          if (y < 0) contacts.push(makeContact(null, b, 0, 1, x, y, -y, MU_WALL));
        }
      }
      for (let i = 0; i < live.length; i++)
        for (let j = i + 1; j < live.length; j++) boxBox(live[i], live[j], contacts);

      // 3. Solve: normal impulses stop the overlap, friction impulses decide slide or stick
      for (const b of live) b.touching = false;
      for (const c of contacts) {
        const { a, b } = c;
        c.rbx = c.px - b.x; c.rby = c.py - b.y;
        if (a) { c.rax = c.px - a.x; c.ray = c.py - a.y; a.touching = true; }
        b.touching = true;
        const imA = a ? a.im : 0, iiA = a ? a.ii : 0;
        const rnA = c.rax * c.ny - c.ray * c.nx, rnB = c.rbx * c.ny - c.rby * c.nx;
        c.mn = 1 / (imA + b.im + iiA * rnA * rnA + b.ii * rnB * rnB);
        const tx = -c.ny, ty = c.nx;
        const rtA = c.rax * ty - c.ray * tx, rtB = c.rbx * ty - c.rby * tx;
        c.mt = 1 / (imA + b.im + iiA * rtA * rtA + b.ii * rtB * rtB);
        const [vx, vy] = relVel(c);
        const vn = vx * c.nx + vy * c.ny;
        const bounce = b.wet ? 0.05 : 0.2; // water soaks up the bounce
        c.bias = vn < -1.5 ? -bounce * vn : 0;
      }
      for (let it = 0; it < ITER; it++)
        for (const c of contacts) {
          let [vx, vy] = relVel(c);
          const vn = vx * c.nx + vy * c.ny;
          const pn0 = c.pn;
          c.pn = Math.max(0, pn0 + c.mn * (c.bias - vn));
          const dn = c.pn - pn0;
          applyImpulse(c, c.nx * dn, c.ny * dn);

          [vx, vy] = relVel(c);
          const tx = -c.ny, ty = c.nx;
          const vt = vx * tx + vy * ty;
          const lim = c.mu * c.pn;
          const pt0 = c.pt;
          c.pt = clamp(pt0 - c.mt * vt, -lim, lim);
          const dt = c.pt - pt0;
          applyImpulse(c, tx * dt, ty * dt);
        }

      // Things at rest stay at rest instead of buzzing
      for (const b of live)
        if (b.touching && !b.held && Math.hypot(b.vx, b.vy) < 0.15 && Math.abs(b.w) < 0.003) {
          b.vx *= 0.5; b.vy *= 0.5; b.w *= 0.5;
        }

      // 4. Move, then remove leftover overlap without adding speed
      for (const b of live) {
        b.x += b.vx;
        b.y += b.vy;
        b.a += b.w;
      }
      for (const c of contacts) {
        const k = Math.max(0, c.depth - SLOP) * PUSH;
        if (!k) continue;
        const { a, b } = c, imA = a ? a.im : 0, sum = imA + b.im;
        b.x += (c.nx * k * b.im) / sum;
        b.y += (c.ny * k * b.im) / sum;
        if (a) { a.x -= (c.nx * k * imA) / sum; a.y -= (c.ny * k * imA) / sum; }
      }

      for (const b of live) {
        render(b);
        if (b.wet && b.touching && !b.held) touched.add(b);
      }

      if (!told && bodies.length && touched.size === bodies.length) {
        told = true;
        timers.push(window.setTimeout(() => settled.current(), 700));
      } else if (!told && !fallback && bodies.length && entered.size === bodies.length) {
        fallback = true;
        timers.push(window.setTimeout(() => { if (!told) { told = true; settled.current(); } }, 6000));
      }

      for (let i = drops.length - 1; i >= 0; i--) {
        const d = drops[i];
        d.vy += ge;
        d.vx = (d.vx - ax) * 0.995;
        d.x += d.vx;
        d.y += d.vy;
        if (d.vy > 0 && d.y > surface(d.x)) { poke(d.x, -d.r * 0.06); drops.splice(i, 1); }
        else if (d.x < -10 || d.x > W + 10) drops.splice(i, 1);
      }

      if (!calm && Math.random() < 0.03) {
        const x = Math.random() * W;
        bubbles.push({ x, y: bedY(x) - 2, r: 1 + Math.random() * 2.5, vy: 0, s: Math.random() * 6 });
      }
      for (let i = bubbles.length - 1; i >= 0; i--) {
        const u = bubbles[i];
        u.vy = Math.max(u.vy - 0.03, -(0.5 + u.r * 0.35));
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

    const drawFront = () => {
      const c = fctx;
      c.clearRect(0, 0, W, H);
      const g = c.createLinearGradient(0, level - 20, 0, H);
      g.addColorStop(0, `rgb(${col.top} / .3)`);
      g.addColorStop(1, `rgb(${col.deep} / .42)`);
      c.fillStyle = g;
      waterPath(c);
      c.fill();

      c.save();
      waterPath(c);
      c.clip();
      c.translate(0, 6);
      surfaceLine(c);
      c.lineWidth = 12;
      c.strokeStyle = "rgb(255 255 255 / .08)";
      c.stroke();
      c.restore();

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

    // Release the letters one by one. They fall upright; only contacts make them turn.
    const timers: number[] = [];
    if (calm) {
      for (const b of bodies) {
        b.live = b.wet = true;
        b.y = bedY(b.x) - b.hy - 1;
        entered.add(b);
        showGhost(b);
        render(b);
      }
    } else {
      bodies.forEach((b, i) =>
        timers.push(window.setTimeout(() => {
          if (b.live) return;
          b.live = true;
          b.vx = (Math.random() - 0.5) * 1.6;
          showGhost(b);
        }, 900 + i * 280))
      );
    }

    const downs = bodies.map((b) => (e: PointerEvent) => {
      b.el.setPointerCapture(e.pointerId);
      grabbed = b;
      b.held = b.live = true;
      showGhost(b);
      px = e.clientX;
      py = e.clientY;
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
    const allow = () => {
      const D = window.DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
      D?.requestPermission?.().catch(() => {});
    };
    const onResize = () => { sizeTank(); refresh(); };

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
  }, [letters, ghosts, slot]);

  return (
    <>
      <canvas ref={backRef} className="water water-back" aria-hidden="true" />
      <canvas ref={frontRef} className="water water-front" aria-hidden="true" />
    </>
  );
}