import type { MemoryGraph, MemoryNode } from "../lib/constellation";

interface Palette {
  fg: string;
  muted: string;
  primary: string;
  bright: string;
  warning: string;
  bg: string;
}

const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

function readPalette(element: Element): Palette {
  const style = getComputedStyle(element);
  const v = (name: string) => style.getPropertyValue(name).trim();
  return {
    fg: v("--om-foreground"),
    muted: v("--om-muted-foreground"),
    primary: v("--om-primary"),
    bright: v("--om-chart-3"),
    warning: v("--om-warning"),
    bg: v("--om-background"),
  };
}

export const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 4);

export class Field {
  readonly ctx: CanvasRenderingContext2D;
  readonly nodes: MemoryNode[];
  readonly edges: Array<[number, number]>;
  energy: Float32Array;
  born: number[] = [];
  palette: Palette;
  width = 0;
  height = 0;
  scale = 1;
  offsetX = 0;
  offsetY = 0;
  drift = 0;
  dim = 1;
  pointer: { x: number; y: number } | null = null;
  queue: Array<{ i: number; at: number; s: number }> = [];
  visible = false;
  frameId = 0;
  last = 0;
  onTick: ((now: number, dt: number) => void) | null = null;
  decorate: ((ctx: CanvasRenderingContext2D) => void) | null = null;
  nodeAlpha: ((i: number) => number) | null = null;
  nodeScale: ((i: number) => number) | null = null;
  nodePosition: ((i: number) => [number, number] | null) | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly graph: MemoryGraph
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2d unavailable");
    this.ctx = ctx;
    this.palette = readPalette(canvas);
    this.nodes = graph.nodes.map((node) => ({ ...node }));
    this.edges = graph.edges.map(([a, b]) => [a, b]);
    this.energy = new Float32Array(this.nodes.length + 16);
    this.resize();
    new ResizeObserver(() => {
      this.resize();
      this.draw();
    }).observe(canvas);
    new IntersectionObserver(([entry]) => {
      this.visible = Boolean(entry?.isIntersecting);
      if (this.visible) this.start();
    }).observe(canvas);
    new MutationObserver(() => {
      this.palette = readPalette(this.canvas);
      this.draw();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }

  get still(): boolean {
    return motion.matches;
  }

  fit: "cover" | "contain" = "cover";

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pick = this.fit === "cover" ? Math.max : Math.min;
    this.scale = pick(this.width / this.graph.width, this.height / this.graph.height);
    this.offsetX = (this.width - this.graph.width * this.scale) / 2;
    this.offsetY = (this.height - this.graph.height * this.scale) / 2;
  }

  point(i: number): [number, number] {
    const custom = this.nodePosition?.(i);
    const node = this.nodes[i]!;
    const [x, y] = custom ?? [node.x, node.y];
    return [this.offsetX + x * this.scale, this.offsetY + y * this.scale - this.drift * node.z];
  }

  toGraph(x: number, y: number): [number, number] {
    return [(x - this.offsetX) / this.scale, (y - this.offsetY) / this.scale];
  }

  neighbors(i: number): number[] {
    const out: number[] = [];
    for (const [a, b] of this.edges) {
      if (a === i) out.push(b);
      else if (b === i) out.push(a);
    }
    return out;
  }

  pulse(i: number, strength = 1, spread = 2): void {
    const now = performance.now();
    const seen = new Set([i]);
    let ring = [i];
    for (let depth = 0; depth <= spread; depth++) {
      for (const n of ring)
        this.queue.push({ i: n, at: now + depth * 180, s: strength * Math.pow(0.55, depth) });
      const next: number[] = [];
      for (const n of ring)
        for (const m of this.neighbors(n)) {
          if (seen.has(m)) continue;
          seen.add(m);
          next.push(m);
        }
      ring = next;
    }
  }

