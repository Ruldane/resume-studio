/**
 * Ambient scenes behind the top bar and the left rail: a few low-poly things that drift by (a paper plane, birds, a
 * van, hot-air balloons, falling resume pages). Decorative only: no pointer events, hidden from assistive tech, one
 * still frame when the user asks for reduced motion. Loaded on demand so three.js stays out of the first bundle.
 */
import {
  AmbientLight,
  DirectionalLight,
  type Group,
  type Material,
  type Mesh,
  OrthographicCamera,
  Scene,
  WebGLRenderer,
} from 'three';
import { type Crossing, type CrossingRule, startCrossing, stepCrossing, travelling } from './crossing';
import {
  balloon,
  bird,
  createMaterials,
  type Materials,
  type Palette,
  paperPlane,
  sheet,
  van,
} from './models';

export type AmbientKind = 'bar' | 'rail';

interface Actor {
  group: Group;
  crossing: Crossing;
  rule: CrossingRule;
  /** Path length for this scene size. */
  length: (w: number, h: number) => number;
  /** Places the actor along its path (0..length) at time t. */
  place: (at: number, t: number, w: number, h: number) => void;
}

/** The time a still frame shows: every actor is on screen. */
const STILL_T = 7;

function barActors(m: Materials, random: () => number): Actor[] {
  const plane = paperPlane(m);
  const birds = [bird(m, 'ink'), bird(m, 'copper')];
  const truck = van(m);
  return [
    {
      group: plane.group,
      rule: { speed: [55, 75], wait: [5, 11] },
      crossing: startCrossing({ speed: [55, 75], wait: [0, 0] }, random, 1),
      length: (w) => w + 80,
      place(at, t, _w, h) {
        plane.group.position.set(at - 40, h * 0.5 + Math.sin(t * 1.4) * 9, 0);
        plane.group.rotation.set(0.55 + Math.sin(t * 1.4 + 0.6) * 0.35, 0, Math.cos(t * 1.4) * 0.18);
        plane.group.scale.setScalar(1.5);
      },
    },
    ...birds.map((b, i) => ({
      group: b.group,
      rule: { speed: [32, 46], wait: [4, 12] } as CrossingRule,
      crossing: startCrossing({ speed: [32, 46], wait: [0, 0] }, random, 3 + i * 1.6),
      length: (w: number) => w + 60,
      place(at: number, t: number, w: number, h: number) {
        // Right to left, so the bird faces -x.
        b.group.position.set(w + 30 - at - i * 26, h * (0.3 + i * 0.32) + Math.sin(t * 2 + i) * 4, 5);
        b.group.rotation.set(0.45, Math.PI, 0);
        b.group.scale.setScalar(1.25 - i * 0.15);
        b.flap(t * (9 + i * 2));
      },
    })),
    {
      group: truck.group,
      rule: { speed: [40, 55], wait: [14, 28] },
      crossing: startCrossing({ speed: [40, 55], wait: [0, 0] }, random, 9),
      length: (w) => w + 70,
      place(at, t) {
        truck.group.position.set(at - 35, 3 + Math.abs(Math.sin(t * 9)) * 0.6, -5);
        truck.group.rotation.set(0.25, -0.35, 0);
        truck.group.scale.setScalar(1.05);
        truck.roll(at);
      },
    },
  ];
}

