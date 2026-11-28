import * as THREE from 'three';

/**
 * The galaxy (`app/src/components/learningPath/islandScene.ts`).
 *
 * A lesson is a star, a district is a constellation, and the road is the route between them. The
 * scene draws the sky, the stars under the markers, the constellation thread and the glowing jump
 * route; the planets themselves stay in the DOM so the stops remain buttons with labels, focus rings
 * and state colours.
 *
 * The camera is orthographic and nearly top-down (70°), so a star reads as a star rather than an
 * ellipse: the reference this replaces was an isometric city, and none of that geometry survives —
 * no slabs, no keels, no painted skyline, no sunset. What is left is space, and the purple.
 */

export const STAGE_ELEVATION = THREE.MathUtils.degToRad(70);
export const STAGE_SQUASH = Math.sin(STAGE_ELEVATION);

const STAGE_LIFT = Math.cos(STAGE_ELEVATION);
const CAMERA_DISTANCE = 2600;

/** Tint per region: the constellations are colour-coded, and the route runs through all of them. */
const REGION_LIGHT: Record<string, number> = {
  programming: 0xffcf5c,
  electronics: 0x59e0ff,
  robotics: 0xff7a9c,
  cad: 0xb98bff,
  mathematics: 0x8ef0a8,
};

export interface IslandArt {
  index: number;
  key: string;
  region: string;
  left: number;
  top: number;
  w: number;
  h: number;
  count: number;
  nodes: readonly { x: number; y: number }[];
}

export interface StageWorld {
  width: number;
  height: number;
  islands: readonly IslandArt[];
  /** Every platform, in world pixels, in curriculum order — the route runs through them. */
  points: readonly { x: number; y: number }[];
}

/** A small, exact PRNG: the sky is the same on every device. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A soft round glow, shared by the stars, the nebulae and the comets. */
function glowTexture(colour = '255,255,255'): THREE.Texture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) {
    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, `rgba(${colour},1)`);
    gradient.addColorStop(0.22, `rgba(${colour},0.72)`);
    gradient.addColorStop(0.55, `rgba(${colour},0.16)`);
    gradient.addColorStop(1, `rgba(${colour},0)`);
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** A cloud of gas: three offset lobes of the same noise, blurred into a soft mass. */
function nebulaTexture(colour: string): THREE.Texture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) {
    const random = seeded(colour.length * 7919 + size);
    for (let lobe = 0; lobe < 22; lobe += 1) {
      const x = size * (0.2 + random() * 0.6);
      const y = size * (0.2 + random() * 0.6);
      const radius = size * (0.1 + random() * 0.26);
      const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, `rgba(${colour},${0.1 + random() * 0.14})`);
      gradient.addColorStop(1, `rgba(${colour},0)`);
      context.fillStyle = gradient;
      context.fillRect(0, 0, size, size);
    }
    // A vignette so the cloud has an edge instead of a square.
    const mask = context.createRadialGradient(size / 2, size / 2, size * 0.2, size / 2, size / 2, size * 0.5);
    mask.addColorStop(0, 'rgba(0,0,0,0)');
    mask.addColorStop(1, 'rgba(0,0,0,0.9)');
    context.globalCompositeOperation = 'destination-out';
    context.fillStyle = mask;
    context.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Corner-cutting: rounds a polyline without ever folding back on itself. */
function smooth(points: readonly { x: number; y: number }[], passes: number): THREE.Vector3[] {
  let current = points.map((point) => new THREE.Vector3(point.x, -point.y, 0));
  for (let pass = 0; pass < passes; pass += 1) {
    if (current.length < 3) break;
    const next: THREE.Vector3[] = [current[0]];
    for (let index = 0; index < current.length - 1; index += 1) {
      const a = current[index];
      const b = current[index + 1];
      next.push(new THREE.Vector3(a.x * 0.75 + b.x * 0.25, a.y * 0.75 + b.y * 0.25, 0));
      next.push(new THREE.Vector3(a.x * 0.25 + b.x * 0.75, a.y * 0.25 + b.y * 0.75, 0));
    }
    next.push(current[current.length - 1]);
    current = next;
  }
  return current;
}