  addNode(node: MemoryNode, links: number, reuse?: number): number {
    const index = reuse ?? this.nodes.push(node) - 1;
    if (reuse !== undefined) {
      this.nodes[index] = node;
      this.energy[index] = 0;
      for (let e = this.edges.length - 1; e >= 0; e--) {
        const [a, b] = this.edges[e]!;
        if (a === index || b === index) this.edges.splice(e, 1);
      }
    }
    if (this.energy.length < this.nodes.length) {
      const grown = new Float32Array(this.nodes.length + 16);
      grown.set(this.energy);
      this.energy = grown;
    }
    this.nodes
      .map((other, j) => ({ j, d: Math.hypot(other.x - node.x, other.y - node.y) }))
      .filter(({ j }) => j !== index && this.alphaOf(j) > 0.01)
      .sort((a, b) => a.d - b.d)
      .slice(0, links)
      .forEach(({ j }) => this.edges.push([index, j]));
    this.born[index] = performance.now();
    return index;
  }

  start(): void {
    if (this.still) {
      this.draw();
      return;
    }
    if (this.frameId) return;
    this.last = performance.now();
    const loop = (now: number) => {
      if (!this.visible || document.hidden) {
        this.frameId = 0;
        return;
      }
      const dt = Math.min(64, now - this.last);
      this.last = now;
      this.step(now, dt);
      this.draw();
      this.frameId = requestAnimationFrame(loop);
    };
    this.frameId = requestAnimationFrame(loop);
  }

  step(now: number, dt: number): void {
    this.onTick?.(now, dt);
    const decay = Math.exp(-dt / 900);
    for (let i = 0; i < this.nodes.length; i++) this.energy[i]! *= decay;
    this.queue = this.queue.filter((item) => {
      if (item.at > now) return true;
      this.energy[item.i] = Math.max(this.energy[item.i]!, item.s);
      return false;
    });
    if (this.pointer) {
      for (let i = 0; i < this.nodes.length; i++) {
        const [x, y] = this.point(i);
        const d = Math.hypot(x - this.pointer.x, y - this.pointer.y);
        if (d < 120) this.energy[i] = Math.max(this.energy[i]!, 1 - d / 120);
      }
    }
  }

  draw(): void {
    const { ctx, palette } = this;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.lineWidth = 1;
    ctx.strokeStyle = palette.primary;
    for (const [a, b] of this.edges) {
      const visibility = Math.min(this.alphaOf(a), this.alphaOf(b));
      if (visibility <= 0.01) continue;
      const e = Math.max(this.energy[a]!, this.energy[b]!);
      ctx.globalAlpha = (0.2 + 0.55 * e) * visibility * this.dim;
      const [ax, ay] = this.point(a);
      const [bx, by] = this.point(b);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
    const now = performance.now();
    ctx.font = `500 12px "JetBrains Mono Variable", ui-monospace, monospace`;
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i]!;
      const alpha = this.alphaOf(i);
      if (alpha <= 0.01) continue;
      const e = this.energy[i]!;
      const birth = this.born[i] ? ease((now - this.born[i]!) / 700) : 1;
      const r = node.r * (0.7 + node.z * 0.5) * (1 + e * 0.7) * (this.nodeScale?.(i) ?? 1) * birth;
      const [x, y] = this.point(i);
      if (e > 0.05) {
        ctx.globalAlpha = 0.18 * e * alpha;
        ctx.fillStyle = palette.primary;
        ctx.beginPath();
        ctx.arc(x, y, r * 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = (0.45 + 0.55 * Math.max(e, node.z * 0.6)) * alpha * Math.max(this.dim, e);
      ctx.fillStyle = e > 0.5 ? palette.bright : palette.primary;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(0.8, r), 0, Math.PI * 2);
      ctx.fill();
      if (node.label && e > 0.35) {
        ctx.globalAlpha = Math.min(1, (e - 0.35) * 2.4) * alpha;
        ctx.fillStyle = palette.fg;
        const width = ctx.measureText(node.label).width;
        const left = x + 12 + width > this.width - 8 ? x - 12 - width : x + 12;
        ctx.fillText(node.label, left, y + 4);
      }
    }
    this.decorate?.(ctx);
    ctx.globalAlpha = 1;
  }

  alphaOf(i: number): number {
    return this.nodeAlpha?.(i) ?? 1;
  }
}
