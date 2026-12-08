// 幻くんの部屋
// 部屋は Blender で光を焼き込んだもの（scripts/build_room.py）。光は2枚：lamp＝机のあかり、sky＝窓の外。
// ページでは「色 × (あかり × 点き具合 + 窓の光)」で塗る。幻くんだけはその場の光で照らす。
// three.js は「部屋に入る」を押してから読む（記事を開いただけでは止め絵だけ）
let THREE, GLTFLoader, RoomEnvironment;
import { iris } from "./iris.js";

const params = new URLSearchParams(location.search);
const STILL = params.has("still"); // 止め絵を撮るとき：入口を出さず、1コマ描いて止まる
// ?still=1280x960 で描く大きさを決める。&save=wide で scripts/still_server.py に送って保存する
const STILL_SIZE = (params.get("still") || "").match(/^(\d+)x(\d+)$/);
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

// 押すと GLO のページへ移るもの
const LINKS = {
  hit_shelf: { href: "https://renaissance-media.jp/list/ranking", label: "人気記事ランキング" },
  hit_door: { href: "https://renaissance-media.jp/", label: "トップページ" },
};

const $ = (id) => document.getElementById(id);
const stage = $("stage");
const canvas = $("gl");
const gate = $("gate");
const enter = $("enter");
const tip = $("tip");
const fill = $("fill");
const label = $("enterLabel");

// ---- 読み込み
let started = false;
enter.addEventListener("click", start);
if (STILL) {
  gate.remove();
  start();
}

function progress(p) {
  fill.style.width = `${Math.round(p * 100)}%`;
}

// ---- 幻くん：GLB のままでは置かず、混ぜて縮めた g.bin を戻して使う（scripts/pack_genkun.py と同じ鍵）
async function unpack(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  const u8 = new Uint8Array(await res.arrayBuffer());
  let x = 0x6e6b6e67;
  for (let i = 0; i < u8.length; i += 4) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    for (let k = 0; k < 4 && i + k < u8.length; k++) u8[i + k] ^= (x >>> (k * 8)) & 255;
  }
  if ("DecompressionStream" in window) {
    return new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }
  const { gunzipSync } = await import("https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js");
  return gunzipSync(u8).buffer;
}

async function start() {
  if (started) return;
  started = true;
  enter.disabled = true;
  label.textContent = "読み込み中";
  try {
    await build();
  } catch (e) {
    console.error(e);
    label.textContent = "表示できませんでした";
    return;
  }
  if (STILL) return;
  if (reduce) {
    gate.classList.add("out");
    setTimeout(() => gate.remove(), 300);
    return;
  }
  label.textContent = "部屋に入る";
  fill.style.width = "0";
  await iris(stage, () => gate.remove());
}

