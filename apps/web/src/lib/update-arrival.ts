import { createNovaRenderer, resolveNovaColors } from "./nova";

export const ARRIVAL_TIMING = { card: 2.75, end: 3.7, orb: 132, tail: 0.62 } as const;
const NOVA_CANVAS_SIZE = 256;

const VEIL_FS = `precision highp float; varying vec2 v;
uniform vec2 R; uniform vec2 F; uniform float S; uniform float I; uniform float T; uniform float D; uniform vec3 A; uniform vec3 B; uniform vec3 C;
void main(){
  vec2 p = (vec2(v.x,1.-v.y)*R-F)/S;
  vec2 q = p*1.5;
  q += .38*vec2(sin(2.1*q.y+T*1.3),sin(1.8*q.x-T*1.1));
  q += .22*vec2(sin(3.4*q.y-T*.9+1.),sin(2.9*q.x+T*1.5+2.));
  float f1 = .5+.5*sin(q.x*2.3+T*.8), f2 = .5+.5*sin(q.y*2.7-T*1.05+1.3);
  vec3 c = mix(mix(A,B,f1),C,f2*.75);
  float band = q.y-.26*sin(q.x*2.6+T*1.9), rib = exp(-band*band*7.);
  vec2 w = p+.09*vec2(sin(p.y*4.+T*2.3),sin(p.x*3.6-T*2.));
  float body = exp(-dot(w,w)*1.9);
  float a = body*(.5+.5*f1*f2+.55*rib)*I;
  c = mix(c,mix(vec3(1.,.97,.93),B*1.1,D),rib*mix(.25,.6,D));
  gl_FragColor = vec4(c*a,a);
}`;

const ORB = [
  { at: 0, a0: -0.55, a: 0.43, b: 0.37, tilt: -0.16, k: 0 },
  { at: 0.16, a0: -1.5, a: 0.36, b: 0.42, tilt: 0.22, k: 2.1 },
  { at: 0.3, a0: 0.25, a: 0.47, b: 0.29, tilt: 0.06, k: 4.2 },
] as const;

const AVATAR_SELECTOR = ".durable-agent-list .durable-agent-avatar, .agent-sidebar .session-avatar, .chat-toolbar .agent-avatar";

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const seededRandom = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const mixRgb = (c: number[], to: number[], m: number) => c.map((n, i) => Math.round(n + (to[i] - n) * m));
const rgba = (c: number[], a = 1) => `rgba(${c.join()},${a})`;

interface Point {
  x: number;
  y: number;
}

interface VeilRenderer {
  canvas: HTMLCanvasElement;
  draw(t: number, x: number, y: number, s: number, i: number): void;
  free(): void;
}

