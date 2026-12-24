/**
 * 3D-сцена плана Lokmaco.
 *
 * Живёт вне React: three пересоздавать на каждый рендер нельзя. Компонент
 * только передаёт настройки (`setOptions`) и слушает колбэки.
 *
 * Оси: x плана → x, y плана → z, высота → y. Единица — сантиметр.
 */
import type * as T3 from 'three';
import {
  absBox, chairsOf, floorOfRoom, heightOf, hostBox, itemFloor, labelOf, subFloor, subtract, wallsOfFloor,
  type PlanData, type PlanItem, type PlanRoom, type PlanSub, type Rect,
} from '@/lib/equipment/plan-data';

type Three = typeof import('three');
type OrbitControlsT = typeof import('three/examples/jsm/controls/OrbitControls.js').OrbitControls;
type CSS2DRendererT = typeof import('three/examples/jsm/renderers/CSS2DRenderer.js').CSS2DRenderer;
type CSS2DObjectT = typeof import('three/examples/jsm/renderers/CSS2DRenderer.js').CSS2DObject;

export type Floor = '1' | 'b';
export type FloorMode = Floor | 'both';
export type WallMode = 'cut' | 'full' | 'none';
export type ColorMode = 'normal' | 'opis';
export type OpisState = 'priced' | 'noprice';

export type Options = {
  floor: FloorMode;
  walls: WallMode;
  labels: boolean;
  color: ColorMode;
  /** Метка (в нижнем регистре) → есть ли у строк описи цена. Нет в карте — нет в описи. */
  opis: Map<string, OpisState>;
};

export type Picked = {
  label: string; name: string; size: string; where: string; note: string;
  kind: 'item' | 'sub' | 'room'; floor: Floor;
};
export type Stats = { priced: number; noprice: number; none: number };
export type Hover = { label: string; name: string; x: number; y: number } | null;

export const HI = '#ffe600';