/**
 * The road between lessons.
 *
 * A single corner-cut curve through every stop read as one long spiral, so the route is built leg by
 * leg instead: each pair of stops is either a dead-straight run or a bow, and the bows alternate
 * sides. Straight, then a sweep one way, then a sweep the other — the line keeps changing character
 * along its length, the way a drawn map's road does.
 */
function routePath(points: readonly { x: number; y: number }[]): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const push = (x: number, y: number): void => {
    const last = out[out.length - 1];
    if (!last || Math.hypot(last.x - x, last.y - y) > 0.75) out.push(new THREE.Vector3(x, -y, 0));
  };
  for (let index = 0; index < points.length - 1; index += 1) {
    const a = points[index];
    const b = points[index + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    // Dense enough that the dashes below land on the arc, not on the samples.
    const steps = Math.max(10, Math.round(length / 14));
    // Every third leg runs straight; the rest bow, alternating sides, so no two legs repeat.
    const straight = index % 3 === 1;
    const bow = straight ? 0 : (index % 2 === 0 ? 1 : -1) * length * 0.18;
    const cx = (a.x + b.x) / 2 - (dy / length) * bow;
    const cy = (a.y + b.y) / 2 + (dx / length) * bow;
    for (let step = 0; step <= steps; step += 1) {
      const t = step / steps;
      const u = 1 - t;
      push(u * u * a.x + 2 * u * t * cx + t * t * b.x, u * u * a.y + 2 * u * t * cy + t * t * b.y);
    }
  }
  return out;
}

/**
 * A flat ribbon along a polyline, in the XY plane. The route is a line of light, and a 1-px WebGL
 * line cannot carry a glow, so it is built as geometry: a narrow core plus wider, fainter passes.
 *
 * `dash` breaks the strip into `[on, off]` lengths measured along the path, which turns a solid
 * stroke into a dashed one without changing its width or its glow.
 */
function ribbon(
  samples: readonly THREE.Vector3[],
  half0: number,
  half1: number,
  z: number,
  colour: number,
  opacity: number,
  additive = true,
  dash?: readonly [number, number]
): THREE.Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const travelled: number[] = [0];
  for (let index = 1; index < samples.length; index += 1) {
    travelled.push(travelled[index - 1] + samples[index].distanceTo(samples[index - 1]));
  }
  for (let index = 0; index < samples.length; index += 1) {
    const previous = samples[Math.max(0, index - 1)];
    const next = samples[Math.min(samples.length - 1, index + 1)];
    const dx = next.x - previous.x;
    const dy = next.y - previous.y;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    const point = samples[index];
    positions.push(point.x + nx * half0, point.y + ny * half0, z);
    positions.push(point.x + nx * half1, point.y + ny * half1, z);
    const drawing = !dash || travelled[index - 1] % (dash[0] + dash[1]) < dash[0];
    if (index > 0 && drawing) {
      const base = (index - 1) * 2;
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      color: colour,
      transparent: true,
      opacity,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      side: THREE.DoubleSide,
    })
  );
}

