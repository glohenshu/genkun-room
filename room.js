// 幻くんの部屋
// 部屋は Blender で光を焼き込んだもの（scripts/build_room.py）。光は2枚：lamp＝机のあかり、sky＝窓の外。
// ページでは「色 × (あかり × 点き具合 + 窓の光)」で塗る。幻くんだけはその場の光で照らす。
// three.js は「部屋に入る」を押してから読む（記事を開いただけでは止め絵だけ）
let THREE, GLTFLoader, RoomEnvironment;

const params = new URLSearchParams(location.search);
const STILL = params.has("still"); // 止め絵を撮るとき：入口を出さず、1コマ描いて止まる
// ?still=1280x960 で描く大きさを決める。&save=wide で scripts/still_server.py に送って保存する
const STILL_SIZE = (params.get("still") || "").match(/^(\d+)x(\d+)$/);
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

// 押すと GLO のページへ移るもの
const LINKS = {
  hit_shelf: { href: "https://renaissance-media.jp/list/ranking", label: "人気記事ランキング" },
};

const $ = (id) => document.getElementById(id);
const stage = $("stage");
const canvas = $("gl");
const gate = $("gate");
const enter = $("enter");
const tip = $("tip");
const fill = $("fill");
const label = $("enterLabel");

// ---- 止め絵（横長と縦長）
const still = $("still");
function pickStill() {
  const r = stage.clientWidth / Math.max(1, stage.clientHeight);
  still.src = r < 0.9 ? "still_tall.avif" : "still_wide.avif";
}
if (!STILL) pickStill();
still.addEventListener("error", () => still.removeAttribute("src"));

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
  gate?.classList.add("out");
  setTimeout(() => gate?.remove(), 300);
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

  const [roomGltf, genGltf, lmLamp, lmSky, ...maps] = await Promise.all([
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

  for (const t of [lmLamp, lmSky]) {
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
    sLamp: { value: info.lightmaps.lamp.scale },
    sSky: { value: info.lightmaps.sky.scale },
    wLamp: { value: 1 },
    wSky: { value: 0.05 },
    skyTint: { value: new THREE.Color(0.62, 0.74, 1.0) },
    ambient: { value: new THREE.Color(0.004, 0.005, 0.009) },
  };
  const bakedMat = (map) =>
    new THREE.ShaderMaterial({
      uniforms: { ...U, map: { value: map || null } },
      defines: map ? { HAS_MAP: "" } : {},
      vertexShader: /* glsl */ `
        attribute vec2 lmUv;
        attribute vec4 vcol;
        varying vec2 vUv;
        varying vec2 vLm;
        varying vec3 vCol;
        void main() {
          vUv = uv; vLm = lmUv; vCol = vcol.rgb;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D lmLamp, lmSky, map;
        uniform float sLamp, sSky, wLamp, wSky;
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
                 + dec(texture2D(lmSky, vLm).rgb, sSky) * wSky * skyTint + ambient;
          gl_FragColor = vec4(alb * L, 1.0);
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
      o.material = matCache[name] ||= bakedMat(mapBy[name]);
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
  gen.rotation.y = -0.12;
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

  // ---- 動き
  const mixer = new THREE.AnimationMixer(gen);
  const acts = Object.fromEntries(genGltf.animations.map((c) => [c.name, mixer.clipAction(c)]));
  let current = acts.Idle;
  current?.play();
  function playOnce(name) {
    const a = acts[name];
    if (!a || a === current) return;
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
    // 目が慣れる：あかりを消すと少し明るく見せる
    renderer.toneMappingExposure = 1.9 - 0.8 * on;
  }

  // ---- 時計（今の時刻）
  function setClock() {
    const d = new Date();
    const m = d.getMinutes() + d.getSeconds() / 60;
    const h = (d.getHours() % 12) + m / 60;
    if (hands.clock_min) hands.clock_min.rotation.z = -(m / 60) * Math.PI * 2;
    if (hands.clock_hour) hands.clock_hour.rotation.z = -(h / 12) * Math.PI * 2;
  }

  // ---- カメラ：決まった位置から首を振るだけ
  const camera = new THREE.PerspectiveCamera(36, 1, 0.02, 30);
  const camPos = P("cam");
  const camTarget = P("cam_target");
  const baseDir = camTarget.clone().sub(camPos).normalize();
  const baseYaw = Math.atan2(baseDir.x, -baseDir.z);
  const basePitch = Math.asin(baseDir.y);
  const look = { yaw: 0, pitch: 0, ty: 0, tp: 0 };
  const LIM = { yaw: 0.55, pitch: 0.18 };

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
    if (!STILL) pickStill();
    need = true;
  }
  new ResizeObserver(resize).observe(stage);

  function aim() {
    const yaw = baseYaw + look.yaw;
    // 縦長の画面では少し上を向き、机の下の暗がりより窓と月を入れる
    const tilt = THREE.MathUtils.clamp((1 - camera.aspect) * 0.6, 0, 0.14);
    const pitch = basePitch + tilt + look.pitch;
    const dir = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    camera.position.copy(camPos);
    camera.lookAt(camPos.clone().add(dir));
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
  function showTip(name, ev) {
    const link = LINKS[name];
    if (!link) {
      tip.hidden = true;
      return;
    }
    tip.textContent = link.label;
    tip.hidden = false;
    const r = stage.getBoundingClientRect();
    const x = Math.min(ev.clientX - r.left + 14, r.width - tip.offsetWidth - 8);
    const y = Math.max(8, ev.clientY - r.top - 36);
    tip.style.transform = `translate(${x}px, ${y}px)`;
  }

  canvas.addEventListener("pointerdown", (ev) => {
    drag = { x: ev.clientX, y: ev.clientY, yaw: look.ty, pitch: look.tp, moved: false, id: ev.pointerId };
  });
  window.addEventListener("pointermove", (ev) => {
    if (drag && ev.pointerId === drag.id) {
      const dx = ev.clientX - drag.x;
      const dy = ev.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
      if (drag.moved) {
        const s = 2.2 / stage.clientWidth;
        // 部屋をつかんで動かす向き（右へドラッグすると左側が見える）
        look.ty = THREE.MathUtils.clamp(drag.yaw - dx * s, -LIM.yaw, LIM.yaw);
        if (ev.pointerType === "mouse") look.tp = THREE.MathUtils.clamp(drag.pitch + dy * s, -LIM.pitch, LIM.pitch);
        tip.hidden = true;
        return;
      }
    }
    if (ev.pointerType !== "mouse" || ev.target !== canvas) {
      tip.hidden = true;
      return;
    }
    hover = pick(ev);
    canvas.style.cursor = hover ? "pointer" : drag?.moved ? "grabbing" : "grab";
    showTip(hover, ev);
  });
  window.addEventListener("pointerup", (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const moved = drag.moved;
    drag = null;
    if (moved) return;
    const hit = pick(ev);
    if (!hit) return;
    if (LINKS[hit]) {
      window.open(LINKS[hit].href, "_top");
    } else if (hit === "genkun") {
      playOnce(pokes[pokeN++ % pokes.length]);
    } else if (hit === "hit_bottle") {
      playOnce("Swim");
    } else if (hit === "hit_lamp" || hit === "hit_shade") {
      toggleLamp();
    }
  });
  canvas.addEventListener("pointercancel", () => (drag = null));
  canvas.addEventListener("pointerleave", () => (tip.hidden = true));

  // ---- 見えている間だけ描く
  let visible = true;
  let need = true;
  new IntersectionObserver((es) => (visible = es[0].isIntersecting)).observe(canvas);

  const clock = new THREE.Clock();
  let lastClock = 0;
  // 調整用（コンソールから明るさを試す）
  window.__room = { U, renderer, lampLight, moonLight, hemi, gen, camera, scene, render: () => renderer.render(scene, camera) };
  resize();
  aim();
  setClock();
  applyLamp(performance.now());

  if (STILL) {
    mixer.update(0.4);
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
    if (now - lastClock > 1000) {
      setClock();
      lastClock = now;
    }
    applyLamp(now);
    const k = reduce ? 1 : 1 - Math.exp(-dt * 10);
    look.yaw += (look.ty - look.yaw) * k;
    look.pitch += (look.tp - look.pitch) * k;
    aim();
    mixer.update(dt);
    renderer.render(scene, camera);
  });
}