/** Метки пишут то кириллицей («С19»), то латиницей («C19») — сравниваем без разницы. */
const LOOKALIKE: Record<string, string> = { а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x' };
export function normLabel(label: string): string {
  return label.trim().toLowerCase().replace(/[авекмнорстух]/g, (ch) => LOOKALIKE[ch]);
}
export const OPIS_COLORS = { priced: '#34c759', noprice: '#ff9f0a', none: '#ff3b30' } as const;
const WALL_H: Record<WallMode, number> = { cut: 120, full: 290, none: 0 };
/** Подвал в режиме «оба этажа» — на столько ниже первого этажа. */
const BASEMENT_DROP = 1100;
/** Комнаты с плиткой; остальные — паркет. */
/** Основной зал и общий зал — светлая плитка (видно на фото), паркет — VIP и подвал. */
const TILED = new Set(['G', 'H', 'S', 'K', 'B', 'M', 'T', 'X', 'C', 'Q', 'N', 'O', 'L', 'D', 'Y', 'J', 'A', 'E', 'R']);

type Palette = {
  dark: boolean; bg: string; floor: string; tile: string; wood: string; street: string;
  wallBody: string; wallCap: string; edge: string;
  eq: string; steel: string; cold: string; table: string; soft: string; sub: string; text: string;
};

export function palette(): Palette {
  const attr = document.documentElement.getAttribute('data-theme');
  const dark = attr === 'dark' || (!attr && matchMedia('(prefers-color-scheme: dark)').matches);
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim() || (dark ? '#1c1c1e' : '#ffffff');
  return dark
    ? { dark, bg, floor: '#2a2a28', tile: '#3a3b3c', wood: '#4a3a2c', street: '#26302a', wallBody: '#58585a', wallCap: '#e6e6e2', edge: '#000000', eq: '#5a5a57', steel: '#7d8287', cold: '#456070', table: '#8a6a4a', soft: '#6c5650', sub: '#9a9a96', text: '#f5f5f7' }
    : { dark, bg, floor: '#d8d8d4', tile: '#e4e2dd', wood: '#cfb48f', street: '#cbd5c5', wallBody: '#f4f2ee', wallCap: '#2b2b2b', edge: '#000000', eq: '#ffffff', steel: '#c4c9ce', cold: '#cfe3f1', table: '#c49a6c', soft: '#b9a69c', sub: '#f1ede4', text: '#111111' };
}

type Entry = {
  label: string; meshes: T3.Mesh[]; tag?: HTMLElement; center: T3.Vector3; size: number; meta: Picked;
};
type Tag = { obj: T3.Object3D; el: HTMLElement; small: boolean; world: T3.Vector3; room?: boolean };

export class Engine {
  private T: Three;
  private CSS2DObject: CSS2DObjectT;
  private scene: T3.Scene;
  private camera: T3.PerspectiveCamera;
  private renderer: T3.WebGLRenderer;
  private labelsR: InstanceType<CSS2DRendererT>;
  private controls: InstanceType<OrbitControlsT>;
  private sun: T3.DirectionalLight;
  private root: T3.Group;
  private cur!: T3.Group;
  private curOffset = { x: 0, y: 0, z: 0 };
  private raf = 0;
  private ro: ResizeObserver;
  private clock: T3.Clock;
  private pal: Palette = palette();
  private opts: Options = { floor: '1', walls: 'cut', labels: true, color: 'normal', opis: new Map() };
  private entries = new Map<string, Entry>();
  private tags: Tag[] = [];
  private selected: string | null = null;
  private fly: { from: T3.Vector3; to: T3.Vector3; camFrom: T3.Vector3; camTo: T3.Vector3; t: number } | null = null;
  private edgeMat: T3.LineBasicMaterial;
  private tex: { tile?: T3.CanvasTexture; wood?: T3.CanvasTexture } = {};
  private down: { x: number; y: number } | null = null;
  private activePointer: number | null = null;
  private hoverAt: { x: number; y: number } | null = null;
  private lastHover: string | null = null;
  private basementShift: { x: number; z: number };
  private bounds = { x0: 0, z0: 0, x1: 1, z1: 1 };
  private tmp: T3.Vector3;
  private walk = { on: false, yaw: 0, pitch: 0, keys: new Set<string>(), eyeY: 160, last: null as { x: number; y: number } | null, saved: null as null | { pos: T3.Vector3; target: T3.Vector3 }, walls: null as WallMode | null };
  private stats: Stats = { priced: 0, noprice: 0, none: 0 };
  private frameNo = 0;
  /** Стены в мировых координатах (x, z) — для столкновений в прогулке. */
  private wallRects: { x0: number; z0: number; x1: number; z1: number; y: number }[] = [];
  private wallMeshes: T3.Mesh[] = [];
  private ray!: T3.Raycaster;

  constructor(
    deps: { THREE: Three; OrbitControls: OrbitControlsT; CSS2DRenderer: CSS2DRendererT; CSS2DObject: CSS2DObjectT },
    private host: HTMLDivElement,
    private data: PlanData,
    private cb: {
      onPick: (p: Picked | null) => void;
      onHover: (h: Hover) => void;
      onStats: (s: Stats) => void;
      onWalkEnd: () => void;
    },
  ) {
    const T = (this.T = deps.THREE);
    this.CSS2DObject = deps.CSS2DObject;
    this.tmp = new T.Vector3();
    this.ray = new T.Raycaster();
    this.clock = new T.Clock();
    const { clientWidth: w, clientHeight: h } = host;

    this.scene = new T.Scene();
    this.camera = new T.PerspectiveCamera(45, w / h, 5, 100000);
    this.camera.rotation.order = 'YXZ';
    this.renderer = new T.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = T.PCFSoftShadowMap;
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    host.appendChild(this.renderer.domElement);

    this.labelsR = new deps.CSS2DRenderer();
    this.labelsR.setSize(w, h);
    // Свой слой со z-index: подписи не вылезают поверх карточки и кнопок.
    Object.assign(this.labelsR.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '1', overflow: 'hidden' });
    host.appendChild(this.labelsR.domElement);

    this.controls = new deps.OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.2;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.05;
    this.controls.screenSpacePanning = false;

    this.scene.add(new T.HemisphereLight(0xffffff, 0x8a8a8a, 1.6));
    this.sun = new T.DirectionalLight(0xffffff, 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 2;
    this.scene.add(this.sun, this.sun.target);

    this.edgeMat = new T.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22 });

    this.root = new T.Group();
    this.scene.add(this.root);

    // Подвал в режиме «оба этажа» — лестница под лестницей.
    const a = data.items.find((i) => i.n === 140), b = data.items.find((i) => i.n === 166);
    if (a && b) {
      const A = absBox(data, a), B = absBox(data, b);
      this.basementShift = { x: A.x + A.w / 2 - (B.x + B.w / 2), z: A.y + A.h / 2 - (B.y + B.h / 2) };
    } else this.basementShift = { x: 0, z: 0 };

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointerup', this.onUp);
    // ⚠️ Залипание вращения: если отпускание кнопки не дошло до сцены (за
    // краем окна, над карточкой), OrbitControls крутил камеру за мышью без
    // нажатия. Движение без кнопок означает, что кнопку уже отпустили.
    el.addEventListener('pointermove', this.onMove, { capture: true });
    el.addEventListener('pointerleave', this.onLeave);
    window.addEventListener('pointerup', this.endGesture);
    window.addEventListener('blur', this.endGesture);
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKey);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);

    const loop = () => { this.raf = requestAnimationFrame(loop); this.tick(); };
    loop();
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('pointerup', this.endGesture);
    window.removeEventListener('blur', this.endGesture);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKey);
    this.ro.disconnect();
    this.clear();
    this.tex.tile?.dispose(); this.tex.wood?.dispose();
    this.edgeMat.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelsR.domElement.remove();
  }

  /* ================= настройки ================= */

  setOptions(o: Partial<Options>, refit = false) {
    const floorChanged = o.floor !== undefined && o.floor !== this.opts.floor;
    this.opts = { ...this.opts, ...o };
    const sel = this.selected;
    this.build();
    if (sel && this.entries.has(sel)) this.select(sel, false); else if (sel) this.cb.onPick(null);
    if (floorChanged || refit) this.frame();
  }

  get options() { return this.opts; }

  retheme() {
    this.pal = palette();
    this.tex.tile?.dispose(); this.tex.wood?.dispose();
    this.tex = {};
    this.setOptions({});
  }

  /* ================= цикл ================= */

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labelsR.setSize(w, h);
  }

  private tick() {
    const dt = Math.min(0.05, this.clock.getDelta());
    if (this.walk.on) this.walkStep(dt);
    else {
      if (this.fly) {
        const f = this.fly;
        f.t = Math.min(1, f.t + dt * 1.6);
        const e = 1 - Math.pow(1 - f.t, 3);
        this.controls.target.lerpVectors(f.from, f.to, e);
        this.camera.position.lerpVectors(f.camFrom, f.camTo, e);
        if (f.t >= 1) this.fly = null;
      }
      this.controls.update();
    }
    // Номера: крупные видны всегда, мелкие (стулья, аппараты) — только вблизи,
    // иначе на общем виде подвала они сливаются в кашу. В прогулке — всё по
    // расстоянию.
    if (++this.frameNo % 6 === 0) this.declutter();
    if (this.hoverAt && !this.down) {
      const h = this.pickAt(this.hoverAt.x, this.hoverAt.y);
      const at = this.hoverAt;
      this.hoverAt = null;
      const key = h ? h.toLowerCase() : null;
      this.renderer.domElement.style.cursor = key ? 'pointer' : this.walk.on ? 'grab' : '';
      if (key !== this.lastHover || key) {
        this.lastHover = key;
        const e = key ? this.entries.get(key) : null;
        this.cb.onHover(e ? { label: e.meta.label, name: e.meta.name, x: at.x, y: at.y } : null);
      }
    }
    this.renderer.render(this.scene, this.camera);
    this.labelsR.render(this.scene, this.camera);
  }

  /**
   * Номера не должны лезть друг на друга. Крупные — первыми, мелкие (стулья,
   * аппараты) — только вблизи; номер, который перекрыл бы уже показанный,
   * прячется до приближения. Выбранный — всегда.
   */
  private declutter() {
    const cam = this.camera.position;
    const { clientWidth: W, clientHeight: H } = this.host;
    const placed: [number, number, number, number][] = [];
    const v = this.tmp;
    const order = [...this.tags].sort((a, b) => Number(a.small) - Number(b.small) || Number(!!a.room) - Number(!!b.room));
    const sel = this.selected ? this.entries.get(this.selected)?.tag : undefined;
    if (sel) order.sort((a, b) => Number(b.el === sel) - Number(a.el === sel));
    for (const t of order) {
      if (!this.opts.labels && !t.room) { t.obj.visible = false; continue; }
      const d = cam.distanceTo(t.world);
      let show = this.walk.on ? d < 1400 : (!t.small || d < 1700);
      // В прогулке номер за стеной не виден — как и сам предмет.
      if (show && this.walk.on && this.wallMeshes.length) {
        this.ray.set(cam, v.copy(t.world).sub(cam).normalize());
        this.ray.far = d - 5;
        if (this.ray.intersectObjects(this.wallMeshes, false).length) show = false;
      }
      if (show) {
        v.copy(t.world).project(this.camera);
        if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) show = false;
        else {
          const x = (v.x + 1) / 2 * W, y = (1 - v.y) / 2 * H;
          const w = (t.el.textContent?.length || 2) * (t.room ? 7 : 7.5) + 10, h = t.room ? 14 : 17;
          const r: [number, number, number, number] = [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
          if (t.el !== sel && placed.some((p) => r[0] < p[2] && r[2] > p[0] && r[1] < p[3] && r[3] > p[1])) show = false;
          else placed.push(r);
        }
      }
      t.obj.visible = show;
    }
  }

  /* ================= построение ================= */

  private clear() {
    this.root.traverse((o) => {
      const m = o as T3.Mesh;
      if (m.isMesh || (o as T3.LineSegments).isLineSegments) {
        m.geometry.dispose();
        const mat = m.material as T3.Material | T3.Material[];
        if (Array.isArray(mat)) mat.forEach((x) => x !== this.edgeMat && x.dispose());
        else if (mat !== this.edgeMat) mat.dispose();
      }
    });
    // CSS2DObject сам убирает свой элемент из DOM, когда его снимают со сцены.
    for (const g of [...this.root.children]) {
      for (const k of [...g.children]) g.remove(k);
      this.root.remove(g);
    }
    this.entries.clear();
    this.tags = [];
    this.wallRects = [];
    this.wallMeshes = [];
  }

  private build() {
    const T = this.T;
    this.clear();
    this.stats = { priced: 0, noprice: 0, none: 0 };
    this.scene.background = new T.Color(this.pal.bg);
    this.edgeMat.color.set(this.pal.edge);
    this.edgeMat.opacity = this.pal.dark ? 0.5 : 0.22;
    const floors: Floor[] = this.opts.floor === 'both' ? ['1', 'b'] : [this.opts.floor];
    this.bounds = { x0: 1e9, z0: 1e9, x1: -1e9, z1: -1e9 };
    for (const f of floors) this.buildFloor(f);
    this.fitShadow();
    this.cb.onStats(this.stats);
  }

  private offsetOf(f: Floor) {
    return this.opts.floor === 'both' && f === 'b'
      ? { x: this.basementShift.x, y: -BASEMENT_DROP, z: this.basementShift.z }
      : { x: 0, y: 0, z: 0 };
  }

  private buildFloor(floor: Floor) {
    const T = this.T, d = this.data, P = this.pal;
    const g = new T.Group();
    const off = this.offsetOf(floor);
    g.position.set(off.x, off.y, off.z);
    this.root.add(g);
    this.cur = g;
    this.curOffset = off;
    const on = (k: string) => floorOfRoom(d, k) === floor;
    const upperGhost = this.opts.floor === 'both' && floor === '1';

    for (const k of d.RK) {
      if (!on(k)) continue;
      const r = d.rooms[k];
      this.bounds.x0 = Math.min(this.bounds.x0, r.x + off.x); this.bounds.x1 = Math.max(this.bounds.x1, r.x + r.w + off.x);
      this.bounds.z0 = Math.min(this.bounds.z0, r.y + off.z); this.bounds.z1 = Math.max(this.bounds.z1, r.y + r.h + off.z);
      if (r.st === 'plain') continue;
      if (r.st === 'zone') { this.slab(r, 0.4, 0.6, HI, 0.2); continue; }
      if (r.st === 'out') { this.slab(r, -2, 2, P.street, upperGhost ? 0.35 : 1); continue; }
      this.floorSlab(r, k, upperGhost ? 0.35 : 1);
    }
    if (floor === 'b' && d.rooms.W) this.slab(d.rooms.W, 0.4, 0.6, HI, 0.2);

    const wallH = WALL_H[this.opts.walls];
    const { walls: wallList, fixtures } = wallsOfFloor(d, floor);
    // Кухня открытая (так в плане и на фото): стена к залу — только до стойки,
    // над ней видно кухню и вытяжку. Сама стена на 2D-плане не меняется.
    // Касса зала — тоже не будка, а стойка, как у кухни (так на месте).
    const K = d.rooms.K, H = d.rooms.H, C = d.rooms.C;
    const lowZones: Rect[] = floor !== '1' ? [] : [
      ...(K && H ? [{ x: K.x + K.w - 20, y: H.y, w: 40, h: H.h }] : []),
      // Наружную стену под кассой не трогаем: зона кончается чуть выше неё.
      ...(C ? [{ x: C.x - 16, y: C.y - 16, w: C.w + 32, h: C.h + 22 }] : []),
    ];
    let walls: (Rect & { low?: boolean })[] = wallList;
    for (const z of lowZones) {
      const next: (Rect & { low?: boolean })[] = [];
      for (const w of walls) {
        if (w.low) { next.push(w); continue; }
        next.push(...subtract(w, z));
        const x0 = Math.max(w.x, z.x), y0 = Math.max(w.y, z.y), x1 = Math.min(w.x + w.w, z.x + z.w), y1 = Math.min(w.y + w.h, z.y + z.h);
        if (x1 > x0 && y1 > y0) next.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, low: true });
      }
      walls = next;
    }
    for (const w of walls) {
      if (w.low) {
        // Низкая часть: по ней тоже не пройти, но взгляд над ней проходит.
        this.wallRects.push({ x0: w.x + off.x, z0: w.y + off.z, x1: w.x + w.w + off.x, z1: w.y + w.h + off.z, y: off.y });
        // Стойка: деревянный фасад и светлая столешница, как на фото.
        const sh = Math.min(106, Math.max(wallH, 3));
        this.box(w, 0, sh, P.dark ? '#6b4f36' : '#c9a27a', 1, true).userData.wall = true;
        if (wallH > 0) this.box({ x: w.x - 3, y: w.y - 3, w: w.w + 6, h: w.h + 6 }, sh, 4, P.dark ? '#d8d8d4' : '#f4f2ee', 1, true).userData.wall = true;
        continue;
      }
      this.wallRects.push({ x0: w.x + off.x, z0: w.y + off.z, x1: w.x + w.w + off.x, z1: w.y + w.h + off.z, y: off.y });
      if (wallH > 0) {
        const m = this.box(w, 0, wallH - 2, P.wallBody, 1, true);
        m.userData.wall = true;
        this.wallMeshes.push(m);
        const c = this.box(w, wallH - 2, 2, P.wallCap, 1, false);
        c.userData.wall = true;
      } else {
        const m = this.box(w, 0, 3, P.wallCap, 1, false);
        m.userData.wall = true;
      }
    }
    for (const f of fixtures) this.box(f, 0, 40, P.eq, 1, true);

    // В прогулке — потолок, как в жизни: тёмный, со светильниками. Сверху его нет,
    // иначе с общего вида ничего не видно.
    if (this.walk.on) {
      for (const k of d.RK) {
        if (!on(k)) continue;
        const r = d.rooms[k];
        if (['out', 'zone', 'plain'].includes(r.st)) continue;
        const c = this.box(r, WALL_H.full, 4, '#3a3a3a', 1, false, { emissive: '#2a2a2a', emissiveIntensity: 1 });
        c.castShadow = false;
        c.userData.floor = true;
        for (let x = r.x + 150; x < r.x + r.w - 60; x += 300) {
          for (let z = r.y + 150; z < r.y + r.h - 60; z += 300) {
            this.sphere(x, WALL_H.full - 12, z, 9, '#fff4d6', { emissive: '#ffe2a8', emissiveIntensity: 1.2 }).castShadow = false;
          }
        }
      }
    }

    for (const k of d.RK) if (on(k)) this.roomTag(d.rooms[k], floor);
    for (const i of d.items) if (itemFloor(d, i) === floor) this.item(i, floor);
    for (const s of d.subs) if (subFloor(d, s) === floor) this.sub(s, floor);
  }

  private fitShadow() {
    const b = this.bounds;
    const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2, span = Math.max(b.x1 - b.x0, b.z1 - b.z0, 500);
    this.sun.position.set(cx - span * 0.35, span * 0.9, cz - span * 0.25);
    this.sun.target.position.set(cx, 0, cz);
    const c = this.sun.shadow.camera;
    c.left = -span * 0.8; c.right = span * 0.8; c.top = span * 0.8; c.bottom = -span * 0.8;
    c.near = 10; c.far = span * 3;
    c.updateProjectionMatrix();
  }

  /* ---------- примитивы ---------- */

  private mat(color: string, opacity = 1, extra: Partial<T3.MeshStandardMaterialParameters> = {}) {
    return new this.T.MeshStandardMaterial({
      color, roughness: 0.8, metalness: 0.05, transparent: opacity < 1, opacity, depthWrite: opacity >= 1, ...extra,
    });
  }

  private edges(m: T3.Mesh) {
    const T = this.T;
    const e = new T.LineSegments(new T.EdgesGeometry(m.geometry, 30), this.edgeMat);
    e.raycast = () => {};
    m.add(e);
  }

  private place(m: T3.Mesh, color: string, cast = true) {
    m.userData.color = color;
    m.castShadow = cast;
    m.receiveShadow = true;
    this.cur.add(m);
    return m;
  }

  /** Короб по прямоугольнику плана: от y0 высотой hgt. */
  private box(r: Rect, y0: number, hgt: number, color: string, opacity = 1, edges = true, extra: Partial<T3.MeshStandardMaterialParameters> = {}): T3.Mesh {
    const T = this.T;
    const m = new T.Mesh(new T.BoxGeometry(Math.max(r.w, 0.5), Math.max(hgt, 0.5), Math.max(r.h, 0.5)), this.mat(color, opacity, extra));
    m.position.set(r.x + r.w / 2, y0 + hgt / 2, r.y + r.h / 2);
    this.place(m, color, opacity >= 1);
    if (edges && opacity >= 1) this.edges(m);
    return m;
  }

  private slab(r: Rect, y0: number, hgt: number, color: string, opacity = 1) {
    const m = this.box(r, y0, hgt, color, opacity, false);
    m.castShadow = false;
    m.userData.floor = true;
    return m;
  }

  private texture(kind: 'tile' | 'wood'): T3.CanvasTexture {
    const cached = this.tex[kind];
    if (cached) return cached;
    const T = this.T, P = this.pal;
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d')!;
    if (kind === 'tile') {
      // Две плитки 60 см на сторону холста (120 см).
      g.fillStyle = P.tile; g.fillRect(0, 0, 256, 256);
      g.strokeStyle = P.dark ? 'rgba(0,0,0,.55)' : 'rgba(0,0,0,.16)'; g.lineWidth = 3;
      for (const p of [1.5, 128]) { g.beginPath(); g.moveTo(p, 0); g.lineTo(p, 256); g.stroke(); g.beginPath(); g.moveTo(0, p); g.lineTo(256, p); g.stroke(); }
    } else {
      g.fillStyle = P.wood; g.fillRect(0, 0, 256, 256);
      for (let k = 0; k < 8; k++) {
        const y = k * 32;
        g.fillStyle = `rgba(${P.dark ? '0,0,0' : '90,60,30'},${0.04 + ((k * 37) % 7) / 70})`;
        g.fillRect(0, y, 256, 32);
        g.fillStyle = P.dark ? 'rgba(0,0,0,.45)' : 'rgba(90,60,30,.22)';
        g.fillRect(0, y, 256, 1.5);
        const cut = ((k * 97) % 200) + 20;
        g.fillRect(cut, y, 1.5, 32);
      }
    }
    const t = new T.CanvasTexture(c);
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 4;
    this.tex[kind] = t;
    return t;
  }

  private floorSlab(r: PlanRoom, k: string, opacity: number) {
    const T = this.T;
    const kind = TILED.has(k) ? 'tile' : 'wood';
    const base = this.texture(kind);
    const t = base.clone();
    t.needsUpdate = true;
    t.repeat.set(r.w / 120, r.h / 120);
    const m = new T.Mesh(new T.BoxGeometry(r.w, 2, r.h), this.mat('#ffffff', opacity, { map: t, roughness: kind === 'tile' ? 0.55 : 0.75 }));
    m.position.set(r.x + r.w / 2, -1, r.y + r.h / 2);
    this.place(m, '#ffffff', false);
    m.userData.floor = true;
  }

  private cylinder(cx: number, cz: number, radius: number, y0: number, hgt: number, color: string, opacity = 1, extra: Partial<T3.MeshStandardMaterialParameters> = {}): T3.Mesh {
    const T = this.T;
    const m = new T.Mesh(new T.CylinderGeometry(radius, radius, hgt, 32), this.mat(color, opacity, extra));
    m.position.set(cx, y0 + hgt / 2, cz);
    return this.place(m, color, opacity >= 1);
  }

  private sphere(cx: number, y: number, cz: number, radius: number, color: string, extra: Partial<T3.MeshStandardMaterialParameters> = {}): T3.Mesh {
    const T = this.T;
    const m = new T.Mesh(new T.SphereGeometry(radius, 20, 14), this.mat(color, 1, extra));
    m.position.set(cx, y, cz);
    return this.place(m, color);
  }

  /** Фигура плана (x, y) → тело высотой hgt. */
  private extrude(points: [number, number][], y0: number, hgt: number, color: string): T3.Mesh {
    const T = this.T;
    const shape = new T.Shape(points.map(([x, y]) => new T.Vector2(x, -y)));
    const g = new T.ExtrudeGeometry(shape, { depth: hgt, bevelEnabled: false, curveSegments: 24 });
    g.rotateX(-Math.PI / 2);
    const m = new T.Mesh(g, this.mat(color));
    m.position.y = y0;
    this.place(m, color);
    this.edges(m);
    return m;
  }

  /** Стол: столешница и ножки — видно, что стоит под ним. */
  private table(b: Rect, hgt: number, color: string, round = false, topColor = color): T3.Mesh[] {
    if (round) {
      return [
        this.cylinder(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, hgt - 4, 4, topColor),
        this.cylinder(b.x + b.w / 2, b.y + b.h / 2, 5, 0, hgt - 4, color),
        this.cylinder(b.x + b.w / 2, b.y + b.h / 2, b.w / 4, 0, 2, color),
      ];
    }
    const out = [this.box(b, hgt - 4, 4, topColor)];
    const L = 4, i = 3;
    for (const [x, y] of [[b.x + i, b.y + i], [b.x + b.w - i - L, b.y + i], [b.x + i, b.y + b.h - i - L], [b.x + b.w - i - L, b.y + b.h - i - L]]) {
      out.push(this.box({ x, y, w: L, h: L }, 0, hgt - 4, color, 1, false));
    }
    // Нижняя полка у кухонных столов.
    if (Math.min(b.w, b.h) >= 40) out.push(this.box({ x: b.x + i, y: b.y + i, w: b.w - 2 * i, h: b.h - 2 * i }, 18, 2, color, 1, false));
    return out;
  }

  /** Стеллаж: стойки и полки. */
  private rack(b: Rect, hgt: number, color: string): T3.Mesh[] {
    const out: T3.Mesh[] = [];
    const P = 4;
    for (const [x, y] of [[b.x, b.y], [b.x + b.w - P, b.y], [b.x, b.y + b.h - P], [b.x + b.w - P, b.y + b.h - P]]) {
      out.push(this.box({ x, y, w: P, h: P }, 0, hgt, color, 1, false));
    }
    const n = Math.max(2, Math.round(hgt / 45));
    for (let k = 0; k <= n; k++) out.push(this.box(b, Math.min(hgt - 2, 10 + k * ((hgt - 12) / n)), 2, color));
    return out;
  }

  /** Стул или кресло со спинкой — спинкой от стола. */
  private chair(r: Rect, color: string, toward: { x: number; y: number } | null, seat = 45, back = 88): T3.Mesh[] {
    const out = [this.box(r, 0, seat, color)];
    if (!toward) return out;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, dx = cx - toward.x, dy = cy - toward.y, t = Math.max(4, Math.min(r.w, r.h) * 0.18);
    const b = Math.abs(dx) > Math.abs(dy)
      ? { x: dx > 0 ? r.x + r.w - t : r.x, y: r.y, w: t, h: r.h }
      : { x: r.x, y: dy > 0 ? r.y + r.h - t : r.y, w: r.w, h: t };
    out.push(this.box(b, seat, back - seat, color));
    return out;
  }

  /** Ближайший стол в том же помещении — к нему стул стоит лицом. */
  private nearestTable(i: PlanItem): { x: number; y: number } | null {
    const b = absBox(this.data, i);
    const c = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    let best: { x: number; y: number } | null = null, bd = 160;
    for (const o of this.data.items) {
      if (o === i || (o.r || 'K') !== (i.r || 'K') || !['ht', 'vip', 'table'].includes(o.k)) continue;
      const ob = absBox(this.data, o);
      const dx = Math.max(ob.x - c.x, 0, c.x - (ob.x + ob.w)), dy = Math.max(ob.y - c.y, 0, c.y - (ob.y + ob.h));
      const d = Math.hypot(dx, dy);
      if (d < bd) { bd = d; best = { x: ob.x + ob.w / 2, y: ob.y + ob.h / 2 }; }
    }
    return best;
  }

  /* ---------- предметы ---------- */

  private tint(label: string, color: string): string {
    if (this.opts.color !== 'opis') return color;
    const s = this.opts.opis.get(normLabel(label));
    return s ? OPIS_COLORS[s] : OPIS_COLORS.none;
  }

  private count(label: string) {
    const s = this.opts.opis.get(normLabel(label));
    if (s === 'priced') this.stats.priced++; else if (s === 'noprice') this.stats.noprice++; else this.stats.none++;
  }

  private item(i: PlanItem, floor: Floor) {
    const P = this.pal;
    const label = labelOf(i);
    const b = absBox(this.data, i);
    const H = heightOf(i);
    const name = i.name.toLowerCase();
    const c = (col: string) => this.tint(label, col);
    let meshes: T3.Mesh[] = [];
    let top = H;

    switch (i.k) {
      case 'table': case 'coffee':
        meshes = this.table(b, H, c(P.steel), false, c(P.steel)); break;
      case 'heat':
        meshes = this.table(b, H, c(P.steel), false, c('#e7b48a')); break;
      case 'kazan': {
        meshes = this.table(b, H, c(P.steel));
        const m = Math.min(b.w, b.h);
        const T = this.T;
        const bowl = new T.Mesh(new T.SphereGeometry(m * 0.32, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), this.mat(c('#3a3a3a'), 1, { side: T.DoubleSide, metalness: 0.4 }));
        bowl.position.set(b.x + b.w / 2, H + m * 0.32, b.y + b.h * 0.3);
        meshes.push(this.place(bowl, c('#3a3a3a')));
        break;
      }
      case 'ht': case 'vip':
        meshes = this.table(b, H, c(P.table), !!i.rd);
        chairsOf(i, b.x, b.y).forEach((ch, k) => this.numberedChair(i, k, ch, floor, { x: b.x + b.w / 2, y: b.y + b.h / 2 }));
        break;
      case 'rack':
        meshes = this.rack(b, H, c(P.steel));
        if (name.includes('цвет')) {
          const long = b.w >= b.h, len = long ? b.w : b.h, n = Math.max(1, Math.floor(len / 45));
          for (let k = 0; k < n; k++) {
            const f = (k + 0.5) / n, px = long ? b.x + b.w * f : b.x + b.w / 2, pz = long ? b.y + b.h / 2 : b.y + b.h * f;
            const r = Math.min(b.w, b.h) * 0.55;
            for (const lvl of [H, H * 0.5]) {
              this.cylinder(px, pz, r * 0.45, lvl, r * 0.6, '#b0603c', 1, { roughness: 0.9 });
              this.sphere(px, lvl + r * 0.6 + r * 0.7, pz, r * (0.8 + ((k * 13) % 5) / 15), k % 2 ? '#4c8f4a' : '#5ea85a', { roughness: 0.95 });
            }
          }
          top = H + 40;
        }
        break;
      case 'sink': case 'sink3': {
        meshes = [this.box(b, 0, H - 3, c(P.steel), 1, true, { metalness: 0.35, roughness: 0.45 })];
        const basins = i.k === 'sink3' ? 3 : 1;
        for (let k = 0; k < basins; k++) {
          const long = b.w >= b.h;
          const r = long
            ? { x: b.x + 6 + k * ((b.w - 12) / basins), y: b.y + b.h * 0.15, w: (b.w - 12) / basins - 6, h: b.h * 0.7 }
            : { x: b.x + b.w * 0.15, y: b.y + 6 + k * ((b.h - 12) / basins), w: b.w * 0.7, h: (b.h - 12) / basins - 6 };
          meshes.push(this.box(r, H - 3, 1, c('#5c6670'), 1, false));
        }
        break;
      }
      case 'cold': {
        const glass = name.includes('стеклян');
        if (glass) {
          meshes = [this.box(b, 0, H, c('#bfe0f2'), 0.45)];
          for (let k = 1; k <= 4; k++) meshes.push(this.box({ x: b.x + 3, y: b.y + 3, w: b.w - 6, h: b.h - 6 }, (H / 5) * k, 2, c(P.steel), 1, false));
          meshes.push(this.box(b, H - 12, 12, c(P.eq)));
        } else meshes = [this.box(b, 0, H, c(P.cold), 1, true, { metalness: 0.2, roughness: 0.5 })];
        break;
      }
      case 'sofa':
        if (i.semi) {
          const cx = b.x, cy = b.y + b.h / 2, R = b.w, r = b.w - 23, pts: [number, number][] = [];
          for (let k = 0; k <= 32; k++) { const a = -Math.PI / 2 + Math.PI * k / 32; pts.push([cx + R * Math.cos(a), cy + R * Math.sin(a)]); }
          for (let k = 32; k >= 0; k--) { const a = -Math.PI / 2 + Math.PI * k / 32; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
          meshes = [this.extrude(pts, 0, H, c(P.soft))];
          const rs = r - 2, seat: [number, number][] = [];
          for (let k = 0; k <= 32; k++) { const a = -Math.PI / 2 + Math.PI * k / 32; seat.push([cx + rs * Math.cos(a), cy + rs * Math.sin(a)]); }
          for (let k = 32; k >= 0; k--) { const a = -Math.PI / 2 + Math.PI * k / 32; seat.push([cx + (rs - 45) * Math.cos(a), cy + (rs - 45) * Math.sin(a)]); }
          meshes.push(this.extrude(seat, 0, 45, c(P.soft)));
        } else if (Math.abs(b.w - b.h) < 15) {
          meshes = this.chair(b, c(P.soft), this.nearestTable(i), 45, H);
        } else {
          const back = b.w < b.h ? { x: i.x0f ? b.x + b.w - 16 : b.x, y: b.y, w: 16, h: b.h } : { x: b.x, y: b.y, w: b.w, h: 16 };
          meshes = [this.box(b, 0, 45, c(P.soft)), this.box(back, 45, H - 45, c(P.soft))];
        }
        break;
      case 'chair':
        meshes = this.chair(b, c(name.includes('персонал') ? '#7a7a7a' : '#d9cbb3'), this.nearestTable(i));
        top = 88;
        break;
      case 'lock':
        meshes = [this.extrude([[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + 50], [b.x + 50, b.y + 50], [b.x + 50, b.y + b.h], [b.x, b.y + b.h]], 0, H, c(P.eq))];
        break;
      case 'stair': {
        const n = Math.max(2, Math.floor(b.h / 28));
        for (let k = 0; k < n; k++) meshes.push(this.box({ x: b.x, y: b.y + k * (b.h / n), w: b.w, h: b.h / n }, 0, Math.max(2, (n - k) * 12), c(P.eq)));
        meshes.push(this.box({ x: b.x - 4, y: b.y, w: 4, h: b.h }, 0, n * 12 + 90, c(P.steel), 1, false));
        meshes.push(this.box({ x: b.x + b.w, y: b.y, w: 4, h: b.h }, 0, n * 12 + 90, c(P.steel), 1, false));
        top = n * 12;
        break;
      }
      case 'lamp': {
        const cx = b.x + b.w / 2, cz = b.y + b.h / 2;
        meshes = [this.cylinder(cx, cz, 3, 0, H, c(P.wallCap)), this.sphere(cx, H + 12, cz, b.w / 2, c('#ffd75e'), { emissive: '#ffcc33', emissiveIntensity: 0.9 })];
        top = H + 24;
        break;
      }
      case 'stall':
        meshes = [this.box(b, 0, H, c(P.eq), 0.3)];
        break;
      case 'tv':
        meshes = [this.box(b, 100, 110, c('#101010'), 1, true, { roughness: 0.2, metalness: 0.3 })]; top = 210; break;
      case 'pool': {
        const w = 6;
        meshes = [
          this.box({ x: b.x, y: b.y, w: b.w, h: w }, 0, 50, c('#3d8fd1')), this.box({ x: b.x, y: b.y + b.h - w, w: b.w, h: w }, 0, 50, c('#3d8fd1')),
          this.box({ x: b.x, y: b.y, w, h: b.h }, 0, 50, c('#3d8fd1')), this.box({ x: b.x + b.w - w, y: b.y, w, h: b.h }, 0, 50, c('#3d8fd1')),
        ];
        this.balls(b);
        top = 55;
        break;
      }
      case 'play': {
        // Горка: башня в дальней трети и скат к бассейну.
        const long = b.h >= b.w;
        const tower = long ? { x: b.x, y: b.y, w: b.w, h: b.h * 0.33 } : { x: b.x, y: b.y, w: b.w * 0.33, h: b.h };
        meshes = [this.box(tower, 0, H * 0.6, c('#f0a64a')), this.box(tower, H * 0.6, 6, c('#e2583e'))];
        const T = this.T;
        const runLen = long ? b.h * 0.67 : b.w * 0.67, rise = H * 0.6, L = Math.hypot(runLen, rise);
        const slide = new T.Mesh(new T.BoxGeometry(long ? b.w * 0.6 : L, 4, long ? L : b.h * 0.6), this.mat(c('#e2583e')));
        slide.position.set(long ? b.x + b.w / 2 : tower.x + tower.w + runLen / 2, rise / 2, long ? tower.y + tower.h + runLen / 2 : b.y + b.h / 2);
        if (long) slide.rotation.x = Math.atan2(rise, runLen); else slide.rotation.z = Math.atan2(rise, runLen);
        meshes.push(this.place(slide, c('#e2583e')));
        top = H * 0.6 + 6;
        break;
      }
      case 'play2':
        meshes = [this.box(b, 0, H, c('#f6c94c')), this.box({ x: b.x + 5, y: b.y + 5, w: b.w - 10, h: b.h - 10 }, H, 2, c('#e2583e'), 1, false)]; break;
      case 'pos':
        meshes = [this.box(b, 0, H, c(P.eq)), this.box({ x: b.x + b.w / 2 - 15, y: b.y + 10, w: 30, h: 4 }, H, 28, c('#101010'))]; top = H + 28; break;
      default:
        if (i.rd) {
          const gas = name.includes('баллон');
          meshes = [this.cylinder(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, 0, H, c(gas ? '#c9442e' : P.eq), 1, gas ? { metalness: 0.4, roughness: 0.4 } : {})];
          if (gas) meshes.push(this.sphere(b.x + b.w / 2, H, b.y + b.h / 2, b.w / 2 - 1, c('#c9442e')));
        } else if (name.includes('зеркал')) meshes = [this.box(b, 60, 120, c('#cfe3ef'), 1, true, { metalness: 0.9, roughness: 0.05 })];
        else meshes = [this.box(b, 0, H, c(P.eq))];
    }

    const center = new this.T.Vector3(b.x + b.w / 2, top / 2, b.y + b.h / 2);
    const tag = this.tag(label, new this.T.Vector3(b.x + b.w / 2, top + 18, b.y + b.h / 2), i.k === 'chair' || (i.k === 'sofa' && Math.abs(b.w - b.h) < 15), false);
    this.register(label, meshes, tag, center, Math.max(b.w, b.h, top), {
      label, name: i.name, size: i.d ? `${i.d} см` : '', where: i.z || '', note: i.q || '', kind: 'item', floor,
    });
    this.count(label);
  }

  /** Стул у стола со своим номером из плана (363 и дальше) — отдельная строка описи. */
  private numberedChair(t: PlanItem, k: number, ch: { r: Rect; color: string }, floor: Floor, toward: { x: number; y: number }) {
    const info = this.data.chairs[String(t.n)]?.[k];
    const label = info ? String(info.n) : '';
    const color = label ? this.tint(label, ch.color) : ch.color;
    const meshes = this.chair(ch.r, color, toward);
    if (!info) return;
    const c = new this.T.Vector3(ch.r.x + ch.r.w / 2, 45, ch.r.y + ch.r.h / 2);
    const tag = this.tag(label, c.clone().setY(100), true, false);
    this.register(label, meshes, tag, c, 120, { label, name: info.name, size: '', where: info.z, note: '', kind: 'item', floor });
    this.count(label);
  }

  /** Шарики в бассейне — одной пачкой, чтобы не плодить сотни объектов. */
  private balls(b: Rect) {
    const T = this.T;
    const cols = ['#e53935', '#fdd835', '#1e88e5', '#43a047', '#fb8c00', '#8e24aa'].map((x) => new T.Color(x));
    const step = 15, nx = Math.floor((b.w - 12) / step), nz = Math.floor((b.h - 12) / step), layers = 2;
    const n = nx * nz * layers;
    const im = new T.InstancedMesh(new T.SphereGeometry(7, 10, 8), this.mat('#ffffff'), n);
    const m = new T.Matrix4();
    let k = 0, seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let l = 0; l < layers; l++) for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
      m.makeTranslation(b.x + 13 + x * step + rnd() * 3, 8 + l * 12 + rnd() * 4, b.y + 13 + z * step + rnd() * 3);
      im.setMatrixAt(k, m);
      im.setColorAt(k, cols[Math.floor(rnd() * cols.length)]);
      k++;
    }
    im.raycast = () => {};
    im.castShadow = true;
    this.cur.add(im);
  }

  private sub(s: PlanSub, floor: Floor) {
    const P = this.pal;
    const label = labelOf(s);
    const c = (col: string) => this.tint(label, col);
    const name = s.name.toLowerCase();
    const meshes: T3.Mesh[] = [];
    let first: T3.Vector3 | null = null;
    let size = 60;
    for (const [h, fx, fy] of s.at) {
      const hb = hostBox(this.data, h);
      if (!hb) continue;
      const hostItem = typeof h === 'number' ? this.data.items.find((o) => o.n === h) : undefined;
      const hostH = hostItem ? heightOf(hostItem) : 90;
      const w = s.w || s.sw || 36, d = s.h || s.sh || 28;
      const cx = hb.x + hb.w * fx + (s.dx || 0), cy = hb.y + hb.h * fy + (s.dy || 0);
      const r = { x: cx - w / 2, y: cy - d / 2, w, h: d };
      let y0: number, hgt: number;
      if (s.w) { y0 = 185; hgt = 45; }
      else if (s.lv === 'на') { y0 = hostH; hgt = name.includes('плита') ? 4 : name.includes('весы') ? 6 : 30; }
      else if (s.lv === 'над') { y0 = Math.max(hostH + 60, 160); hgt = name.includes('зеркал') ? 70 : 25; }
      else { y0 = 3; hgt = Math.max(20, Math.min(60, hostH - 12)); }

      if (s.w) meshes.push(this.box(r, y0, hgt, c(P.steel), 0.6, true, { metalness: 0.4 }));
      else if (name.includes('плита')) {
        meshes.push(this.box(r, y0, hgt, c('#1a1a1a'), 1, true, { roughness: 0.25 }));
        const n = name.includes('6') ? 6 : 4, cols = n / 2;
        for (let k = 0; k < n; k++) {
          const px = r.x + r.w * ((k % cols) + 0.5) / cols, pz = r.y + r.h * (Math.floor(k / cols) + 0.5) / 2;
          meshes.push(this.cylinder(px, pz, Math.min(r.w / cols, r.h / 2) * 0.35, y0 + hgt, 0.6, c('#c0392b')));
        }
      } else if (name.includes('моноблок')) {
        meshes.push(this.box({ x: cx - 6, y: cy - 6, w: 12, h: 12 }, y0, 12, c('#2a2a2a')));
        meshes.push(this.box({ x: cx - 18, y: cy - 2, w: 36, h: 4 }, y0 + 12, 26, c('#101010'), 1, true, { roughness: 0.2 }));
        hgt = 38;
      } else if (name.includes('камера')) {
        meshes.push(this.sphere(cx, y0 + 10, cy, 8, c('#2a2a2a')));
      } else if (name.includes('лампа')) {
        const T = this.T;
        const cone = new T.Mesh(new T.ConeGeometry(Math.min(w, d) / 2, 20, 20, 1, true), this.mat(c('#e8742c'), 1, { emissive: '#ff6a1a', emissiveIntensity: 0.5, side: T.DoubleSide }));
        cone.position.set(cx, y0 + 10, cy);
        meshes.push(this.place(cone, c('#e8742c')));
      } else if (name.includes('унитаз') || name.includes('раковина')) {
        meshes.push(this.box(r, name.includes('раковина') ? 70 : 0, name.includes('раковина') ? 15 : 42, c('#fafafa'), 1, true, { roughness: 0.2 }));
      } else {
        meshes.push(this.box(r, y0, hgt, c(P.sub), s.lv === 'под' ? 0.85 : 1));
      }
      if (!first) { first = new this.T.Vector3(cx, y0 + hgt + 14, cy); size = Math.max(w, d, 60); }
    }
    if (!first) return;
    const tag = this.tag(label, first, true, true);
    this.register(label, meshes, tag, first.clone().setY(first.y - 14), size, {
      label, name: s.name + (s.cnt > 1 ? ` · ${s.cnt} шт` : ''), size: s.d ? `${s.d} см` : '', where: s.z || '', note: s.q || '', kind: 'sub', floor,
    });
    this.count(label);
  }

  private roomTag(r: PlanRoom, floor: Floor) {
    const el = document.createElement('div');
    el.textContent = r.name;
    Object.assign(el.style, { font: '600 12px system-ui, sans-serif', color: this.pal.text, opacity: '0.75', whiteSpace: 'nowrap', pointerEvents: 'auto', cursor: 'pointer', textShadow: `0 0 3px ${this.pal.bg}, 0 0 6px ${this.pal.bg}` });
    const label = `room:${r.n}`;
    el.onclick = () => this.select(label, true);
    const o = new this.CSS2DObject(el);
    o.position.set(r.x + r.w / 2, 4, r.y + r.h / 2);
    this.cur.add(o);
    const world = new this.T.Vector3(r.x + r.w / 2 + this.curOffset.x, this.curOffset.y, r.y + r.h / 2 + this.curOffset.z);
    this.tags.push({ obj: o, el, small: false, world, room: true });
    this.register(label, [], el, new this.T.Vector3(r.x + r.w / 2, 0, r.y + r.h / 2), Math.max(r.w, r.h) * 0.6, {
      label: String(r.lb), name: r.name, size: r.st === 'open' ? `≈ ${r.w} см в ширину` : `≈ ${r.w} × ${r.h} см`, where: r.z || '', note: r.q || '', kind: 'room', floor,
    });
  }

  private tag(label: string, pos: T3.Vector3, small: boolean, sub: boolean): HTMLElement {
    const el = document.createElement('div');
    el.textContent = label;
    Object.assign(el.style, {
      font: `700 ${small ? 10 : 11}px system-ui, sans-serif`, padding: '1px 5px', borderRadius: '10px',
      background: sub ? '#ffffff' : '#111111', color: sub ? '#111111' : '#ffffff', border: '1px solid #111',
      pointerEvents: 'auto', cursor: 'pointer', whiteSpace: 'nowrap',
    });
    el.onclick = () => this.select(label, false);
    el.onmouseenter = () => {
      const e = this.entries.get(normLabel(label));
      const r = el.getBoundingClientRect(), hr = this.host.getBoundingClientRect();
      if (e) this.cb.onHover({ label: e.meta.label, name: e.meta.name, x: r.left - hr.left + r.width / 2, y: r.top - hr.top });
    };
    el.onmouseleave = () => this.cb.onHover(null);
    const o = new this.CSS2DObject(el);
    o.position.copy(pos);
    this.cur.add(o);
    this.tags.push({ obj: o, el, small, world: pos.clone().add(this.tmp.set(this.curOffset.x, this.curOffset.y, this.curOffset.z)) });
    return el;
  }

  private register(label: string, meshes: T3.Mesh[], tag: HTMLElement | undefined, center: T3.Vector3, size: number, meta: Picked) {
    const key = normLabel(label);
    for (const m of meshes) m.userData.label = key;
    const world = center.clone().add(this.tmp.set(this.curOffset.x, this.curOffset.y, this.curOffset.z));
    const prev = this.entries.get(key);
    if (prev) { prev.meshes.push(...meshes); return; }
    this.entries.set(key, { label, meshes, tag, center: world, size, meta });
  }

  /* ================= выбор, поиск ================= */

  /** Этаж метки или null, если такой на плане нет. */
  floorOf(label: string): Floor | null {
    const want = normLabel(label);
    const d = this.data;
    const it = d.items.find((i) => normLabel(labelOf(i)) === want);
    if (it) return itemFloor(d, it);
    const s = d.subs.find((x) => normLabel(labelOf(x)) === want);
    if (s) return subFloor(d, s);
    for (const [host, list] of Object.entries(d.chairs)) {
      if (!list.some((c) => String(c.n) === want)) continue;
      const t = d.items.find((i) => String(i.n) === host);
      if (t) return itemFloor(d, t);
    }
    return null;
  }

  /** Поиск по номеру (точно) или по названию (вхождение): список меток. */
  search(q: string): string[] {
    const want = normLabel(q);
    if (!want) return [];
    const d = this.data;
    const all: { label: string; name: string }[] = [
      ...d.items.map((i) => ({ label: labelOf(i), name: i.name })),
      ...d.subs.map((s) => ({ label: labelOf(s), name: s.name })),
      ...Object.values(d.chairs).flat().map((c) => ({ label: String(c.n), name: c.name })),
    ];
    const exact = all.filter((x) => normLabel(x.label) === want);
    if (exact.length) return exact.map((x) => x.label);
    const text = q.trim().toLowerCase();
    return all.filter((x) => x.name.toLowerCase().includes(text)).map((x) => x.label);
  }

  /** Показать метку: при нужде переключить этаж и подлететь. */
  focus(label: string): boolean {
    const f = this.floorOf(label);
    if (!f) return false;
    if (this.opts.floor !== 'both' && this.opts.floor !== f) this.setOptions({ floor: f });
    if (this.walk.on) this.exitWalk();
    this.select(label, true);
    return true;
  }

  select(label: string | null, fly = false) {
    if (this.selected) {
      const p = this.entries.get(this.selected);
      p?.meshes.forEach((m) => (m.material as T3.MeshStandardMaterial).color.set(m.userData.color));
      if (p?.tag) { p.tag.style.outline = ''; p.tag.style.zIndex = ''; }
    }
    this.selected = null;
    if (!label) { this.cb.onPick(null); return; }
    const key = normLabel(label);
    const p = this.entries.get(key);
    if (!p) { this.cb.onPick(null); return; }
    this.selected = key;
    p.meshes.forEach((m) => (m.material as T3.MeshStandardMaterial).color.set(HI));
    if (p.tag) { p.tag.style.outline = `3px solid ${HI}`; p.tag.style.zIndex = '10'; }
    if (fly && !this.walk.on) {
      // Сверху-сбоку и не вплотную: видно и предмет, и что вокруг.
      const to = p.center.clone();
      const dist = Math.max(750, p.size * 4);
      const flat = this.camera.position.clone().sub(this.controls.target).setY(0);
      if (flat.lengthSq() < 1) flat.set(0, 0, 1);
      const dir = flat.normalize().multiplyScalar(0.6).setY(0.8).normalize();
      this.fly = { from: this.controls.target.clone(), to, camFrom: this.camera.position.clone(), camTo: to.clone().add(dir.multiplyScalar(dist)), t: 0 };
    }
    this.cb.onPick(p.meta);
  }

  /** Весь этаж (или оба) в кадре. */
  frame() {
    if (this.walk.on) this.exitWalk();
    const T = this.T, b = this.bounds;
    const c = new T.Vector3((b.x0 + b.x1) / 2, this.opts.floor === 'both' ? -BASEMENT_DROP / 2 : 0, (b.z0 + b.z1) / 2);
    // Расстояние, при котором этаж влезает и по ширине (узкий экран), и по глубине.
    const w = b.x1 - b.x0, dpt = b.z1 - b.z0;
    const vfov = (this.camera.fov * Math.PI) / 180;
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    const dist = Math.max((w / 2) / Math.tan(hfov / 2), (dpt * 0.75) / Math.tan(vfov / 2)) * 1.08;
    this.fly = null;
    this.controls.target.copy(c);
    const both = this.opts.floor === 'both';
    // Оба этажа — ниже и сбоку, чтобы было видно, что подвал под залом.
    this.camera.position.copy(c).add(this.tmp.set(-0.05, both ? 0.42 : 0.72, both ? 0.9 : 0.69).normalize().multiplyScalar(dist * (both ? 1.15 : 1)));
    this.controls.update();
  }

  /** Вид строго сверху — как бумажный план, только объёмный. */
  top() {
    if (this.walk.on) this.exitWalk();
    const b = this.bounds;
    const c = new this.T.Vector3((b.x0 + b.x1) / 2, 0, (b.z0 + b.z1) / 2);
    const span = Math.max(b.x1 - b.x0, (b.z1 - b.z0) * this.camera.aspect);
    const h = span / (2 * Math.tan((this.camera.fov * Math.PI) / 360)) / this.camera.aspect * 1.05 + 300;
    this.fly = { from: this.controls.target.clone(), to: c, camFrom: this.camera.position.clone(), camTo: c.clone().add(this.tmp.set(0, Math.max(h, 1500), 1)), t: 0 };
  }

  /* ================= прогулка ================= */

  /** Встать у предмета: глаза на уровне 1,6 м рядом с ним, взгляд — куда смотрела камера. */
  walkAt(label: string) {
    const e = this.entries.get(normLabel(label));
    if (!e) return false;
    if (this.walk.on) this.exitWalk();
    const c = e.center.clone();
    // На шаг от предмета в сторону середины этажа — не внутри него.
    const b = this.bounds, mid = new this.T.Vector3((b.x0 + b.x1) / 2, c.y, (b.z0 + b.z1) / 2);
    const away = mid.sub(c).setY(0);
    if (away.lengthSq() > 1) c.add(away.normalize().multiplyScalar(Math.min(120, e.size / 2 + 60)));
    this.select(null);
    this.enterWalk(c);
    return true;
  }

  enterWalk(at?: T3.Vector3) {
    if (this.walk.on) return;
    const floor1 = this.opts.floor === 'both' ? '1' : this.opts.floor;
    const off = this.offsetOf(floor1 as Floor);
    this.walk.saved = { pos: this.camera.position.clone(), target: this.controls.target.clone() };
    const t = at ?? this.controls.target;
    const dir = this.controls.target.clone().sub(this.camera.position).setY(0);
    this.walk.yaw = dir.lengthSq() > 1 ? Math.atan2(-dir.x, -dir.z) : 0;
    this.walk.pitch = -0.08;
    this.walk.eyeY = off.y + 160;
    this.walk.on = true;
    this.controls.enabled = false;
    // Угол как у камеры телефона — сравнивать с фото проще.
    this.camera.fov = 70;
    this.camera.updateProjectionMatrix();
    // Внутри помещения срезанные стены выглядят как пустота — в прогулке они до потолка.
    this.walk.walls = this.opts.walls;
    if (this.opts.walls !== 'full') { this.opts.walls = 'full'; this.build(); }
    this.fly = null;
    // Встать рядом с точкой, куда смотрели, но не в стену.
    let sx = t.x, sz = t.z;
    for (let r = 0; r < 600 && this.blocked(sx, sz); r += 20) {
      const k = [0, 1, 2, 3, 4, 5, 6, 7].map((a) => [t.x + Math.cos(a * Math.PI / 4) * r, t.z + Math.sin(a * Math.PI / 4) * r]).find(([x, z]) => !this.blocked(x, z));
      if (k) { sx = k[0]; sz = k[1]; }
    }
    this.camera.position.set(sx, this.walk.eyeY, sz);
    this.camera.rotation.set(this.walk.pitch, this.walk.yaw, 0);
    this.renderer.domElement.style.cursor = 'grab';
  }

  exitWalk() {
    if (!this.walk.on) return;
    this.walk.on = false;
    this.walk.keys.clear();
    this.camera.fov = 45;
    this.camera.updateProjectionMatrix();
    if (this.walk.walls && this.walk.walls !== this.opts.walls) { this.opts.walls = this.walk.walls; this.build(); }
    const s = this.walk.saved;
    if (s) { this.camera.position.copy(s.pos); this.controls.target.copy(s.target); }
    this.controls.enabled = true;
    this.controls.update();
    this.renderer.domElement.style.cursor = '';
    this.cb.onWalkEnd();
  }

  /** Нажатие экранных стрелок в прогулке (для телефона). */
  press(key: string, on: boolean) {
    if (on) this.walk.keys.add(key); else this.walk.keys.delete(key);
  }

  private walkStep(dt: number) {
    const k = this.walk.keys;
    const speed = (k.has('shift') ? 520 : 260) * dt;
    const f = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0);
    const r = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0);
    const turn = (k.has('arrowleft') ? 1 : 0) - (k.has('arrowright') ? 1 : 0);
    this.walk.yaw += turn * dt * 1.6;
    const y = this.walk.yaw;
    const p = this.camera.position;
    const dx = (-Math.sin(y) * f + Math.cos(y) * r) * speed, dz = (-Math.cos(y) * f - Math.sin(y) * r) * speed;
    // Сквозь стены не ходим: по каждой оси отдельно — вдоль стены можно скользить.
    if (!this.blocked(p.x + dx, p.z)) p.x += dx;
    if (!this.blocked(p.x, p.z + dz)) p.z += dz;
    const b = this.bounds;
    p.x = Math.max(b.x0 - 100, Math.min(b.x1 + 100, p.x));
    p.z = Math.max(b.z0 - 100, Math.min(b.z1 + 100, p.z));
    p.y = this.walk.eyeY;
    this.camera.rotation.set(this.walk.pitch, this.walk.yaw, 0);
  }

  private blocked(x: number, z: number) {
    const R = 22, y = this.walk.eyeY - 160;
    return this.wallRects.some((w) => Math.abs(w.y - y) < 1 && x > w.x0 - R && x < w.x1 + R && z > w.z0 - R && z < w.z1 + R);
  }

  private onKey = (e: KeyboardEvent) => {
    if (!this.walk.on) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const key = e.key.toLowerCase();
    const map: Record<string, string> = { ц: 'w', ф: 'a', ы: 's', в: 'd' };
    const k = map[key] || key;
    if (e.type === 'keydown' && k === 'escape') { this.exitWalk(); return; }
    if (!['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(k)) return;
    e.preventDefault();
    if (e.type === 'keydown') this.walk.keys.add(k); else this.walk.keys.delete(k);
  };

  /* ================= мышь ================= */

  private pickAt(x: number, y: number): string | null {
    const T = this.T;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2((x / rect.width) * 2 - 1, -(y / rect.height) * 2 + 1), this.camera);
    // Первое, во что упёрся луч (кроме пола): сквозь стену то, что за ней, не выбирается.
    const hit = ray.intersectObjects(this.root.children, true).find((h) => !h.object.userData.floor && (h.object as T3.Mesh).isMesh);
    return hit?.object.userData.label ? String(hit.object.userData.label) : null;
  }

  private onDown = (e: PointerEvent) => {
    this.down = { x: e.clientX, y: e.clientY };
    this.activePointer = e.pointerId;
    this.walk.last = { x: e.clientX, y: e.clientY };
    this.cb.onHover(null);
    if (this.walk.on) { this.renderer.domElement.setPointerCapture(e.pointerId); this.renderer.domElement.style.cursor = 'grabbing'; }
  };

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.buttons === 0 && this.activePointer !== null) {
      e.stopImmediatePropagation();
      this.endGesture();
    }
    if (this.walk.on && e.buttons && this.walk.last) {
      this.walk.yaw -= (e.clientX - this.walk.last.x) * 0.004;
      this.walk.pitch = Math.max(-1.2, Math.min(1.2, this.walk.pitch - (e.clientY - this.walk.last.y) * 0.004));
      this.walk.last = { x: e.clientX, y: e.clientY };
      return;
    }
    if (e.buttons === 0) {
      const r = this.renderer.domElement.getBoundingClientRect();
      this.hoverAt = { x: e.clientX - r.left, y: e.clientY - r.top };
    }
  };

  private onLeave = () => { this.hoverAt = null; this.lastHover = null; this.cb.onHover(null); };

  /** Завершить жест так же, как его завершает сама библиотека (pointercancel → onPointerUp). */
  private endGesture = () => {
    this.down = null;
    if (this.activePointer === null) return;
    const id = this.activePointer;
    this.activePointer = null;
    if (this.walk.on) return;
    try {
      this.renderer.domElement.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, pointerType: 'mouse' }));
    } catch { /* жест уже закрыт самой библиотекой */ }
  };

  private onUp = (e: PointerEvent) => {
    this.activePointer = null;
    const d0 = this.down;
    this.down = null;
    if (this.walk.on) { this.renderer.domElement.style.cursor = 'grab'; }
    if (!d0 || Math.hypot(e.clientX - d0.x, e.clientY - d0.y) > 5) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    this.select(this.pickAt(e.clientX - r.left, e.clientY - r.top), false);
  };

  /* ================= снимок ================= */

  /** PNG текущего вида вместе с номерами (они — HTML поверх, рисуем их сами). */
  snapshot(): string {
    this.renderer.render(this.scene, this.camera);
    this.labelsR.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const ratio = src.width / src.clientWidth;
    const out = document.createElement('canvas');
    out.width = src.width; out.height = src.height;
    const g = out.getContext('2d')!;
    g.drawImage(src, 0, 0);
    const hr = this.host.getBoundingClientRect();
    for (const t of this.tags) {
      if (!t.obj.visible || t.el.style.display === 'none') continue;
      const r = t.el.getBoundingClientRect();
      if (!r.width || r.right < hr.left || r.left > hr.right || r.bottom < hr.top || r.top > hr.bottom) continue;
      const cs = getComputedStyle(t.el);
      const x = (r.left - hr.left) * ratio, y = (r.top - hr.top) * ratio, w = r.width * ratio, h = r.height * ratio;
      if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') {
        g.fillStyle = cs.backgroundColor;
        g.beginPath();
        if (g.roundRect) g.roundRect(x, y, w, h, h / 2); else g.rect(x, y, w, h);
        g.fill();
        if (t.el.style.outline) { g.strokeStyle = HI; g.lineWidth = 3 * ratio; g.stroke(); }
      }
      g.fillStyle = cs.color;
      g.font = `${cs.fontWeight} ${parseFloat(cs.fontSize) * ratio}px ${cs.fontFamily}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(t.el.textContent || '', x + w / 2, y + h / 2 + ratio * 0.5);
    }
    return out.toDataURL('image/png');
  }
}