function createVeilRenderer(width: number, height: number, colors: number[][], dark: boolean): VeilRenderer | null {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) return null;

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };

  const program = gl.createProgram();
  if (!program) return null;
  const vertex = compile(gl.VERTEX_SHADER, "attribute vec2 a; varying vec2 v; void main(){ v=a*.5+.5; gl_Position=vec4(a,0.,1.); }");
  const fragment = compile(gl.FRAGMENT_SHADER, VEIL_FS);
  if (vertex && fragment) {
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
  }
  if (vertex) gl.deleteShader(vertex);
  if (fragment) gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }

  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const attrib = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(attrib);
  gl.vertexAttribPointer(attrib, 2, gl.FLOAT, false, 0, 0);
  // Soft light: half resolution is enough.
  canvas.width = Math.max(1, Math.round(width / 2));
  canvas.height = Math.max(1, Math.round(height / 2));
  gl.viewport(0, 0, canvas.width, canvas.height);

  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const uF = uniform("F");
  const uS = uniform("S");
  const uI = uniform("I");
  const uT = uniform("T");
  gl.uniform2f(uniform("R"), width, height);
  gl.uniform1f(uniform("D"), dark ? 1 : 0);
  (["A", "B", "C"] as const).forEach((name, i) => gl.uniform3fv(uniform(name), colors[i]));

  let freed = false;
  return {
    canvas,
    draw(t, x, y, s, i) {
      if (freed) return;
      gl.uniform2f(uF, x, y);
      gl.uniform1f(uS, s);
      gl.uniform1f(uI, i);
      gl.uniform1f(uT, t);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    free() {
      if (freed) return;
      freed = true;
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/** Comet i at time t. Pure function of t, so tails are just the past. */
function comet(i: number, t: number, width: number, height: number, target: Point) {
  const o = ORB[i];
  const s = t - o.at;
  const angle = o.a0 - (1.55 * s + 0.42 * s * s);
  const out = 1 + 0.75 * (1 - smoothstep(-0.25, 0.75, s));
  const e = smoothstep(0.55, 2.2, s);
  const rot = (x: number, y: number, r: number): [number, number] => [
    x * Math.cos(r) - y * Math.sin(r),
    x * Math.sin(r) + y * Math.cos(r),
  ];
  const [wx, wy] = rot(Math.cos(angle) * width * o.a * out, Math.sin(angle) * height * o.b * out, o.tilt);
  const radius = ARRIVAL_TIMING.orb * 0.37;
  const [kx, ky] = rot(Math.cos(angle) * radius, Math.sin(angle) * radius * 0.72, o.k + t * 0.4);
  return {
    x: (width / 2 + wx) * (1 - e) + (target.x + kx) * e,
    y: (height / 2 + wy) * (1 - e) + (target.y + ky) * e,
    near: 0.75 + 0.35 * Math.sin(angle + 0.8),
    e,
  };
}

function createGlowSprites(rgb: number[][]): HTMLCanvasElement[] {
  return rgb.map((c) => {
    const sprite = document.createElement("canvas");
    sprite.width = sprite.height = 64;
    const g = sprite.getContext("2d");
    if (g) {
      const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      for (const [stop, alpha] of [[0, 1], [0.18, 0.62], [0.4, 0.24], [0.7, 0.06], [1, 0]] as const) {
        grad.addColorStop(stop, rgba(c, alpha));
      }
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
    }
    return sprite;
  });
}

function wakeNearbyAvatars(width: number, height: number, target: Point): Animation[] {
  const anims: Animation[] = [];
  document.querySelectorAll(AVATAR_SELECTOR).forEach((el) => {
    if (typeof el.animate !== "function") return;
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    let best = 1e9;
    let at = 0;
    for (let t = 0.2; t < 2.2; t += 0.02) {
      for (let i = 0; i < 3; i++) {
        const c = comet(i, t, width, height, target);
        const d = Math.hypot(c.x - r.left - r.width / 2, c.y - r.top - r.height / 2);
        if (d < best) {
          best = d;
          at = t;
        }
      }
    }
    if (best < 150) {
      anims.push(el.animate(
        [
          { scale: 1, filter: "brightness(1)" },
          { scale: 1.09, filter: "brightness(1.18)", offset: 0.3 },
          { scale: 1, filter: "brightness(1)" },
        ],
        { duration: 700, delay: Math.max(0, at * 1000 - 120), easing: "ease-in-out" },
      ));
    }
  });
  return anims;
}

export interface UpdateArrivalOptions {
  target: Point;
  onReveal: () => void;
  onDone?: () => void;
  onError?: () => void;
}

/**
 * Plays the 3.7s update arrival animation travelling towards `target`.
 * Calls `onReveal` at 2.75s to open the card and returns an idempotent stop function
 * that cancels the loop and avatar effects, removes the layer, and frees both WebGL contexts.
 */
export function startUpdateArrival(options: UpdateArrivalOptions): () => void {
  const { target, onReveal, onDone, onError } = options;
  let stopped = false;
  let raf = 0;
  let anims: Animation[] = [];
  let wrap: HTMLDivElement | null = null;
  let veil: VeilRenderer | null = null;
  let nova: ReturnType<typeof createNovaRenderer> = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (raf) window.cancelAnimationFrame(raf);
    raf = 0;
    for (const anim of anims) anim.cancel();
    anims = [];
    veil?.free();
    veil = null;
    nova?.free();
    nova = null;
    wrap?.remove();
    wrap = null;
  };

  const fail = () => {
    stop();
    if (onError) onError();
    else onReveal();
  };

  try {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const dark = document.documentElement.dataset.theme === "dark";
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    wrap = document.createElement("div");
    wrap.className = "update-arrival";
    wrap.setAttribute("aria-hidden", "true");
    document.body.append(wrap);

    const colors = resolveNovaColors(wrap);
    const rgb = colors.map((c) => c.map((n) => Math.round(n * 255)));

    veil = createVeilRenderer(width, height, colors, dark);
    nova = createNovaRenderer();

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      fail();
      return stop;
    }
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    if (veil) wrap.append(veil.canvas);
    wrap.append(canvas);

    // Heads burn white on dark, stay saturated on light (as in Nova).
    const hot = rgb.map((c) => dark ? mixRgb(c, [255, 248, 238], 0.82) : mixRgb(c, [150, 50, 0], 0.12));
    const glow = createGlowSprites(rgb);

    const puff = (i: number, px: number, py: number, r: number, a: number) => {
      if (a <= 0.003) return;
      ctx.globalAlpha = Math.min(1, a);
      ctx.drawImage(glow[i], px - r, py - r, r * 2, r * 2);
    };

    const star = (px: number, py: number, r: number, a: number, color: string) => {
      ctx.globalAlpha = Math.min(1, a);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(px + r, py);
      for (let i = 1; i <= 4; i++) {
        ctx.quadraticCurveTo(px, py, px + Math.cos((i * Math.PI) / 2) * r, py + Math.sin((i * Math.PI) / 2) * r);
      }
      ctx.fill();
    };

    // Stardust: some shed by the comets, some already sleeping in the window. All ends in the orb.
    const nextRand = seededRandom(20261);
    const diagonal = Math.hypot(width, height) || 1;
    const dust = Array.from({ length: 190 }, (_, n) => {
      const own = n % 3;
      const wild = n < 52;
      const born = wild ? 0.05 + nextRand() * 0.7 : 0.2 + nextRand() * 1.75;
      const origin = wild ? { x: nextRand() * width, y: nextRand() * height } : comet(own, born, width, height, target);
      const spread = wild ? 0 : 26;
      const far = Math.hypot(origin.x - target.x, origin.y - target.y) / diagonal;
      return {
        own,
        born,
        x: origin.x + (nextRand() - 0.5) * spread,
        y: origin.y + (nextRand() - 0.5) * spread,
        vx: (nextRand() - 0.5) * 34,
        vy: (nextRand() - 0.5) * 34 - 8,
        r: 0.7 + nextRand() * nextRand() * 2.1,
        tw: 5 + nextRand() * 6,
        ph: nextRand() * 6.3,
        star: nextRand() < 0.24,
        go: Math.max(born + 0.25, 1.05 + nextRand() * 0.55 - far * 0.2),
        hit: 2.2 + nextRand() * 0.5,
        bend: (60 + nextRand() * 120) * (0.35 + far),
      };
    });

    const draw = (t: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const bye = 1 - smoothstep(ARRIVAL_TIMING.card, ARRIVAL_TIMING.card + 0.55, t);
      const g = smoothstep(0.35, 2.35, t);
      const L = Math.hypot(width, height);
      if (veil) {
        veil.draw(
          t + 3,
          width * 0.66 * (1 - g) + target.x * g,
          height * 0.36 * (1 - g) + target.y * g,
          L * 0.62 * (1 - g) + 120 * g,
          smoothstep(0, 0.8, t) * (dark ? 0.17 + 0.25 * g : 0.19 + 0.2 * g) * bye,
        );
      }

      ctx.globalCompositeOperation = dark ? "lighter" : "source-over";
      for (const d of dust) {
        const age = t - d.born;
        if (age < 0 || t > d.hit) continue;
        const m = clamp01((t - d.go) / (d.hit - d.go));
        const e = m * m * m;
        const f = Math.min(age, 1.2);
        const sx = d.x + d.vx * f;
        const sy = d.y + d.vy * f;
        const dx = target.x - sx;
        const dy = target.y - sy;
        const dist = Math.hypot(dx, dy) || 1;
        const bend = Math.sin(e * Math.PI) * d.bend;
        const px = sx + dx * e + (dy / dist) * bend;
        const py = sy + dy * e - (dx / dist) * bend;
        const a = smoothstep(0, 0.22, age) * (0.45 + 0.55 * Math.sin(t * d.tw + d.ph)) * (1 - smoothstep(0.92, 1, m));
        if (a <= 0) continue;
        puff(d.own, px, py, d.r * 5, a * 0.5);
        if (d.star) {
          star(px, py, d.r * 3.4, a, rgba(hot[d.own]));
        } else {
          ctx.globalAlpha = a;
          ctx.fillStyle = rgba(hot[d.own]);
          ctx.beginPath();
          ctx.arc(px, py, d.r * 0.75, 0, 7);
          ctx.fill();
        }
      }

      const cometFade = 1 - smoothstep(2.4, 2.8, t);
      if (cometFade > 0) {
        for (let i = 0; i < 3; i++) {
          const steps = 90;
          const layers = 16;
          const head = comet(i, t, width, height, target);
          const small = 1 - 0.42 * head.e;
          const live = smoothstep(0, 0.3, t - ORB[i].at) * cometFade;
          if (live <= 0) continue;
          const pts = Array.from({ length: steps + 1 }, (_, n) => comet(i, t - (n / steps) * ARRIVAL_TIMING.tail, width, height, target));
          for (let n = 1; n <= steps; n++) {
            const u = 1 - n / steps;
            puff(i, pts[n].x, pts[n].y, 6 + 26 * u * small, live * u * u * 0.15);
          }
          // Whole strokes stacked from long and thin to short and bright: a taper with no seams.
          ctx.lineCap = ctx.lineJoin = "round";
          for (let l = 1; l <= layers; l++) {
            const u = l / layers;
            const end = Math.max(2, Math.round(steps * (1 - u * 0.96) ** 1.25));
            ctx.globalAlpha = live * (0.07 + 0.2 * u);
            ctx.strokeStyle = rgba(mixRgb(rgb[i], hot[i], u));
            ctx.lineWidth = (0.5 + 3.4 * u) * head.near * small;
            ctx.beginPath();
            ctx.moveTo(head.x, head.y);
            for (let n = 1; n <= end; n++) ctx.lineTo(pts[n].x, pts[n].y);
            ctx.stroke();
          }
          puff(i, head.x, head.y, 44 * head.near * small, live * 0.55);
          puff(i, head.x, head.y, 15 * head.near * small, live);
          ctx.globalAlpha = live;
          ctx.fillStyle = rgba(hot[i]);
          ctx.beginPath();
          ctx.arc(head.x, head.y, 3.1 * head.near * small, 0, 7);
          ctx.fill();
        }
      }

      // The Nova itself: grows as the light arrives, swells, then opens into the card.
      const grow = smoothstep(1.75, 2.6, t);
      const open = smoothstep(ARRIVAL_TIMING.card - 0.08, ARRIVAL_TIMING.card + 0.42, t);
      if (grow > 0 && open < 1) {
        const sz = ARRIVAL_TIMING.orb * (grow * (1 + 0.1 * Math.sin(grow * Math.PI)) + open * 0.9);
        const px = Math.min(NOVA_CANVAS_SIZE, Math.round(ARRIVAL_TIMING.orb * dpr));
        ctx.globalCompositeOperation = "source-over";
        puff(0, target.x, target.y, sz * 1.15, grow * (1 - open) * 0.42);
        if (nova) {
          nova.draw(px, px, t * 1.15 + 2, dark, colors);
          ctx.globalAlpha = smoothstep(0, 0.5, grow) * (1 - open);
          ctx.drawImage(nova.canvas, 0, NOVA_CANVAS_SIZE - px, px, px, target.x - sz / 2, target.y - sz / 2, sz, sz);
        }
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    };

    anims = wakeNearbyAvatars(width, height, target);
    const startTime = performance.now();
    let revealed = false;

    const tick = (now: number) => {
      if (stopped) return;
      try {
        const t = Math.max(0, (now - startTime) / 1000);
        draw(t);
        if (!revealed && t >= ARRIVAL_TIMING.card) {
          revealed = true;
          onReveal();
        }
        if (t < ARRIVAL_TIMING.end) {
          raf = window.requestAnimationFrame(tick);
        } else {
          stop();
          onDone?.();
        }
      } catch {
        if (!revealed) {
          revealed = true;
          fail();
        } else {
          stop();
          onDone?.();
        }
      }
    };

    raf = window.requestAnimationFrame(tick);
  } catch {
    fail();
  }

  return stop;
}