async function build() {
  [THREE, { GLTFLoader }, { RoomEnvironment }] = await Promise.all([
    import("three"),
    import("three/addons/loaders/GLTFLoader.js"),
    import("three/addons/environments/RoomEnvironment.js"),
  ]);
  const manager = new THREE.LoadingManager();
  manager.onProgress = (_u, done, total) => progress(done / total);
  const info = await (await fetch("room.json")).json();
  const tl = new THREE.TextureLoader(manager);
  const gl = new GLTFLoader(manager);
  const tex = (src, color) =>
    tl.loadAsync(src).then((t) => {
      t.flipY = false;
      t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      return t;
    });

  const [roomGltf, genGltf, lmLamp, lmSky, lmRoom, ...maps] = await Promise.all([
    gl.loadAsync("room.glb"),
    (async () => {
      manager.itemStart("g.bin");
      try {
        return await gl.parseAsync(await unpack("g.bin"), "");
      } finally {
        manager.itemEnd("g.bin");
      }
    })(),
    tex(info.lightmaps.lamp.src, false),
    tex(info.lightmaps.sky.src, false),
    tex(info.lightmaps.room.src, false),
    ...Object.entries(info.materials).filter(([, m]) => m.map).map(([name, m]) => tex(m.map, true).then((t) => [name, t])),
    tex("tex/sky.avif", true).then((t) => ["SKY", t]),
  ]);
  const mapBy = Object.fromEntries(maps);

  // ---- 描画の準備
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: STILL });
  renderer.setPixelRatio(Math.min(devicePixelRatio, STILL ? 2 : 1.75));
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.0;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#11131F");
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.12;

  for (const t of [lmLamp, lmSky, lmRoom]) {
    t.minFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
  }
  for (const t of Object.values(mapBy)) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  }

  // 焼き込んだ光で塗る材質
  const U = {
    lmLamp: { value: lmLamp },
    lmSky: { value: lmSky },
    lmRoom: { value: lmRoom },
    sLamp: { value: info.lightmaps.lamp.scale },
    sSky: { value: info.lightmaps.sky.scale },
    sRoom: { value: info.lightmaps.room.scale },
    wLamp: { value: 1 },
    wSky: { value: 0.05 },
    wRoom: { value: 0 },
    skyTint: { value: new THREE.Color(0.62, 0.74, 1.0) },
    ambient: { value: new THREE.Color(0.004, 0.005, 0.009) },
  };
  // mapTx：模様の [横の倍率, 縦の倍率, 横のずれ, 縦のずれ]（ポスターは4通りの色を横に並べた1枚から1つを見せる）
  // sat：色の濃さ。明るくすると色が抜けて見えるので、ポスターだけ少し濃くする
  const SAT = { POSTER: 1.45 };
  const bakedMat = (map, rep = [1, 1], sat = 1) =>
    new THREE.ShaderMaterial({
      uniforms: { ...U, map: { value: map || null }, mapTx: { value: new THREE.Vector4(rep[0], rep[1], 0, 0) }, sat: { value: sat } },
      defines: map ? { HAS_MAP: "" } : {},
      vertexShader: /* glsl */ `
        attribute vec2 lmUv;
        attribute vec4 vcol;
        uniform vec4 mapTx;
        varying vec2 vUv;
        varying vec2 vLm;
        varying vec3 vCol;
        void main() {
          vUv = uv * mapTx.xy + mapTx.zw; vLm = lmUv; vCol = vcol.rgb;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D lmLamp, lmSky, lmRoom, map;
        uniform float sLamp, sSky, sRoom, wLamp, wSky, wRoom, sat;
        uniform vec3 ambient, skyTint;
        varying vec2 vUv;
        varying vec2 vLm;
        varying vec3 vCol;
        vec3 dec(vec3 c, float s) { return pow(c, vec3(2.2)) * s; }
        void main() {
          vec3 alb = vCol;
          #ifdef HAS_MAP
            alb *= texture2D(map, vUv).rgb;
          #endif
          vec3 L = dec(texture2D(lmLamp, vLm).rgb, sLamp) * wLamp
                 + dec(texture2D(lmSky, vLm).rgb, sSky) * wSky * skyTint
                 + dec(texture2D(lmRoom, vLm).rgb, sRoom) * wRoom + ambient;
          vec3 c = alb * L;
          c = max(mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, sat), 0.0);
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
  const matCache = {};

  const room = roomGltf.scene;
  const hits = [];
  const spots = {};
  let bulb = null;
  const hands = {};
  room.traverse((o) => {
    if (o.name.startsWith("spot_") || o.name === "cam" || o.name === "cam_target") spots[o.name] = o;
    if (!o.isMesh) return;
    const g = o.geometry;
    const name = o.material?.name || "";
    if (name in info.materials) {
      if (g.attributes.uv1) g.setAttribute("lmUv", g.attributes.uv1);
      if (g.attributes.color) g.setAttribute("vcol", g.attributes.color);
      o.material = matCache[name] ||= bakedMat(mapBy[name], info.materials[name].repeat, SAT[name]);
    } else if (name === "SKY") {
      o.material = new THREE.MeshBasicMaterial({ map: mapBy.SKY });
    } else if (name === "BULB") {
      bulb = o;
      o.material = new THREE.MeshBasicMaterial({ color: new THREE.Color("#FFE3A2") });
    } else if (name === "HAND") {
      o.material = new THREE.MeshBasicMaterial({ color: new THREE.Color("#21201C") });
      hands[o.name] = o;
    } else if (name === "HIT") {
      o.material = new THREE.MeshBasicMaterial({ visible: false });
      hits.push(o);
    }
  });
  scene.add(room);
  room.updateMatrixWorld(true);
  const P = (n) => spots[n].getWorldPosition(new THREE.Vector3());

  // ---- 幻くん（机の上、高さ 13cm）
  const gen = genGltf.scene;
  gen.traverse((o) => {
    if (o.isMesh) {
      o.frustumCulled = false;
      if (o.name === "ink_mask" || o.material?.name === "ink_mask") {
        o.material.colorWrite = false;
        o.renderOrder = -1;
      }
      if (o.material) o.material.envMapIntensity = 1;
    }
  });
  const GEN_H = 0.16;
  gen.updateMatrixWorld(true);
  const gbox = new THREE.Box3().setFromObject(gen, true);
  const gH = Math.max(1e-3, gbox.max.y - Math.max(0, gbox.min.y));
  gen.scale.setScalar(GEN_H / gH);
  gen.position.copy(P("spot_genkun"));
  scene.add(gen);
  const genHit = [];
  gen.traverse((o) => o.isMesh && genHit.push(o));

  // 足もとの影
  const shadowTex = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const x = c.getContext("2d");
    const g = x.createRadialGradient(64, 64, 4, 64, 64, 64);
    g.addColorStop(0, "rgba(0,0,0,0.55)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    x.fillStyle = g;
    x.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  })();
  const blob = new THREE.Mesh(
    new THREE.PlaneGeometry(0.11, 0.07),
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, toneMapped: false }),
  );
  blob.rotation.x = -Math.PI / 2;
  blob.position.copy(gen.position).add(new THREE.Vector3(0, 0.0012, 0));
  scene.add(blob);

  // 幻くんを照らす光（焼き込みと同じ向き）
  const lampLight = new THREE.PointLight(0xffb870, 0.9, 0, 2);
  lampLight.position.copy(P("spot_bulb"));
  scene.add(lampLight);
  const moonLight = new THREE.DirectionalLight(0x9eb1ff, 0.6);
  moonLight.position.copy(P("spot_window"));
  moonLight.target.position.copy(gen.position);
  scene.add(moonLight, moonLight.target);
  const hemi = new THREE.HemisphereLight(0x304384, 0x3e332e, 0.25);
  scene.add(hemi);
  const ceilLight = new THREE.PointLight(0xffe6c7, 0, 0, 2); // 天井の灯り（build_room.py の roomlight と同じ所）
  ceilLight.position.set(0, 2.47, 0.1);
  scene.add(ceilLight);

  // ---- 動き
  const mixer = new THREE.AnimationMixer(gen);
  const acts = Object.fromEntries(genGltf.animations.map((c) => [c.name, mixer.clipAction(c)]));
  let current = acts.Idle;
  current?.play();
  function playOnce(name) {
    const a = acts[name];
    if (!a || a === current) return;
    walk.path = [];
    heading.to = faceCam();
    a.reset();
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = true;
    a.play();
    current.crossFadeTo(a, 0.2, false);
    current = a;
  }
  mixer.addEventListener("finished", (e) => {
    if (e.action !== acts.Idle) {
      acts.Idle.reset().play();
      e.action.crossFadeTo(acts.Idle, 0.25, false);
      current = acts.Idle;
    }
  });
  const pokes = ["Wave", "Jump"];
  let pokeN = 0;

  // ---- 机の上を歩く（押した所へ／しばらく放っておくと自分で）
  // 机と物の位置は scripts/build_room.py と同じ（Blender の x, y を three の x, -z に）
  const deskY = gen.position.y;
  const DESK = { x0: -0.62, x1: 0.86, z0: -1.26, z1: -0.66 };
  const AREA = { x0: -0.56, x1: 0.8, z0: -1.19, z1: -0.72 }; // 幻くんの足もとが机からはみ出さない範囲
  const WANDER = { x0: -0.3, x1: 0.45, z0: -1.1, z1: -0.76 }; // ひとりで歩くのは、いつもの画面に入る所だけ
  const OBST = [
    [-0.42, -1.07, 0.21], // 本の山
    [-0.13, -0.98, 0.105], // インク瓶
    [0.565, -0.8, 0.12], // マグカップ
    [0.6, -1.12, 0.135], // あかりの台
    [0.36, -1.12, 0.1], // 目覚まし時計
  ];
  const SPEED = 0.07; // 秒速 7cm
  const clamp = THREE.MathUtils.clamp;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const inArea = (x, z) => x >= AREA.x0 && x <= AREA.x1 && z >= AREA.z0 && z <= AREA.z1;
  const blocked = (x, z) => OBST.some(([ox, oz, r]) => Math.hypot(x - ox, z - oz) < r);
  const walk = { path: [], idle: 0, next: 6 };
  const camAt = P("cam");
  function faceCam() {
    return Math.atan2(camAt.x - gen.position.x, camAt.z - gen.position.z);
  }
  gen.rotation.y = faceCam(); // はじめは読者のほうを向く
  const heading = { cur: gen.rotation.y, to: gen.rotation.y };

  // 物の上を押されたら、その物の幻くん側のすぐ外へ
  function free(x, z) {
    x = clamp(x, AREA.x0, AREA.x1);
    z = clamp(z, AREA.z0, AREA.z1);
    const hit = OBST.find(([ox, oz, r]) => Math.hypot(x - ox, z - oz) < r);
    if (!hit) return blocked(x, z) ? null : [x, z];
    const [ox, oz, r] = hit;
    const base = Math.atan2(gen.position.x - ox, gen.position.z - oz);
    for (const da of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.3, -2.3, Math.PI]) {
      const px = ox + Math.sin(base + da) * (r + 0.002);
      const pz = oz + Math.cos(base + da) * (r + 0.002);
      if (inArea(px, pz) && !blocked(px, pz)) return [px, pz];
    }
    return null;
  }
  // まっすぐ行けないときは、物の横を回る
  function plan(a, b, depth = 0) {
    for (const [ox, oz, r] of OBST) {
      const sx = b[0] - a[0], sz = b[1] - a[1];
      const t = clamp(((ox - a[0]) * sx + (oz - a[1]) * sz) / (sx * sx + sz * sz || 1e-9), 0, 1);
      let nx = a[0] + sx * t - ox, nz = a[1] + sz * t - oz;
      let d = Math.hypot(nx, nz);
      if (d >= r || t <= 0 || t >= 1) continue;
      if (depth > 2) return null;
      if (d < 1e-4) [nx, nz, d] = [-sz, sx, Math.hypot(sx, sz)];
      for (const side of [1, -1]) {
        const w = [ox + (nx / d) * r * 1.25 * side, oz + (nz / d) * r * 1.25 * side];
        if (!inArea(...w) || blocked(...w)) continue;
        const p1 = plan(a, w, depth + 1), p2 = p1 && plan(w, b, depth + 1);
        if (p2) return [...p1, ...p2];
      }
      return null;
    }
    return [b];
  }
  function walkTo(x, z) {
    const to = free(x, z);
    if (!to) return false;
    const from = [gen.position.x, gen.position.z];
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 0.03) return false;
    const path = plan(from, to);
    if (!path) return false;
    walk.path = path;
    if (current !== acts.Walk && acts.Walk) {
      acts.Walk.reset().play();
      current.crossFadeTo(acts.Walk, 0.25, false);
      current = acts.Walk;
    }
    return true;
  }
  function arrive() {
    acts.Idle.reset().play();
    current.crossFadeTo(acts.Idle, 0.3, false);
    current = acts.Idle;
    heading.to = faceCam();
  }
  function wander() {
    for (let i = 0; i < 12; i++) {
      const x = WANDER.x0 + Math.random() * (WANDER.x1 - WANDER.x0);
      const z = WANDER.z0 + Math.random() * (WANDER.z1 - WANDER.z0);
      if (Math.hypot(x - gen.position.x, z - gen.position.z) > 0.12 && walkTo(x, z)) return;
    }
  }
  function stepWalk(dt) {
    if (walk.path.length) {
      const [tx, tz] = walk.path[0];
      const dx = tx - gen.position.x, dz = tz - gen.position.z, d = Math.hypot(dx, dz);
      heading.to = Math.atan2(dx, dz);
      // 向きが大きく違う間は、その場で向きを変える
      const v = SPEED * dt * clamp(1.5 - Math.abs(wrap(heading.to - heading.cur)) * 1.5, 0, 1);
      if (d <= v) {
        gen.position.x = tx;
        gen.position.z = tz;
        walk.path.shift();
        if (!walk.path.length) arrive();
      } else {
        gen.position.x += (dx / d) * v;
        gen.position.z += (dz / d) * v;
      }
    } else if (current === acts.Idle && !reduce) {
      walk.idle += dt;
      if (walk.idle > walk.next) {
        walk.idle = 0;
        walk.next = 7 + Math.random() * 8;
        wander();
      }
    }
    heading.cur += wrap(heading.to - heading.cur) * (1 - Math.exp(-dt * 7));
    gen.rotation.y = heading.cur;
    blob.position.x = gen.position.x;
    blob.position.z = gen.position.z;
    blob.rotation.z = heading.cur;
    moonLight.target.position.copy(gen.position);
  }
  // 机の上のどこを押したか（机の面の高さで受ける）
  function deskPoint() {
    const o = ray.ray.origin, d = ray.ray.direction;
    if (d.y >= -1e-4) return null;
    const t = (deskY - o.y) / d.y;
    const x = o.x + d.x * t, z = o.z + d.z * t;
    return x > DESK.x0 && x < DESK.x1 && z > DESK.z0 && z < DESK.z1 ? [x, z] : null;
  }

  // ---- 目：キャラクターシートの基本の顔（幻くん20261202 の左）。歩く・手を振るときも同じ顔
  // 値は [瞳の中心 x, y（目の骨の中）, 大きさの倍率]。部屋のカメラから見て、左右とも手本と同じ
  // 「白目の左上（中心から横 -0.45・縦 +0.36。白目の半分の幅・高さを 1 として）、白目の幅の 0.48」になるよう測って決めた
  const GAZE = { L: [-0.0345, 0.0449, 0.8465], R: [-0.0433, 0.0388, 1.0163] };
  const ROLL = { L: 6.6, R: -6.2 }; // 白目の傾きの直し（度）。モデルのままだと、上が内側へ寄って見える
  // 瞳はモデルのものを隠し、白目の面に貼りつく丸を描き直す（どこへ動かしても丸く見えるように）
  const eyeRay = new THREE.Raycaster();
  const RING = new THREE.RingGeometry(0, 1, 32, 3).attributes.position.array.slice(); // 単位円の点
  // シートのインクブラック。白目より手前に描く
  const pupilMat = new THREE.MeshBasicMaterial({ color: "#111111", polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  const eyes = ["L", "R"].map((k) => {
    const pupil = gen.getObjectByName(`pupil_${k}`);
    const white = gen.getObjectByName(`GEN_eye_${k}`);
    const disc = gen.getObjectByName(`GEN_pupil_${k}`);
    if (!pupil || !white || !disc) return null;
    if (white.material) {
      white.material = white.material.clone();
      white.material.color.set("#FFFFFF");
      white.material.emissive = new THREE.Color("#FFFFFF");
      white.material.emissiveIntensity = 0.22;
    }
    // 白目を、読者から見てまっすぐ立つよう、見る向きを軸に回す（モデルのままだと斜めに見える）
    const q0 = white.quaternion.clone();
    gen.updateMatrixWorld(true);
    const view = pupil.parent.worldToLocal(camAt.clone()).normalize();
    // 白目の面の高さを、目の骨の中の格子に測っておく（白目を回したら測り直す）
    const probe = new THREE.Mesh(white.geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const N = 64;
    const hz = new Float32Array((N + 1) * (N + 1));
    const bb = new THREE.Box3();
    const o = new THREE.Vector3(), down = new THREE.Vector3(0, 0, -1);
    function setRoll(deg) {
      white.quaternion.setFromAxisAngle(view, THREE.MathUtils.degToRad(deg)).multiply(q0);
      probe.position.copy(white.position);
      probe.quaternion.copy(white.quaternion);
      probe.scale.copy(white.scale);
      probe.updateMatrixWorld(true);
      bb.setFromObject(probe, true);
      hz.fill(bb.min.z);
      for (let j = 0; j <= N; j++) {
        for (let i = 0; i <= N; i++) {
          o.set(bb.min.x + ((bb.max.x - bb.min.x) * i) / N, bb.min.y + ((bb.max.y - bb.min.y) * j) / N, bb.max.z + 1);
          eyeRay.set(o, down);
          const h = eyeRay.intersectObject(probe, false)[0];
          if (h) hz[j * (N + 1) + i] = h.point.z;
        }
      }
    }
    setRoll(ROLL[k]);
    const height = (x, y) => {
      const fx = clamp(((x - bb.min.x) / (bb.max.x - bb.min.x)) * N, 0, N - 1e-4);
      const fy = clamp(((y - bb.min.y) / (bb.max.y - bb.min.y)) * N, 0, N - 1e-4);
      const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, w = N + 1;
      const a = hz[j * w + i], b = hz[j * w + i + 1], c = hz[(j + 1) * w + i], d = hz[(j + 1) * w + i + 1];
      return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
    };
    // Idle の最初のコマで、元の瞳の大きさ（目の骨の中）を測る
    acts.Idle && mixer.setTime(0);
    disc.updateMatrix();
    const toEye = new THREE.Matrix4().compose(pupil.position, pupil.quaternion, pupil.scale).multiply(disc.matrix);
    const box = new THREE.Box3();
    const pa = disc.geometry.attributes.position;
    for (let n = 0; n < pa.count; n++) box.expandByPoint(o.fromBufferAttribute(pa, n).applyMatrix4(toEye));
    const r0 = (box.max.x - box.min.x + box.max.y - box.min.y) / 4;
    disc.visible = false;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(RING.length), 3));
    geo.setIndex(new THREE.RingGeometry(0, 1, 32, 3).index);
    const dot = new THREE.Mesh(geo, pupilMat);
    dot.frustumCulled = false;
    pupil.parent.add(dot);
    genHit.push(dot);
    return { k, pupil, dot, height, r0, s0: pupil.scale.x, key: "", setRoll };
  }).filter(Boolean);
  function applyGaze() {
    for (const e of eyes) {
      const [gx, gy, gs = 1] = GAZE[e.k];
      const b = e.pupil;
      // 瞳の位置はどの動きでもシートの顔のまま。大きさの変化（びっくり等）だけ動きに合わせる
      const x = gx;
      const y = gy;
      const r = e.r0 * gs * (b.scale.x / e.s0);
      const key = `${x.toFixed(4)} ${y.toFixed(4)} ${r.toFixed(4)}`;
      if (key === e.key) continue;
      e.key = key;
      const pos = e.dot.geometry.attributes.position;
      const lift = 0.003;
      for (let n = 0; n < pos.count; n++) {
        const px = x + RING[n * 3] * r, py = y + RING[n * 3 + 1] * r;
        pos.setXYZ(n, px, py, e.height(px, py) + lift);
      }
      pos.needsUpdate = true;
      e.dot.geometry.computeBoundingSphere();
    }
  }

  // ---- あかりの点け消し
  const lamp = { on: 1, from: 1, to: 1, t0: 0 };
  function toggleLamp() {
    lamp.from = lamp.on;
    lamp.to = lamp.to > 0.5 ? 0 : 1;
    lamp.t0 = performance.now();
  }
  function applyLamp(now) {
    const k = reduce ? 1 : Math.min(1, (now - lamp.t0) / 250);
    const e = 1 - (1 - k) * (1 - k);
    lamp.on = lamp.from + (lamp.to - lamp.from) * e;
    const on = lamp.on;
    U.wLamp.value = 1.3 * on;
    U.wSky.value = 0.1 - 0.05 * on;
    lampLight.intensity = 0.55 * on;
    moonLight.intensity = 0.9 - 0.5 * on;
    bulb?.material.color.set("#FFE3A2").multiplyScalar(0.25 + 3.5 * on);
    // 目が慣れる：あかりを消すと少し明るく見せる。天井の灯りが点いているときは戻す
    renderer.toneMappingExposure = (1.9 - 0.8 * on) * (1 - 0.5 * ceil.on);
  }

  // ---- 天井の灯り（後ろの壁のスイッチ）
  const ceil = { on: 0, from: 0, to: 0, t0: 0 };
  function toggleCeil() {
    ceil.from = ceil.on;
    ceil.to = ceil.to > 0.5 ? 0 : 1;
    ceil.t0 = performance.now();
  }
  function applyCeil(now) {
    const k = reduce ? 1 : Math.min(1, (now - ceil.t0) / 250);
    ceil.on = ceil.from + (ceil.to - ceil.from) * (1 - (1 - k) * (1 - k));
    // 消えていても、後ろを向くとドアのすき間から入る程度の明かりで壁が見える
    const back = (1 - Math.cos(look.yaw)) / 2;
    U.wRoom.value = ROOM_W * (ceil.on + 0.025 * back * (1 - ceil.on));
    ceilLight.intensity = 2.2 * ceil.on;
    hemi.intensity = 0.25 + 0.35 * ceil.on;
  }
  const ROOM_W = 1;

  // ---- 机の上の目覚まし時計（今の時刻）。押すと針がくるくる回って、今の時刻に戻る
  const spin = { t0: -1e9 };
  const SPIN_MS = 1400;
  function setClock(now = performance.now()) {
    const d = new Date();
    const m = d.getMinutes() + d.getSeconds() / 60;
    const h = (d.getHours() % 12) + m / 60;
    const k = Math.min(1, (now - spin.t0) / SPIN_MS);
    const e = k < 1 ? 1 - (1 - k) ** 3 : 1; // ゆっくり止まる
    const extra = k < 1 ? e * Math.PI * 2 : 0;
    if (hands.clock_min) hands.clock_min.rotation.z = -(m / 60) * Math.PI * 2 - extra * 3;
    if (hands.clock_hour) hands.clock_hour.rotation.z = -(h / 12) * Math.PI * 2 - extra;
  }

  // ---- カメラ：ぐるっと一周回せる。回すときは小さな輪の上を動き、後ろの壁も離れて見られる
  const camera = new THREE.PerspectiveCamera(36, 1, 0.02, 30);
  const camPos = P("cam");
  const camTarget = P("cam_target");
  const baseDir = camTarget.clone().sub(camPos).normalize();
  const baseYaw = Math.atan2(baseDir.x, -baseDir.z);
  const basePitch = Math.asin(baseDir.y);
  const look = { yaw: 0, pitch: 0, ty: 0, tp: 0 };
  const LIM = { pitch: 0.18 };
  const ORBIT = 0.6; // カメラが回る輪の半径（m）
  const pivot = camPos.clone().add(new THREE.Vector3(Math.sin(baseYaw), 0, -Math.cos(baseYaw)).multiplyScalar(ORBIT));

  function resize() {
    const w = STILL_SIZE ? +STILL_SIZE[1] : stage.clientWidth;
    const h = STILL_SIZE ? +STILL_SIZE[2] : stage.clientHeight;
    if (STILL_SIZE) renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // 横の見える幅を保つ（縦長の画面では縦の画角を広げ、少し下がる）
    const narrow = THREE.MathUtils.clamp((1 - camera.aspect) * 50, 0, 12); // 縦長は少し寄る
    const hfov = (62 - narrow) * (Math.PI / 180);
    const vfov = 2 * Math.atan(Math.tan(hfov / 2) / camera.aspect);
    camera.fov = THREE.MathUtils.clamp((vfov * 180) / Math.PI, 30, 72);
    camera.updateProjectionMatrix();
    need = true;
  }
  new ResizeObserver(resize).observe(stage);

  function aim() {
    const yaw = baseYaw + look.yaw;
    // 縦長の画面では少し上を向き、机の下の暗がりより窓と月を入れる
    const tilt = THREE.MathUtils.clamp((1 - camera.aspect) * 0.6, 0, 0.14);
    // 後ろを向くほど目線を上げる（机ではなく、壁のポスターとドアを入れる）
    const back = (1 - Math.cos(look.yaw)) / 2;
    const pitch = basePitch + tilt * (1 - back) + 0.2 * back + look.pitch;
    const dir = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    camera.position.copy(pivot).add(new THREE.Vector3(-Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(ORBIT));
    camera.lookAt(camera.position.clone().add(dir));
  }

  // ---- 操作：ドラッグで見回す、押すと反応
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let drag = null;
  let hover = null;

  function pick(ev) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const g = ray.intersectObjects(genHit, false)[0];
    const h = ray.intersectObjects(hits, false)[0];
    if (g && (!h || g.distance <= h.distance + 0.02)) return "genkun";
    return h ? h.object.name : null;
  }
  // 名前の吹き出し。指の下から外れたとき（部屋が動いた・記事をスクロールした）と、指が止まって少したったら消す
  const TIP_MS = 2500;
  let tipAt = null;
  function hideTip() {
    tip.hidden = true;
    tipAt = null;
  }
  function showTip(name, ev) {
    const link = LINKS[name];
    if (!link) {
      hideTip();
      return;
    }
    tipAt = { clientX: ev.clientX, clientY: ev.clientY, name, t: performance.now() };
    tip.textContent = link.label;
    tip.hidden = false;
    const r = stage.getBoundingClientRect();
    const x = Math.min(ev.clientX - r.left + 14, r.width - tip.offsetWidth - 8);
    const y = Math.max(8, ev.clientY - r.top - 36);
    tip.style.transform = `translate(${x}px, ${y}px)`;
  }

  canvas.addEventListener("pointerdown", (ev) => {
    walk.idle = 0;
    drag = { x: ev.clientX, y: ev.clientY, yaw: look.ty, pitch: look.tp, moved: false, id: ev.pointerId };
  });
  window.addEventListener("pointermove", (ev) => {
    if (drag && ev.pointerId === drag.id) {
      const dx = ev.clientX - drag.x;
      const dy = ev.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
      if (drag.moved) {
        const s = 2.2 / stage.clientWidth;
        // 部屋をつかんで動かす向き（右へドラッグすると左側が見える）。横は画面2枚分ほどで一周
        look.ty = drag.yaw - dx * (3.4 / stage.clientWidth);
        if (ev.pointerType === "mouse") look.tp = THREE.MathUtils.clamp(drag.pitch + dy * s, -LIM.pitch, LIM.pitch);
        hideTip();
        return;
      }
    }
    if (ev.pointerType !== "mouse" || ev.target !== canvas) {
      hideTip();
      return;
    }
    hover = pick(ev);
    const onDesk = !hover && deskPoint();
    canvas.style.cursor = hover || onDesk ? "pointer" : drag?.moved ? "grabbing" : "grab";
    showTip(hover, ev);
  });
  window.addEventListener("pointerup", (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const moved = drag.moved;
    drag = null;
    if (moved) return;
    const hit = pick(ev);
    if (LINKS[hit]) {
      hideTip();
      window.open(LINKS[hit].href, "_top");
    } else if (hit === "genkun") {
      playOnce(pokes[pokeN++ % pokes.length]);
    } else if (hit === "hit_bottle") {
      playOnce("Swim");
    } else if (hit === "hit_lamp" || hit === "hit_shade") {
      toggleLamp();
    } else if (hit === "hit_switch") {
      toggleCeil();
    } else if (hit === "hit_clock") {
      spin.t0 = performance.now();
      playOnce("Jump");
    } else if (hit === "hit_mug") {
      fx.steam();
    } else if (hit === "hit_window") {
      fx.star();
    } else if (hit === "hit_bed") {
      fx.zzz();
    } else if (hit === "hit_poster") {
      posterK = (posterK + 1) % 4;
      if (matCache.POSTER) matCache.POSTER.uniforms.mapTx.value.z = posterK * 0.25;
    } else {
      const p = deskPoint();
      if (p) walkTo(...p);
    }
  });
  canvas.addEventListener("pointercancel", () => (drag = null));
  canvas.addEventListener("pointerleave", hideTip);
  canvas.addEventListener("wheel", hideTip, { passive: true });
  // 記事へ移って戻ったとき・ほかのタブへ移ったときに残さない
  for (const t of ["blur", "pagehide", "pageshow"]) window.addEventListener(t, hideTip);
  document.addEventListener("visibilitychange", hideTip);

  // ---- 押したときの小さな演出（湯気・流れ星・寝息）
  let posterK = 0;
  const fx = (() => {
    const list = [];
    const canvasTex = (w, h, draw) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      draw(c.getContext("2d"), w, h);
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      return t;
    };
    const puffTex = canvasTex(64, 64, (x) => {
      const g = x.createRadialGradient(32, 32, 2, 32, 32, 32);
      g.addColorStop(0, "rgba(255,255,255,0.9)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      x.fillStyle = g;
      x.fillRect(0, 0, 64, 64);
    });
    const zTex = canvasTex(64, 64, (x) => {
      x.fillStyle = "#3A5BC7"; // indigo 11
      x.font = "700 52px system-ui, sans-serif";
      x.textAlign = "center";
      x.textBaseline = "middle";
      x.fillText("Z", 32, 34);
    });
    const starTex = canvasTex(256, 16, (x, w, h) => {
      const g = x.createLinearGradient(0, 0, w, 0);
      g.addColorStop(0, "rgba(255,255,255,0)");
      g.addColorStop(0.85, "rgba(220,232,255,0.8)");
      g.addColorStop(1, "rgba(255,255,255,1)");
      x.fillStyle = g;
      x.beginPath();
      x.moveTo(0, h / 2);
      x.lineTo(w - 4, h / 2 - 3);
      x.arc(w - 4, h / 2, 3, -Math.PI / 2, Math.PI / 2);
      x.closePath();
      x.fill();
    });
    function add(o, life, update) {
      scene.add(o);
      list.push({ o, life, t: 0, update });
    }
    function sprite(tex, size, opacity) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, opacity, toneMapped: false }));
      s.scale.setScalar(size);
      return s;
    }
    return {
      steam() {
        const at = P("spot_mug");
        for (let i = 0; i < 6; i++) {
          const s = sprite(puffTex, 0.04, 0);
          const sway = Math.random() * 6;
          add(s, 3, (k, o) => {
            const t = Math.max(0, k * 3 - i * 0.25) / 1.6;
            o.position.set(at.x + Math.sin(sway + t * 5) * 0.015, at.y + t * 0.2, at.z);
            o.scale.setScalar(0.04 + t * 0.09);
            o.material.opacity = t > 0 && t < 1 ? 0.8 * Math.sin(t * Math.PI) : 0;
          });
        }
      },
      zzz() {
        const at = P("spot_pillow");
        for (let i = 0; i < 3; i++) {
          const s = sprite(zTex, 0.08, 0);
          add(s, 3, (k, o) => {
            const t = Math.max(0, k * 3 - i * 0.5) / 2;
            o.position.set(at.x - t * 0.28, at.y + t * 0.3, at.z + Math.sin(t * 4 + i) * 0.03);
            o.scale.setScalar(0.06 + t * 0.07);
            o.material.opacity = t > 0 && t < 1 ? Math.min(1, Math.sin(t * Math.PI) * 1.6) : 0;
          });
        }
      },
      star() {
        // 窓の外の空（build_room.py の sky の板の少し手前）を、左上から右下へ
        const m = new THREE.Mesh(
          new THREE.PlaneGeometry(0.9, 0.05),
          new THREE.MeshBasicMaterial({ map: starTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
        );
        const a = new THREE.Vector3(-1.0 + Math.random() * 0.4, 1.72 + Math.random() * 0.08, -3.5);
        const b = a.clone().add(new THREE.Vector3(1.6, -0.42, 0));
        m.rotation.z = Math.atan2(b.y - a.y, b.x - a.x);
        add(m, 0.9, (k, o) => {
          o.position.lerpVectors(a, b, k);
          o.material.opacity = Math.min(1, Math.sin(k * Math.PI) * 1.8);
        });
      },
      step(dt) {
        for (let i = list.length - 1; i >= 0; i--) {
          const f = list[i];
          f.t += dt;
          const k = Math.min(1, f.t / f.life);
          f.update(k, f.o);
          if (k >= 1) {
            scene.remove(f.o);
            f.o.material.dispose();
            if (!f.o.isSprite) f.o.geometry.dispose();
            list.splice(i, 1);
          }
        }
      },
    };
  })();

  // ---- 見えている間だけ描く
  let visible = true;
  let need = true;
  new IntersectionObserver((es) => (visible = es[0].isIntersecting)).observe(canvas);

  const clock = new THREE.Clock();
  let lastClock = 0;
  // 調整用（コンソールから明るさを試す）
  window.__room = { U, renderer, lampLight, moonLight, hemi, gen, camera, scene, render: () => renderer.render(scene, camera), walkTo, GAZE, applyGaze, stepWalk, mixer, eyes, walk };
  resize();
  aim();
  setClock();
  applyCeil(performance.now());
  applyLamp(performance.now());

  if (STILL) {
    mixer.update(0.4);
    applyGaze();
    renderer.render(scene, camera);
    const save = params.get("save");
    if (save) {
      const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
      const res = await fetch(`/__save?name=${encodeURIComponent(save)}`, { method: "POST", body: blob });
      document.title = res.ok ? `saved ${save}` : `save failed ${res.status}`;
    }
    window.__ready = true;
    return;
  }

  // 1コマ目を描いてから、入口を外す
  renderer.compile(scene, camera);
  renderer.render(scene, camera);

  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.1);
    if (!visible || document.hidden) return;
    const now = performance.now();
    if (now - lastClock > 1000 || now - spin.t0 < SPIN_MS + 100) {
      setClock(now);
      lastClock = now;
    }
    applyLamp(now);
    applyCeil(now);
    const k = reduce ? 1 : 1 - Math.exp(-dt * 10);
    look.yaw += (look.ty - look.yaw) * k;
    look.pitch += (look.tp - look.pitch) * k;
    aim();
    mixer.update(dt);
    applyGaze();
    stepWalk(dt);
    fx.step(dt);
    if (tipAt && (now - tipAt.t > TIP_MS || pick(tipAt) !== tipAt.name)) hideTip();
    renderer.render(scene, camera);
  });
}