function railActors(m: Materials, random: () => number): Actor[] {
  const balloons = [balloon(m, 'accent'), balloon(m, 'copper')];
  const pages = [sheet(m), sheet(m), sheet(m)];
  const swallow = bird(m, 'ink');
  return [
    ...balloons.map((b, i) => ({
      group: b.group,
      rule: { speed: [10, 16], wait: [3, 9] } as CrossingRule,
      crossing: startCrossing({ speed: [10, 16], wait: [0, 0] }, random, i * 14),
      length: (_w: number, h: number) => h + 80,
      place(at: number, t: number, w: number) {
        const x = w * (i === 0 ? 0.32 : 0.7) + Math.sin(t * 0.5 + i * 2) * 7;
        b.group.position.set(x, at - 40, -10);
        b.group.rotation.set(0.15, t * 0.25 + i, Math.sin(t * 0.7 + i) * 0.08);
        b.group.scale.setScalar(i === 0 ? 1.2 : 0.95);
      },
    })),
    ...pages.map((p, i) => ({
      group: p.group,
      rule: { speed: [16, 26], wait: [2, 10] } as CrossingRule,
      crossing: startCrossing({ speed: [16, 26], wait: [0, 0] }, random, 2 + i * 6),
      length: (_w: number, h: number) => h + 60,
      place(at: number, t: number, w: number, h: number) {
        const x = w * (0.25 + 0.25 * i) + Math.sin(t * 0.9 + i * 1.7) * 12;
        p.group.position.set(x, h + 30 - at, 0);
        p.group.rotation.set(Math.sin(t * 0.8 + i) * 0.9, t * (0.6 + i * 0.2), Math.sin(t * 0.6 + i) * 0.5);
        p.group.scale.setScalar(1.2);
      },
    })),
    {
      group: swallow.group,
      rule: { speed: [28, 38], wait: [8, 18] },
      crossing: startCrossing({ speed: [28, 38], wait: [0, 0] }, random, 6),
      length: (w) => w + 50,
      place(at, t, _w, h) {
        swallow.group.position.set(at - 25, h * 0.55 + Math.sin(t * 2.2) * 10, 5);
        swallow.group.rotation.set(0.45, 0, Math.sin(t * 2.2) * 0.2);
        swallow.group.scale.setScalar(1);
        swallow.flap(t * 10);
      },
    },
  ];
}

export interface AmbientHandle {
  resize(width: number, height: number): void;
  recolor(p: Palette): void;
  /** Animate (true) or hold a still frame (false). */
  setMotion(on: boolean): void;
  dispose(): void;
}

export function createAmbient(
  canvas: HTMLCanvasElement,
  kind: AmbientKind,
  palette: Palette,
  random: () => number = Math.random,
): AmbientHandle {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new Scene();
  scene.add(new AmbientLight(0xffffff, 1.6));
  const sun = new DirectionalLight(0xffffff, 1.8);
  sun.position.set(-0.6, 1, 1.2);
  scene.add(sun);
  const camera = new OrthographicCamera(0, 1, 1, 0, -200, 200);
  const mats = createMaterials(palette);
  const actors = kind === 'bar' ? barActors(mats.m, random) : railActors(mats.m, random);
  for (const a of actors) scene.add(a.group);

  let w = 1;
  let h = 1;
  let t = 0;
  let frame = 0;
  let last = 0;
  let moving = false;

  function pose(dt: number) {
    for (const a of actors) {
      if (dt > 0) stepCrossing(a.crossing, dt, a.length(w, h), a.rule, random);
      a.group.visible = travelling(a.crossing);
      a.place(a.crossing.at, t, w, h);
    }
  }

  function still() {
    // Every actor somewhere along its path, so the still frame is not empty.
    t = STILL_T;
    actors.forEach((a, i) => {
      a.crossing.wait = 0;
      a.crossing.at = a.length(w, h) * (0.2 + ((i * 0.37) % 0.65));
    });
    pose(0);
    renderer.render(scene, camera);
  }

  function tick(now: number) {
    const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
    last = now;
    t += dt;
    pose(dt);
    renderer.render(scene, camera);
    frame = requestAnimationFrame(tick);
  }

  return {
    resize(width, height) {
      w = Math.max(1, width);
      h = Math.max(1, height);
      renderer.setSize(w, h, false);
      camera.right = w;
      camera.top = h;
      camera.updateProjectionMatrix();
      if (!moving) still();
    },
    recolor(p) {
      mats.recolor(p);
      if (!moving) renderer.render(scene, camera);
    },
    setMotion(on) {
      if (on === moving) return;
      moving = on;
      cancelAnimationFrame(frame);
      if (on) {
        last = 0;
        frame = requestAnimationFrame(tick);
      } else still();
    },
    dispose() {
      cancelAnimationFrame(frame);
      moving = false;
      scene.traverse((o) => {
        const mesh = o as Mesh;
        mesh.geometry?.dispose();
      });
      for (const mat of Object.values(mats.m) as Material[]) mat.dispose();
      renderer.dispose();
    },
  };
}