export class IslandScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 12000);
  private readonly root = new THREE.Group();
  private readonly world: StageWorld;
  private readonly vector = new THREE.Vector3();
  private readonly stars: THREE.Points[] = [];
  private readonly nebulae: THREE.Sprite[] = [];
  private readonly comets: { mesh: THREE.Sprite; speed: number; offset: number }[] = [];
  /** Ribbon widths are authored for a 1440 px world and scale down with it. */
  private readonly light: number = 1;
  private frame = 0;
  private width = 1;
  private height = 1;
  private pageY = 0;

  /**
   * `mode = 'route'` builds only the road (and its travellers): the same routePath, the same dash
   * tuples, the same widths and colours, on a transparent canvas. The page stacks that canvas above
   * the painted plate so the artwork can sit at full opacity *behind* the route, which one canvas
   * could never do — the city and the road shared a single surface.
   */
  constructor(canvas: HTMLCanvasElement, world: StageWorld, mode: 'full' | 'route' = 'full') {
    this.world = world;
    this.light = Math.min(1, Math.max(0.3, world.width / 1440));
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;

    this.root.scale.y = 1 / STAGE_SQUASH;
    this.scene.add(this.root);

    if (mode === 'full') {
      this.buildSky();
      this.buildCore();
      this.buildSectors();
    }
    this.buildRoute();
    this.buildComets();

    this.resize(canvas.clientWidth || 1, canvas.clientHeight || 1);
    this.setScroll(0);
  }

  /** The sky: two parallax fields of stars and three clouds of gas behind them. */
  private buildSky(): void {
    const field = (count: number, seed: number, depth: number, size: number, opacity: number): void => {
      const random = seeded(seed);
      const positions = new Float32Array(count * 3);
      const colours = new Float32Array(count * 3);
      const colour = new THREE.Color();
      for (let index = 0; index < count; index += 1) {
        positions[index * 3] = (random() - 0.5) * this.world.width * 2.1;
        positions[index * 3 + 1] = -(random() - 0.5) * this.world.height * 2.4;
        positions[index * 3 + 2] = depth - random() * 260;
        const roll = random();
        if (roll < 0.18) colour.setRGB(0.66, 0.86, 1.2);
        else if (roll < 0.34) colour.setRGB(1.2, 0.72, 1.05);
        else if (roll < 0.46) colour.setRGB(1.16, 0.96, 0.66);
        else colour.setRGB(0.94, 0.94, 1.1);
        colours[index * 3] = colour.r;
        colours[index * 3 + 1] = colour.g;
        colours[index * 3 + 2] = colour.b;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));
      const points = new THREE.Points(
        geometry,
        new THREE.PointsMaterial({
          size,
          map: glowTexture(),
          vertexColors: true,
          transparent: true,
          opacity,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          sizeAttenuation: false,
        })
      );
      this.stars.push(points);
      this.root.add(points);
    };

    field(900, 17, -520, 2.1, 0.85);
    field(420, 41, -360, 3.4, 0.7);

    // The galaxy's own light: three clouds, one per colour of the palette, behind everything.
    const clouds: [string, number, number, number][] = [
      ['120,64,255', 0.12, 0.3, 0.4],
      ['255,64,180', 0.14, 0.62, 0.58],
      ['64,180,255', 0.12, 0.78, 0.2],
    ];
    // The galactic core: one broad, faint mass in the middle of the map so the space between the
    // constellations is lit gas rather than an empty black band.
    const core = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: nebulaTexture('168,110,255'),
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    core.scale.set(this.world.width * 0.9, this.world.height * 0.75, 1);
    core.position.set(this.world.width * 0.5, -this.world.height * 0.52, -640);
    this.root.add(core);

    for (const [colour, opacity, x, y] of clouds) {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: nebulaTexture(colour),
          transparent: true,
          opacity,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      sprite.scale.set(this.world.width * 0.95, this.world.height * 1.15, 1);
      sprite.position.set(this.world.width * x, -this.world.height * y, -700);
      this.nebulae.push(sprite);
      this.root.add(sprite);
    }
  }

  /** One halo per constellation: a district reads as a cluster of stars with its own colour. */
  /**
   * The nucleus: the centre the arm spirals around.
   *
   * Four additive layers of the same ramp the route uses — 0x7a3cff at the outside, then 0xb03cff,
   * 0xf07bff, and a pale magenta heart — so it reads as the arm's anchor rather than as a second
   * focal object. It is drawn at negative z, behind every stop, and no layer is opaque: the
   * innermost planets are always painted on top of it.
   */
  private buildCore(): void {
    const glow = glowTexture();
    const cx = this.world.width / 2;
    const cy = -this.world.height * 0.585;
    const layers: [number, number, number][] = [
      [460, 0x7a3cff, 0.09],
      [300, 0xb03cff, 0.15],
      [180, 0xf07bff, 0.26],
      [104, 0xffd6f4, 0.38],
      [58, 0xfff0fb, 0.48],
    ];
    layers.forEach(([size, tint, opacity], index) => {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glow,
          color: tint,
          transparent: true,
          opacity,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      sprite.scale.set(size, size * 0.82, 1);
      sprite.position.set(cx, cy, -260 + index * 22);
      this.root.add(sprite);
    });
  }

  private buildSectors(): void {
    const glow = glowTexture();
    // Each constellation gets its own arm weight and star density. Both are drawn *along* the stops,
    // so they change how a stretch reads without moving a single stop: even spacing is untouched.
    const weight = [12, 18, 25, 16];
    const density = [2, 4, 6, 3];
    for (const island of this.world.islands) {
      const tint = new THREE.Color(REGION_LIGHT[island.region] ?? 0x9f7bff);
      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glow,
          color: tint,
          transparent: true,
          opacity: 0.12,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      halo.scale.set(island.w * 1.7, Math.max(220, island.h) * 1.7, 1);
      halo.position.set(island.left + island.w / 2, -(island.top + island.h / 2), -220);
      this.root.add(halo);

      // The constellation's own thread: the stops joined in order, thinner than the main route.
      const local = island.nodes.map((node) => ({
        x: island.left + node.x,
        y: island.top + node.y,
      }));
      if (local.length > 1) {
        const path = smooth(local, 3);
        // A soft band of the same width as its neighbours gives every stretch — the exit included —
        // the same presence as the inbound sweep.
        const band = weight[island.index % weight.length] ?? 16;
        // The thread through a constellation is dashed on the same rhythm as the main road, so the
        // two never stack into one continuous solid stroke.
        const dash: [number, number] = [44 * this.light, 18 * this.light];
        // A wide, soft spine along the stretch itself. The bounding-box sprite above is only a
        // background wash; a glow that follows the stops is what gives the exit stroke the same
        // presence as the inbound sweep.
        this.root.add(ribbon(path, -16 * this.light, 16 * this.light, 35, tint.getHex(), 0.05));
        this.root.add(ribbon(path, -band * 0.8 * this.light, band * 0.8 * this.light, 36, tint.getHex(), 0.1, true, dash));
        this.root.add(ribbon(path, -3 * this.light, 3 * this.light, 37, tint.getHex(), 0.45, true, dash));
      }

      // Speckle around this stretch's own stars: density and tint vary by constellation, so the
      // arm's texture changes as the eye travels it.
      const perNode = density[island.index % density.length] ?? 3;
      const random = seeded(700 + island.index * 41);
      const positions = new Float32Array(island.nodes.length * perNode * 3);
      for (let node = 0; node < island.nodes.length; node += 1) {
        const point = local[node];
        for (let speck = 0; speck < perNode; speck += 1) {
          const index = (node * perNode + speck) * 3;
          positions[index] = point.x + (random() - 0.5) * 78;
          positions[index + 1] = -point.y + (random() - 0.5) * 62;
          positions[index + 2] = 24 + random() * 20;
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const speckles = new THREE.Points(
        geometry,
        new THREE.PointsMaterial({
          map: glow,
          color: tint,
          size: 2.6,
          transparent: true,
          opacity: 0.5,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          sizeAttenuation: false,
        })
      );
      this.root.add(speckles);
    }
  }

  /** The jump route through every stop, and a planet under each one. */
  private buildRoute(): void {
    if (this.world.points.length > 1) {
      const samples = routePath(this.world.points);
      // Dashed, with the gaps tied to the ribbon's own scale so the rhythm survives every viewport.
      const dash: [number, number] = [44 * this.light, 18 * this.light];
      // Above the planets' halos: the route is the spine of the map and has to be readable along its
      // whole length, not only where it crosses empty space between two constellations.
      this.root.add(ribbon(samples, -8 * this.light, 8 * this.light, 34, 0x6a22d0, 0.2, true, dash));
      this.root.add(ribbon(samples, -2.8 * this.light, 2.8 * this.light, 36, 0xc02ce0, 0.42, true, dash));
      // Violet-magenta, not white: the core is the brightest line on the map, and a white core read
      // as dropped-in UI rather than as light travelling through the same nebula as everything else.
      // Normal blending, not additive: three additive layers of violet and magenta were summing to
      // white. The core has to stay the warm magenta the palette calls for, with the additive halo
      // behind it doing the glowing.
      this.root.add(ribbon(samples, -1.15 * this.light, 1.15 * this.light, 38, 0xff6ade, 0.98, false, dash));
    }

    // The planets themselves live in the DOM: a marker is the body, its CSS ring is the orbit, and
    // a hidden WebGL sphere under it only ever showed as a wasted draw call. The scene keeps the
    // light that a DOM element cannot: the constellation thread and the route.
  }

  /** A few travellers running the route, so the map feels alive. */
  private buildComets(): void {
    const glow = glowTexture();
    const random = seeded(97);
    for (let index = 0; index < 5; index += 1) {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glow,
          color: index % 2 === 0 ? 0xffd9ff : 0x9fe8ff,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      sprite.scale.set(26, 26, 1);
      this.comets.push({ mesh: sprite, speed: 0.018 + random() * 0.03, offset: random() });
      this.root.add(sprite);
    }
  }

  private cameraPageY(): number {
    return this.pageY + this.height / 2;
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    this.renderer.setSize(this.width, this.height, false);
    this.camera.left = -this.width / 2;
    this.camera.right = this.width / 2;
    this.camera.top = this.height / 2;
    this.camera.bottom = -this.height / 2;
    this.camera.updateProjectionMatrix();
    this.setScroll(this.pageY);
  }

  setScroll(pageY: number): void {
    this.pageY = pageY;
    const targetY = -this.cameraPageY() / STAGE_SQUASH;
    const camX = this.world.width / 2;
    this.camera.position.set(
      camX,
      targetY - CAMERA_DISTANCE * STAGE_LIFT,
      CAMERA_DISTANCE * Math.sin(STAGE_ELEVATION)
    );
    this.camera.lookAt(camX, targetY, 0);
    this.camera.updateMatrixWorld();
    this.render();
  }

  /** Where a world point lands on screen, in CSS pixels relative to the canvas. */
  project(x: number, pageY: number, height = 0): { x: number; y: number } {
    this.vector.set(x, -pageY / STAGE_SQUASH, height).project(this.camera);
    return {
      x: ((this.vector.x + 1) / 2) * this.width,
      y: ((1 - this.vector.y) / 2) * this.height,
    };
  }

  private render(): void {
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
  }

  start(): void {
    const tick = (now: number) => {
      this.frame = requestAnimationFrame(tick);
      const time = now / 1000;
      // The far field turns, very slowly: parallax without a camera move.
      for (let index = 0; index < this.stars.length; index += 1) {
        this.stars[index].rotation.z = time * (index === 0 ? 0.004 : 0.009);
      }
      for (let index = 0; index < this.nebulae.length; index += 1) {
        this.nebulae[index].material.opacity =
          (index === 0 ? 0.34 : index === 1 ? 0.3 : 0.22) * (0.86 + Math.sin(time * 0.25 + index) * 0.14);
      }
      const span = Math.max(1, this.world.points.length - 1);
      for (const comet of this.comets) {
        const travel = ((time * comet.speed + comet.offset) % 1) * span;
        const index = Math.min(span - 1, Math.floor(travel));
        const blend = travel - index;
        const a = this.world.points[index];
        const b = this.world.points[index + 1] ?? a;
        comet.mesh.position.set(
          a.x + (b.x - a.x) * blend,
          -(a.y + (b.y - a.y) * blend),
          30
        );
      }
      this.render();
    };
    this.frame = requestAnimationFrame(tick);
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
      else material?.dispose();
    });
    this.renderer.dispose();
  }
}
