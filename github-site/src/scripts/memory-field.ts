import { captureGraph, dreamGraph, heroGraph, type MemoryNode } from "../lib/constellation";
import { ease, Field } from "./field-renderer";

function hero(root: HTMLElement): void {
  const canvas = root.querySelector("canvas")!;
  const labels = JSON.parse(root.dataset.labels ?? "[]") as string[];
  const field = new Field(canvas, heroGraph(labels));
  const focus = field.nodes.findIndex((node) => node.label === labels[0]);
  const chat = document.querySelector<HTMLElement>("[data-recall]");
  const anchor = chat?.querySelector<HTMLElement>("[data-recall-anchor]");
  let thread = 0;
  let threadStart = 0;

  field.decorate = (ctx) => {
    if (!anchor || !thread || focus < 0) return;
    const box = canvas.getBoundingClientRect();
    const target = anchor.getBoundingClientRect();
    const [fx, fy] = field.point(focus);
    const tx = target.left - box.left;
    const ty = target.top - box.top + target.height / 2;
    const progress = field.still ? 1 : ease((performance.now() - threadStart) / 900);
    ctx.globalAlpha = 0.85 * thread;
    ctx.strokeStyle = field.palette.bright;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    const cx = (fx + tx) / 2;
    const steps = 24;
    for (let s = 1; s <= Math.round(steps * progress); s++) {
      const t = s / steps;
      const x = (1 - t) ** 2 * fx + 2 * (1 - t) * t * cx + t * t * tx;
      const y = (1 - t) ** 2 * fy + 2 * (1 - t) * t * Math.min(fy, ty) + t * t * ty;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
  };

  const recall = () => {
    if (focus >= 0) {
      field.pulse(focus, 1, 3);
      field.energy[focus] = 1;
    }
    thread = 1;
    threadStart = performance.now();
    chat?.setAttribute("data-state", "recalled");
  };

  if (field.still) {
    if (focus >= 0) field.energy[focus] = 1;
    thread = 1;
    field.draw();
    return;
  }

  chat?.setAttribute("data-state", "pending");
  window.setTimeout(recall, 700);

  let ambient = 0;
  field.onTick = (now) => {
    field.drift = Math.min(window.scrollY, 900) * 0.12;
    if (focus >= 0 && thread) field.energy[focus] = Math.max(field.energy[focus]!, 0.75);
    if (now > ambient) {
      ambient = now + 2400;
      field.pulse(Math.floor(Math.random() * field.nodes.length), 0.8, 2);
    }
  };

  const area = root.closest<HTMLElement>("[data-pointer-area]") ?? root;
  area.addEventListener("pointermove", (event) => {
    const box = canvas.getBoundingClientRect();
    field.pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
  });
  area.addEventListener("pointerleave", () => {
    field.pointer = null;
  });
  document.addEventListener("visibilitychange", () => !document.hidden && field.start());
  field.start();
}

function capture(root: HTMLElement): void {
  const canvas = root.querySelector("canvas")!;
  const field = new Field(canvas, captureGraph());
  field.fit = "contain";
  field.resize();
  const terminal = root.querySelector<HTMLElement>("[data-terminal]");
  const card = root.querySelector<HTMLElement>("[data-card]");
  const sessions = JSON.parse(root.dataset.sessions ?? "[]") as Array<{
    lines: Array<[string, string]>;
    memory: string;
    tag: string;
  }>;
  if (!terminal || !card || field.still || sessions.length === 0) {
    field.draw();
    return;
  }
  const lineTemplate = terminal.querySelector<HTMLElement>("[data-line]");
  const idle = terminal.querySelector<HTMLElement>("[data-idle]");
  const random = Math.random;
  let cycle = 0;
  const captured: number[] = [];
  const keep = 4;
  const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

  const run = async () => {
    if (!field.visible) {
      window.setTimeout(run, 600);
      return;
    }
    const session = sessions[cycle % sessions.length]!;
    cycle++;
    terminal.querySelectorAll("[data-line]").forEach((line) => line.remove());
    idle?.setAttribute("data-on", "false");
    card.setAttribute("data-state", "hidden");
    for (const [who, text] of session.lines) {
      const line =
        (lineTemplate?.cloneNode(true) as HTMLElement | undefined) ?? document.createElement("p");
      line.querySelector("[data-who]")!.textContent = who;
      const target = line.querySelector<HTMLElement>("[data-text]")!;
      target.textContent = "";
      terminal.insertBefore(line, idle ?? null);
      for (let c = 1; c <= text.length; c += 2) {
        target.textContent = text.slice(0, c + 1);
        await wait(28);
      }
      await wait(320);
    }
    idle?.setAttribute("data-on", "true");
    await wait(500);
    card.querySelector("[data-memory]")!.textContent = session.memory;
    card.querySelector("[data-tag]")!.textContent = session.tag;
    card.setAttribute("data-state", "shown");
    await wait(1300);
    const cluster = Math.floor(random() * 3);
    const anchor = field.nodes.find((node) => node.cluster === cluster)!;
    const node: MemoryNode = {
      x: anchor.x + (random() - 0.5) * 120,
      y: anchor.y + (random() - 0.5) * 100,
      r: 4.2,
      z: 1,
      cluster,
    };
    const box = canvas.getBoundingClientRect();
    const from = card.getBoundingClientRect();
    const tx = box.left + field.offsetX + node.x * field.scale - (from.left + from.width / 2);
    const ty = box.top + field.offsetY + node.y * field.scale - (from.top + from.height / 2);
    await card.animate(
      [
        { transform: "translate(0, 0) scale(1)", opacity: 1 },
        { transform: `translate(${tx}px, ${ty}px) scale(0.06)`, opacity: 0.2 },
      ],
      { duration: 900, easing: "cubic-bezier(0.65, 0, 0.35, 1)" }
    ).finished;
    card.setAttribute("data-state", "hidden");
    const index = field.addNode(node, 3, captured.length >= keep ? captured.shift() : undefined);
    captured.push(index);
    field.pulse(index, 1, 2);
    await wait(2600);
    run();
  };

  document.addEventListener("visibilitychange", () => !document.hidden && field.start());
  field.start();
  window.setTimeout(run, 400);
}

function dream(root: HTMLElement): void {
  const canvas = root.querySelector("canvas")!;
  const field = new Field(canvas, dreamGraph());
  const groups: Array<{ keep: number; merge: number[] }> = [];
  const used = new Set<number>();
  field.nodes.forEach((node, i) => {
    if (used.has(i) || groups.length >= 6 || i % 3 !== 0) return;
    const near = field.nodes
      .map((other, j) => ({
        j,
        d:
          other.cluster === node.cluster
            ? Math.hypot(other.x - node.x, other.y - node.y)
            : Infinity,
      }))
      .filter(({ j, d }) => j !== i && !used.has(j) && d < 110)
      .sort((a, b) => a.d - b.d)
      .slice(0, 2)
      .map(({ j }) => j);
    if (near.length < 2) return;
    used.add(i);
    near.forEach((j) => used.add(j));
    groups.push({ keep: i, merge: near });
  });
  const flagged = field.nodes
    .map((_, i) => i)
    .filter((i) => !used.has(i))
    .slice(0, 2);
  const target = new Map<number, number>();
  groups.forEach((group) => group.merge.forEach((j) => target.set(j, group.keep)));
  const legend = root.querySelectorAll<HTMLElement>("[data-legend]");
  const cycle = 12000;
  let phase = 1;

  const apply = (p: number) => {
    phase = p;
    const night = ease((p - 0.08) / 0.12);
    const merge = ease((p - 0.25) / 0.3);
    const fade = 1 - ease((p - 0.92) / 0.08);
    field.dim = 1 - 0.4 * night * fade;
    field.nodePosition = (i) => {
      const keep = target.get(i);
      if (keep === undefined || merge === 0) return null;
      const a = field.nodes[i]!;
      const b = field.nodes[keep]!;
      const m = merge * fade;
      return [a.x + (b.x - a.x) * m, a.y + (b.y - a.y) * m];
    };
    field.nodeAlpha = (i) => (target.has(i) ? 1 - merge * fade * 0.92 : 1);
    field.nodeScale = (i) => (groups.some((g) => g.keep === i) ? 1 + 0.9 * merge * fade : 1);
    legend.forEach((item, index) =>
      item.setAttribute("data-on", String(p > [0.55, 0.62, 0.7][index]! && fade > 0.5))
    );
  };

  field.decorate = (ctx) => {
    const glow = ease((phase - 0.55) / 0.1) * (1 - ease((phase - 0.92) / 0.08));
    if (glow <= 0) return;
    for (const group of groups) {
      const [x, y] = field.point(group.keep);
      ctx.globalAlpha = 0.22 * glow;
      ctx.fillStyle = field.palette.bright;
      ctx.beginPath();
      ctx.arc(x, y, 18, 0, Math.PI * 2);
      ctx.fill();
    }
    const flag = ease((phase - 0.62) / 0.08) * (1 - ease((phase - 0.92) / 0.08));
    ctx.strokeStyle = field.palette.warning;
    ctx.lineWidth = 1.5;
    for (const i of flagged) {
      const [x, y] = field.point(i);
      ctx.globalAlpha = flag * (0.6 + 0.4 * Math.sin(performance.now() / 260));
      ctx.beginPath();
      ctx.arc(x, y, 11, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.lineWidth = 1;
  };

  if (field.still) {
    apply(0.8);
    field.draw();
    return;
  }
  let start = performance.now();
  field.onTick = (now) => {
    if (now - start > cycle) start = now;
    apply((now - start) / cycle);
  };
  document.addEventListener("visibilitychange", () => !document.hidden && field.start());
  field.start();
}

const scenes: Record<string, (root: HTMLElement) => void> = { hero, capture, dream };

export function mount(root: HTMLElement): void {
  const scene = scenes[root.dataset.field ?? ""];
  if (!scene) return;
  root.setAttribute("data-live", "true");
  scene(root);
}
