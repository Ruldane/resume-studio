/**
 * Small low-poly models for the ambient scenes, in pixel units (the camera maps one unit to one CSS pixel). Each
 * builder returns its group and the parts that move; colours come from the theme palette and can be changed later.
 */
import {
  BoxGeometry,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshLambertMaterial,
  SphereGeometry,
} from 'three';

export interface Palette {
  accent: string;
  copper: string;
  ink: string;
  soft: string;
  line: string;
}

export type Role = keyof Palette;

/** One material per palette role, shared by every model so a theme change is one pass. */
export function createMaterials(p: Palette) {
  const make = (c: string) => new MeshLambertMaterial({ color: c, flatShading: true, side: DoubleSide });
  const m = {
    accent: make(p.accent),
    copper: make(p.copper),
    ink: make(p.ink),
    soft: make(p.soft),
    line: make(p.line),
  };
  return {
    m,
    recolor(next: Palette) {
      for (const k of Object.keys(m) as Role[]) m[k].color.set(next[k]);
    },
  };
}
export type Materials = ReturnType<typeof createMaterials>['m'];

function triangles(points: number[]) {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(points, 3));
  g.computeVertexNormals();
  return g;
}

/** A folded paper dart: two wings and a keel, nose along +x. */
export function paperPlane(m: Materials) {
  const group = new Group();
  const wings = triangles([
    // left wing
    13, 0, 0, -9, 1, 0, -11, 0, -10,
    // right wing
    13, 0, 0, -11, 0, 10, -9, 1, 0,
  ]);
  const keel = triangles([13, 0, 0, -9, 1, 0, -10, -5, 0]);
  group.add(new Mesh(wings, m.soft), new Mesh(keel, m.accent));
  return { group };
}

/** A bird seen from the side: body, beak and two wings that flap. */
export function bird(m: Materials, role: Role = 'ink') {
  const group = new Group();
  const body = new Mesh(new SphereGeometry(4, 6, 4), m[role]);
  body.scale.set(1.6, 0.9, 0.9);
  const beak = new Mesh(new ConeGeometry(1.4, 3.5, 4), m.copper);
  beak.rotation.z = -Math.PI / 2;
  beak.position.x = 7.5;
  const left = new Mesh(triangles([-3, 0, 0, 3, 0, 0, -1, 0, 9]), m[role]);
  const right = new Mesh(triangles([-3, 0, 0, 3, 0, 0, -1, 0, -9]), m[role]);
  group.add(body, beak, left, right);
  return {
    group,
    /** Both wing tips rise and fall together. */
    flap(phase: number) {
      const a = Math.sin(phase) * 0.9;
      left.rotation.x = -a;
      right.rotation.x = a;
    },
  };
}

/** A little delivery van with spinning wheels, facing +x. */
export function van(m: Materials) {
  const group = new Group();
  const body = new Mesh(new BoxGeometry(22, 9, 9), m.accent);
  body.position.set(-2, 6.5, 0);
  const cabin = new Mesh(new BoxGeometry(8, 7, 8.6), m.soft);
  cabin.position.set(11, 5.5, 0);
  const windowPane = new Mesh(new BoxGeometry(1, 3.5, 7), m.ink);
  windowPane.position.set(15, 6.8, 0);
  const wheels: Mesh[] = [];
  for (const x of [-8, 10]) {
    const w = new Mesh(new CylinderGeometry(2.8, 2.8, 10, 8), m.ink);
    w.rotation.x = Math.PI / 2;
    w.position.set(x, 2.4, 0);
    wheels.push(w);
  }
  group.add(body, cabin, windowPane, ...wheels);
  return {
    group,
    roll(distance: number) {
      for (const w of wheels) w.rotation.y = -distance / 2.8;
    },
  };
}

/** A hot-air balloon: faceted envelope, a neck and a basket. */
export function balloon(m: Materials, role: Role = 'accent') {
  const group = new Group();
  const envelope = new Mesh(new SphereGeometry(10, 8, 6), m[role]);
  envelope.scale.y = 1.15;
  envelope.position.y = 14;
  const neck = new Mesh(new ConeGeometry(5, 6, 8), m[role]);
  neck.rotation.z = Math.PI;
  neck.position.y = 3;
  const basket = new Mesh(new BoxGeometry(4.5, 3.5, 4.5), m.copper);
  basket.position.y = -3.5;
  group.add(envelope, neck, basket);
  return { group };
}

/** A resume page: a sheet with a few lines of "text". */
export function sheet(m: Materials) {
  const group = new Group();
  const page = new Mesh(new BoxGeometry(11, 14, 0.4), m.soft);
  group.add(page);
  for (const [i, w] of [8, 6, 7, 4.5].entries()) {
    const line = new Mesh(new BoxGeometry(w, 0.9, 0.5), m.line);
    line.position.set(-(8 - w) / 2, 4 - i * 2.6, 0.3);
    group.add(line);
  }
  return { group };
}
