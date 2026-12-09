const canvas = document.getElementById("map");
const ctx = canvas.getContext("2d");
const keys = {};
let state = null;
let tab = "mapping";
let draft = [];
let clickGoal = null;
let preview = null;
let shown = new Image();
let shownReady = false;
let imgSeq = -1;
let loadingSeq = -1;
let holdMap = null;
let zoom = 1;
let panX = 0;
let panY = 0;
let showCost = true;
let learnClick = "goal";
let dogDrag = false;
let obDrag = -1;
let obSent = 0;
let skipClick = false;
let dogSeq = 0;
let dragNote = "";
let dragNoteUntil = 0;
let costImg = new Image();
let costReady = false;
let costSeq = -1;
let costLoading = -1;
let costCount = 0;
let heat = null;
let hctx = null;
let anim = null;
let animating = false;
let playToken = 0;
let obstacleRev = -1;
let mapPick = "";

function $(id) { return document.getElementById(id); }

document.querySelectorAll("nav button").forEach((btn) => {
  btn.addEventListener("click", () => {
    tab = btn.dataset.tab;
    document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b === btn));
    ["mapping", "annotate", "nav", "mission", "learn"].forEach((name) => {
      $("panel-" + name).classList.toggle("hidden", name !== tab);
    });
    draft = [];
    syncCloudView();
    document.body.classList.toggle("drag-dog", tab === "learn" && learnClick === "dog");
    if (tab === "annotate" && state && state.map && shownReady) {
      holdMap = { meta: state.map, image: shown };
    } else {
      holdMap = null;
    }
    requestAnimationFrame(() => {
      draw();
      if (tab === "mapping" && typeof paintCloud === "function") paintCloud(lastAcc, lastLive);
    });
  });
});

async function post(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return res.json();
}

$("estop").onclick = () => post("/api/estop", { on: true });
$("clear-estop").onclick = () => post("/api/estop", { on: false });
$("arm-teleop").onclick = () => post("/api/teleop", { on: true, speed: Number($("speed").value) });
$("disarm-teleop").onclick = () => post("/api/teleop", { on: false });
$("speed").oninput = () => {
  $("speed-label").textContent = Number($("speed").value).toFixed(2);
  post("/api/teleop", { on: !!(state && state.teleop), speed: Number($("speed").value) });
};
$("save-map").onclick = async () => {
  const r = await post("/api/map/save", {});
  $("map-status").textContent = r.ok ? `地图已保存 ${r.width}×${r.height}` : r.error;
};
$("undo-pt").onclick = () => { draft.pop(); draw(); };
$("close-poly").onclick = () => {
  if (draft.length >= 3) draft.closed = true;
  draw();
};
$("add-place").onclick = async () => {
  if (!draft.closed || draft.length < 3) {
    $("map-status").textContent = "先点出至少三个点，再闭合。";
    return;
  }
  const name = $("place-name").value.trim();
  if (!name) return;
  const places = (state.places || []).filter((p) => p.name !== name);
  places.push({ name, kind: $("place-kind").value, points: draft.map((p) => [p.x, p.y]) });
  const r = await post("/api/places", { places });
  if (r.ok) {
    draft = [];
    state.places = r.places;
  }
  $("map-status").textContent = r.ok ? "区域已保存" : (r.error || "保存失败");
};
function sceneBody(places) {
  return { places: places || [], mission: $("mission-text").value };
}
$("save-places").onclick = async () => {
  const r = await post("/api/places", sceneBody(state.places || []));
  $("map-status").textContent = r.ok ? "分区和任务已写入这张地图" : "写入失败";
};
$("mission-text").addEventListener("change", () => {
  if (!state) return;
  post("/api/places", sceneBody(state.places || []));
});
$("preview-path").onclick = async () => { preview = await goalRequest("/api/plan"); draw(); };
$("start-nav").onclick = async () => { preview = await goalRequest("/api/nav/start"); };
$("stop-nav").onclick = () => post("/api/nav/stop", {});
$("start-mission").onclick = () => post("/api/mission/start", { text: $("mission-text").value });
$("continue-mission").onclick = () => post("/api/mission/continue", { note: $("mission-note").value });
$("stop-mission").onclick = () => post("/api/nav/stop", {});

async function goalRequest(url) {
  const place = $("nav-place").value;
  const body = place ? { place } : clickGoal;
  if (!body) {
    $("nav-status").textContent = "先在地图上点一个位置，或选择地点。";
    return null;
  }
  const r = await post(url, body);
  $("nav-status").textContent = r.ok ? (r.path ? `路径 ${r.path.length} 段` : "已开始") : r.error;
  return r.ok ? r : null;
}

function setKey(code, down) {
  const map = { KeyQ: "q", KeyW: "w", KeyE: "e", KeyA: "a", KeyS: "s", KeyD: "d" };
  const k = map[code];
  if (!k || tab !== "mapping") return;
  keys[k] = down;
  document.querySelectorAll("#pad kbd").forEach((el) => el.classList.toggle("on", !!keys[el.dataset.key]));
  post("/api/keys", { keys });
}
window.addEventListener("keydown", (ev) => {
  if (ev.repeat) return;
  if (["KeyQ", "KeyW", "KeyE", "KeyA", "KeyS", "KeyD"].includes(ev.code) && tab === "mapping") ev.preventDefault();
  setKey(ev.code, true);
});
window.addEventListener("keyup", (ev) => setKey(ev.code, false));
window.addEventListener("blur", () => {
  Object.keys(keys).forEach((k) => { keys[k] = false; });
  post("/api/keys", { keys: {} });
});

function mapOnScreen() {
  if (holdMap) return holdMap.meta;
  return state && state.map;
}

function imageOnScreen() {
  if (holdMap) return holdMap.image;
  return shownReady ? shown : null;
}

function worldFromEvent(ev) {
  const map = mapOnScreen();
  if (!map) return null;
  const rect = canvas.getBoundingClientRect();
  const px = (ev.clientX - rect.left) / rect.width * canvas.width;
  const py = (ev.clientY - rect.top) / rect.height * canvas.height;
  const view = viewOf(map);
  const col = (px - view.ox) / view.scale;
  const row = (py - view.oy) / view.scale;
  const x = map.origin_x + col * map.resolution;
  const y = map.origin_y + (map.height - row) * map.resolution;
  return { x, y };
}

function simDog() {
  return !!(state && state.pose && state.pose.sim);
}

function nearDog(p, ev) {
  if (!simDog()) return false;
  const map = mapOnScreen();
  if (!map || !ev) return Math.hypot(p.x - state.pose.x, p.y - state.pose.y) < 2.5;
  const [sx, sy] = toCanvas(map, state.pose.x, state.pose.y);
  const rect = canvas.getBoundingClientRect();
  const px = (ev.clientX - rect.left) / rect.width * canvas.width;
  const py = (ev.clientY - rect.top) / rect.height * canvas.height;
  return Math.hypot(px - sx, py - sy) < 28 || Math.hypot(p.x - state.pose.x, p.y - state.pose.y) < 2.5;
}

function noteDog(text) {
  dragNote = text;
  dragNoteUntil = Date.now() + 3000;
  const status = $("learn-status");
  if (status) status.textContent = text;
}

function obstacleShape() {
  const picked = document.querySelector("input[name=obstacle-shape]:checked");
  return picked ? picked.value : "person";
}

function obstacleHit(p) {
  const list = (state && state.learn && state.learn.obstacles) || [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const ob = list[index];
    const w = ob.w || (ob.r || 0.3) * 2;
    const h = ob.h || (ob.r || 0.3) * 2;
    const yaw = ob.yaw || 0;
    const dx = p.x - ob.x;
    const dy = p.y - ob.y;
    const cosine = Math.cos(yaw);
    const sine = Math.sin(yaw);
    const localX = cosine * dx + sine * dy;
    const localY = -sine * dx + cosine * dy;
    if (Math.abs(localX) <= w / 2 + 0.2 && Math.abs(localY) <= h / 2 + 0.2) return index;
  }
  return -1;
}

function sendObstacle(index, p, hold) {
  const now = Date.now();
  if (hold && now - obSent < 40) {
    draw();
    return;
  }
  obSent = now;
  const ob = state && state.learn && state.learn.obstacles && state.learn.obstacles[index];
  if (ob) {
    ob.x = p.x;
    ob.y = p.y;
    draw();
  }
  post("/api/learn/obstacle", { op: "move", index, x: p.x, y: p.y, hold });
}

function drawObstacle(map, ob) {
  const [x, y] = toCanvas(map, ob.x, ob.y);
  const view = viewOf(map);
  const w = ((ob.w || (ob.r || 0.3) * 2) / map.resolution) * view.scale;
  const h = ((ob.h || (ob.r || 0.3) * 2) / map.resolution) * view.scale;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-(ob.yaw || 0));
  ctx.fillStyle = "rgba(225,29,72,0.38)";
  ctx.strokeStyle = "#e11d48";
  ctx.lineWidth = 2;
  if (ob.shape === "pair") {
    ctx.beginPath();
    ctx.ellipse(-w * 0.24, 0, Math.max(3, w * 0.22), Math.max(3, h / 2), 0, 0, Math.PI * 2);
    ctx.ellipse(w * 0.24, 0, Math.max(3, w * 0.22), Math.max(3, h / 2), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (ob.shape === "person" || !ob.w) {
    ctx.beginPath();
    ctx.ellipse(0, 0, Math.max(3, ob.w ? w / 2 : Math.max(4, w / 2)), Math.max(3, ob.w ? h / 2 : Math.max(4, w / 2)), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.strokeRect(-w / 2, -h / 2, w, h);
  }
  ctx.restore();
}

function sendDog(p, hold) {
  const seq = ++dogSeq;
  if (state && state.pose) {
    state.pose.x = p.x;
    state.pose.y = p.y;
    draw();
  }
  post("/api/learn/pose", { x: p.x, y: p.y, hold, seq }).then((r) => {
    if (seq !== dogSeq) return;
    if (!r.ok && r.error) noteDog(r.error);
    else if (r.ok && !hold && r.x != null) noteDog(`狗已放到 ${Number(r.x).toFixed(1)}, ${Number(r.y).toFixed(1)}`);
  });
}

let eraseDrag = false;
let eraseSent = 0;

function eraseOn() {
  const picked = document.querySelector("input[name=annotate-tool]:checked");
  return tab === "annotate" && picked && picked.value === "erase";
}

function sendErase(p) {
  if (!p) return;
  const now = Date.now();
  if (now - eraseSent < 50) return;
  eraseSent = now;
  post("/api/map/erase", { x: p.x, y: p.y }).then((r) => {
    const status = $("annotate-status");
    if (!status) return;
    if (!r.ok) status.textContent = r.error || "没擦掉";
    else if (r.skipped === "long") status.textContent = "这一串太长，像墙或玻璃门，没有擦。禁行区还在。";
    else if (r.cleared) status.textContent = `擦掉了 ${r.cleared} 个黑点，已经写进这张地图。`;
    else status.textContent = "这里没有散落的黑点。";
  });
}

canvas.addEventListener("pointerdown", (ev) => {
  if (ev.button !== 0 || !state) return;
  if (eraseOn()) {
    const p = worldFromEvent(ev);
    if (!p) return;
    eraseDrag = true;
    skipClick = true;
    try { canvas.setPointerCapture(ev.pointerId); } catch (err) { /* click still erases */ }
    sendErase(p);
    return;
  }
  if (tab !== "learn") return;
  const p = worldFromEvent(ev);
  if (!p) return;
  const hit = obstacleHit(p);
  if (hit >= 0) {
    obDrag = hit;
    skipClick = true;
    try { canvas.setPointerCapture(ev.pointerId); } catch (err) { /* click still places */ }
    sendObstacle(hit, p, true);
    return;
  }
  if (state.pose && !state.pose.sim) {
    if (learnClick === "dog" || nearDog(p, ev)) noteDog("真机定位还在，位置跟狗走，不能拖。");
    return;
  }
  if (learnClick !== "dog" && !nearDog(p, ev)) return;
  dogDrag = true;
  skipClick = true;
  try { canvas.setPointerCapture(ev.pointerId); } catch (err) { /* click still moves the dog */ }
  sendDog(p, true);
});
canvas.addEventListener("pointermove", (ev) => {
  const p = worldFromEvent(ev);
  if (!p) return;
  if (eraseDrag) sendErase(p);
  else if (obDrag >= 0) sendObstacle(obDrag, p, true);
  else if (dogDrag) sendDog(p, true);
});
canvas.addEventListener("pointerup", (ev) => {
  if (eraseDrag) {
    eraseDrag = false;
    return;
  }
  const p = worldFromEvent(ev);
  if (obDrag >= 0) {
    const index = obDrag;
    obDrag = -1;
    if (p) sendObstacle(index, p, false);
    return;
  }
  if (!dogDrag) return;
  dogDrag = false;
  if (p) sendDog(p, false);
});
canvas.addEventListener("pointercancel", () => { dogDrag = false; obDrag = -1; eraseDrag = false; });

canvas.addEventListener("contextmenu", (ev) => {
  if (tab !== "learn") return;
  ev.preventDefault();
  const p = worldFromEvent(ev);
  const hit = p ? obstacleHit(p) : -1;
  if (hit < 0) {
    noteDog("右键点在障碍上才能删掉。");
    return;
  }
  post("/api/learn/obstacle", { op: "delete", index: hit }).then((r) => {
    if (!r.ok && r.error) noteDog(r.error);
    else noteDog("这个障碍已删掉。");
  });
});

canvas.addEventListener("click", (ev) => {
  if (skipClick) {
    skipClick = false;
    return;
  }
  const p = worldFromEvent(ev);
  if (!p || !state || !state.map) return;
  if (gateOpen() && gateKind() === "robot" && $("gate-robot-map").value !== "__new__") {
    placeGateStart(p);
    return;
  }
  if (tab === "annotate") {
    if (eraseOn()) return;
    draft.push(p);
    draft.closed = false;
    draw();
    return;
  }
  if (tab === "learn" && learnClick === "dog") {
    if (state.pose && !state.pose.sim) noteDog("真机定位还在，位置跟狗走，不能拖。");
    else sendDog(p, false);
    return;
  }
  if (tab === "nav" || (tab === "learn" && learnClick === "goal")) {
    clickGoal = p;
    if (tab === "nav") $("nav-place").value = "";
    if (tab === "learn") $("learn-place").value = "";
    draw();
    return;
  }
  if (tab === "learn" && learnClick === "block") {
    post("/api/learn/obstacle", { op: "point", x: p.x, y: p.y, shape: obstacleShape() }).then((r) => {
      if (!r.ok && r.error) $("learn-status").textContent = r.error;
    });
  }
});

function viewOf(map) {
  const pad = 16;
  const fit = Math.min((canvas.width - pad * 2) / map.width, (canvas.height - pad * 2) / map.height);
  const scale = fit * zoom;
  const ox = (canvas.width - map.width * scale) / 2 + panX;
  const oy = (canvas.height - map.height * scale) / 2 + panY;
  return { scale, ox, oy, fit };
}

function setZoom(next, px, py) {
  const map = mapOnScreen();
  if (!map) return;
  const view = viewOf(map);
  const col = px == null ? map.width / 2 : (px - view.ox) / view.scale;
  const row = py == null ? map.height / 2 : (py - view.oy) / view.scale;
  zoom = Math.min(10, Math.max(0.6, next));
  const scale = view.fit * zoom;
  const ax = px == null ? canvas.width / 2 : px;
  const ay = py == null ? canvas.height / 2 : py;
  panX = ax - col * scale - (canvas.width - map.width * scale) / 2;
  panY = ay - row * scale - (canvas.height - map.height * scale) / 2;
  draw();
}

$("zoom-in").onclick = () => setZoom(zoom * 1.25);
$("zoom-out").onclick = () => setZoom(zoom / 1.25);
$("zoom-reset").onclick = () => { zoom = 1; panX = 0; panY = 0; draw(); };

canvas.addEventListener("wheel", (ev) => {
  ev.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const px = (ev.clientX - rect.left) / rect.width * canvas.width;
  const py = (ev.clientY - rect.top) / rect.height * canvas.height;
  setZoom(zoom * (ev.deltaY < 0 ? 1.12 : 1 / 1.12), px, py);
}, { passive: false });

let panning = false;
let panLast = null;
canvas.addEventListener("contextmenu", (ev) => ev.preventDefault());
canvas.addEventListener("pointerdown", (ev) => {
  if (ev.button !== 2 && ev.button !== 1) return;
  panning = true;
  panLast = [ev.clientX, ev.clientY];
  canvas.setPointerCapture(ev.pointerId);
});
canvas.addEventListener("pointermove", (ev) => {
  if (!panning || !panLast) return;
  const rect = canvas.getBoundingClientRect();
  panX += (ev.clientX - panLast[0]) * canvas.width / rect.width;
  panY += (ev.clientY - panLast[1]) * canvas.height / rect.height;
  panLast = [ev.clientX, ev.clientY];
  draw();
});
canvas.addEventListener("pointerup", () => { panning = false; panLast = null; });

function syncCanvas(el) {
  const rect = el.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(2, Math.round(rect.width * dpr));
  const h = Math.max(2, Math.round(rect.height * dpr));
  if (el.width === w && el.height === h) return false;
  el.width = w;
  el.height = h;
  return true;
}

function toCanvas(map, x, y) {
  const view = viewOf(map);
  const col = (x - map.origin_x) / map.resolution;
  const row = map.height - (y - map.origin_y) / map.resolution;
  return [view.ox + col * view.scale, view.oy + row * view.scale];
}

function draw() {
  syncCanvas(canvas);
  const map = mapOnScreen();
  const image = imageOnScreen();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#c5ced6";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!map) {
    ctx.fillStyle = "#24143f";
    ctx.font = "16px sans-serif";
    ctx.fillText("还没有地图。先在终端启动建图，或保存过一张图。", 24, 40);
    return;
  }
  const view = viewOf(map);
  ctx.imageSmoothingEnabled = false;
  if (image && image.complete && image.naturalWidth) {
    ctx.drawImage(image, view.ox, view.oy, map.width * view.scale, map.height * view.scale);
  }
  const liveBlocks = (state && state.learn && state.learn.obstacles) || [];
  const staleBlocks = costCount > 0 && liveBlocks.length === 0;
  if (tab === "learn" && showCost && costReady && costImg.complete && !staleBlocks) {
    ctx.drawImage(costImg, view.ox, view.oy, map.width * view.scale, map.height * view.scale);
  }
  if (tab === "learn" && heat) {
    ctx.drawImage(heat, view.ox, view.oy, map.width * view.scale, map.height * view.scale);
  }
  const places = (state && state.places) || [];
  for (const place of places) drawPoly(map, place.points, place.kind === "keepout" ? "rgba(198,40,40,0.35)" : "rgba(75,45,134,0.28)", place.name);
  if (draft.length) drawPoly(map, draft.map((p) => [p.x, p.y]), "rgba(245,193,74,0.45)", draft.closed ? "未命名" : "绘制中", !draft.closed);
  const previous = (state && state.nav && state.nav.previous_path) || [];
  if (previous.length) strokePath(map, previous, "#94a3b8", 2, true);
  if (tab === "learn" && anim && anim.edges) {
    anim.edges.forEach((edge) => strokePath(map, edge, "rgba(167,139,250,0.85)", 1.5, false));
    (anim.rewires || []).forEach((edge) => strokePath(map, edge, "#fbbf24", 2, false));
  }
  const showLocal = tab === "learn" && state && state.nav && state.nav.active && state.nav.local && state.nav.local !== "none";
  const rolls = showLocal ? (state.nav.rollouts || []) : [];
  rolls.forEach((pts) => strokePath(map, pts, "rgba(14,165,233,0.35)", 1, false));
  const chosen = showLocal ? (state.nav.chosen || []) : [];
  if (chosen.length) strokePath(map, chosen, "#0369a1", 3, false);
  const nav = state && state.nav;
  let path = [];
  if (tab === "learn") {
    if (preview && preview.path && preview.path.length) path = preview.path;
    else if (nav && nav.mode === "learn" && nav.path && nav.path.length) path = nav.path;
  } else if (nav && nav.active && nav.path && nav.path.length) {
    path = nav.path;
  } else if (preview && preview.path && preview.path.length) {
    path = preview.path;
  } else if (nav && nav.path) {
    path = nav.path;
  }
  if (path.length && !animating) strokePath(map, path, "#1565c0", 3, false);
  const obstacles = (state && state.learn && state.learn.obstacles) || [];
  obstacles.forEach((ob) => drawObstacle(map, ob));
  if (tab === "learn" && anim && anim.samples) {
    anim.samples.slice(-12).forEach((sample) => {
      const [x, y] = toCanvas(map, sample.x, sample.y);
      ctx.fillStyle = sample.ok ? "#4ade80" : "#fb7185";
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  if (clickGoal && (tab === "nav" || tab === "learn")) {
    const [x, y] = toCanvas(map, clickGoal.x, clickGoal.y);
    ctx.fillStyle = "#e85aa8";
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.fill();
  }
  if (gateOpen() && gateStart) drawGateStart(map);
  if (state && state.pose) drawGo2(map, state.pose);
}

let gateStart = null;

function gateOpen() {
  const gate = $("gate");
  return gate && !gate.classList.contains("hidden");
}

function gateKind() {
  const picked = document.querySelector("input[name=entry-kind]:checked");
  return picked ? picked.value : "virtual";
}

function placeGateStart(p) {
  if (!gateStart) {
    gateStart = { x: p.x, y: p.y, yaw: 0 };
  } else if (Math.hypot(p.x - gateStart.x, p.y - gateStart.y) > 0.4) {
    gateStart.yaw = Math.atan2(p.y - gateStart.y, p.x - gateStart.x) * 180 / Math.PI;
  } else {
    gateStart = { x: p.x, y: p.y, yaw: Number($("gate-yaw").value) || 0 };
  }
  $("gate-x").value = gateStart.x.toFixed(2);
  $("gate-y").value = gateStart.y.toFixed(2);
  $("gate-yaw").value = gateStart.yaw.toFixed(0);
  $("gate-status").textContent = `出发点 ${gateStart.x.toFixed(2)}, ${gateStart.y.toFixed(2)}，朝向 ${gateStart.yaw.toFixed(0)}°。`;
  draw();
}

function drawGateStart(map) {
  const [x, y] = toCanvas(map, gateStart.x, gateStart.y);
  const yaw = gateStart.yaw * Math.PI / 180;
  const tip = toCanvas(map, gateStart.x + Math.cos(yaw) * 0.8, gateStart.y + Math.sin(yaw) * 0.8);
  ctx.strokeStyle = "#7c3aed";
  ctx.fillStyle = "#7c3aed";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(tip[0], tip[1]);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 6, 0, Math.PI * 2);
  ctx.fill();
}

function strokePath(map, path, color, width, dash) {
  if (!path || path.length < 2) return;
  ctx.beginPath();
  path.forEach((p, i) => {
    const pt = Array.isArray(p) ? p : [p.x, p.y];
    const [x, y] = toCanvas(map, pt[0], pt[1]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash ? [6, 5] : []);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawPoly(map, points, fill, name, open) {
  if (!points.length) return;
  ctx.beginPath();
  points.forEach((p, i) => {
    const [x, y] = toCanvas(map, p[0], p[1]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  if (!open) ctx.closePath();
  ctx.fillStyle = fill;
  if (!open) ctx.fill();
  ctx.strokeStyle = "#2c1658";
  ctx.lineWidth = 2;
  ctx.stroke();
  const [x, y] = toCanvas(map, points[0][0], points[0][1]);
  drawLabel(x, y, name);
}

function drawLabel(x, y, text) {
  ctx.font = "600 14px sans-serif";
  const width = ctx.measureText(text).width;
  const boxW = width + 12;
  const boxH = 22;
  const left = x + 8;
  const top = y - boxH - 6;
  ctx.beginPath();
  ctx.roundRect(left, top, boxW, boxH, 6);
  ctx.fillStyle = "rgba(255, 250, 240, 0.95)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#2c2416";
  ctx.stroke();
  ctx.fillStyle = "#1c1408";
  ctx.fillText(text, left + 6, top + 15);
}

function drawGo2(map, pose) {
  const view = viewOf(map);
  const ppm = view.scale / map.resolution;
  const [sx, sy] = toCanvas(map, pose.x, pose.y);
  ctx.save();
  ctx.translate(sx, sy);
  ctx.rotate(-pose.yaw);
  ctx.scale(ppm, ppm);
  ctx.lineJoin = "round";
  ctx.lineWidth = 0.015;
  ctx.strokeStyle = "#2a2724";
  ctx.fillStyle = "#6d645b";
  // Thighs sit outside the trunk. Overall about 0.70 m long and 0.31 m wide.
  [[0.20, 0.115], [0.20, -0.115], [-0.18, 0.115], [-0.18, -0.115]].forEach(([x, y]) => {
    ctx.beginPath();
    ctx.ellipse(x, -y, 0.075, 0.042, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  });
  ctx.fillStyle = "#f7f4ee";
  ctx.beginPath();
  ctx.roundRect(-0.30, -0.10, 0.58, 0.20, 0.07);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(0.30, 0, 0.09, 0.075, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#c4552a";
  ctx.beginPath();
  ctx.moveTo(0.40, 0);
  ctx.lineTo(0.33, 0.035);
  ctx.lineTo(0.33, -0.035);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  if (!pose.sim) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(sx, sy, 16, 0, Math.PI * 2);
  ctx.strokeStyle = "#c4552a";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(sx, sy, 4, 0, Math.PI * 2);
  ctx.fillStyle = "#c4552a";
  ctx.fill();
  ctx.restore();
}

function fillMapList() {
  const sel = $("map-select");
  if (!sel || !state || !state.maps) return;
  const id = state.map_id || "";
  const sig = state.maps.map((m) => m.id + ":" + m.width + "x" + m.height).join("|");
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = "";
    state.maps.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = `${m.label} · ${m.width}×${m.height}`;
      sel.appendChild(opt);
    });
    sel.dataset.sig = sig;
  }
  if (sel.value !== id && state.maps.some((m) => m.id === id)) sel.value = id;
  if (id && id !== mapPick) {
    if (mapPick) {
      zoom = 1;
      panX = 0;
      panY = 0;
      draft = [];
      preview = null;
      clickGoal = null;
      holdMap = null;
    }
    mapPick = id;
    const box = $("mission-text");
    if (box && document.activeElement !== box) {
      box.value = (state.mission && state.mission.text) || "";
    }
  }
}

function fillNamedSelect(sel, maps, extraNew) {
  if (!sel || !maps) return;
  const sig = maps.map((m) => m.id).join("|") + (extraNew ? "|new" : "");
  if (sel.dataset.sig === sig) return;
  const previous = sel.value;
  sel.innerHTML = "";
  maps.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = m.label;
    sel.appendChild(opt);
  });
  if (extraNew) {
    const fresh = document.createElement("option");
    fresh.value = "__new__";
    fresh.textContent = "新建地图";
    sel.appendChild(fresh);
  }
  sel.dataset.sig = sig;
  if (previous && [...sel.options].some((opt) => opt.value === previous)) sel.value = previous;
}

function refreshGateForm() {
  const robot = gateKind() === "robot";
  $("gate-virtual").classList.toggle("hidden", robot);
  $("gate-robot").classList.toggle("hidden", !robot);
  const isNew = $("gate-robot-map").value === "__new__";
  $("gate-name-label").classList.toggle("hidden", !robot || !isNew);
  $("gate-start").classList.toggle("hidden", !robot || isNew);
}

function fillGateLists() {
  if (!state || !state.maps || !gateOpen()) return;
  fillNamedSelect($("gate-virtual-map"), state.maps, false);
  fillNamedSelect($("gate-robot-map"), state.maps.filter((m) => m.posegraph), true);
  refreshGateForm();
}

function virtualDog() {
  return !!(state && state.entry && state.entry.kind === "virtual");
}

function syncCloudView() {
  document.body.classList.toggle("virtual-dog", virtualDog());
  document.body.classList.toggle("view-3d", tab === "mapping" && !virtualDog());
  const tabBtn = document.querySelector("nav button[data-tab=mapping]");
  if (tabBtn) tabBtn.textContent = virtualDog() ? "俯视地图" : "在线建图";
  const title = $("mapping-title");
  if (title) title.textContent = virtualDog() ? "俯视地图" : "在线建图";
}

function applyEntryLock() {
  const locked = state && state.entry && state.entry.locked;
  $("gate").classList.toggle("hidden", !!locked);
  $("map-pick").classList.add("hidden");
  const label = $("map-locked");
  syncCloudView();
  if (!locked) {
    label.classList.add("hidden");
    return;
  }
  const name = state.entry.kind === "virtual" ? "虚拟狗" : "真机建图";
  const mapName = (state.maps || []).find((m) => m.id === state.map_id);
  label.textContent = `${name} · ${mapName ? mapName.label : "当前地图"} · 这次不再更换`;
  label.classList.remove("hidden");
}

document.querySelectorAll("input[name=entry-kind]").forEach((el) => {
  el.addEventListener("change", () => {
    gateStart = null;
    refreshGateForm();
    draw();
  });
});
$("gate-robot-map").onchange = async () => {
  gateStart = null;
  refreshGateForm();
  const id = $("gate-robot-map").value;
  if (id === "__new__") return;
  const result = await post("/api/map/select", { id });
  if (!result.ok) $("gate-status").textContent = result.error || "换地图失败";
};
$("gate-virtual-map").onchange = async () => {
  const result = await post("/api/map/select", { id: $("gate-virtual-map").value });
  if (!result.ok) $("gate-status").textContent = result.error || "换地图失败";
};
$("gate-yaw").addEventListener("input", () => {
  if (!gateStart) return;
  gateStart.yaw = Number($("gate-yaw").value) || 0;
  draw();
});
$("gate-enter").onclick = async () => {
  const kind = gateKind();
  const body = { kind };
  if (kind === "virtual") {
    body.id = $("gate-virtual-map").value;
  } else if ($("gate-robot-map").value === "__new__") {
    body.new = true;
    body.name = $("gate-name").value;
  } else {
    body.new = false;
    body.id = $("gate-robot-map").value;
    body.x = $("gate-x").value;
    body.y = $("gate-y").value;
    body.yaw_deg = $("gate-yaw").value || "0";
  }
  const result = await post("/api/entry", body);
  $("gate-status").textContent = result.ok ? (result.detail || "已进入") : (result.error || "没有进入");
};

$("map-select").onchange = async () => {
  if (state && state.entry && state.entry.locked) return;
  const sel = $("map-select");
  const r = await post("/api/map/select", { id: sel.value });
  if (!r.ok) {
    $("map-status").textContent = r.error || "换地图失败";
    if (state && state.map_id) sel.value = state.map_id;
  }
};

function renderSide() {
  if (!state) return;
  fillMapList();
  fillGateLists();
  applyEntryLock();
  const pose = state.pose ? `定位 ${state.pose.x.toFixed(2)}, ${state.pose.y.toFixed(2)}` : "还没有定位";
  const map = state.map ? `地图 ${state.map.width}×${state.map.height}${state.live_map ? "（实时）" : "（已保存）"}` : "无地图";
  const learnNote = state.nav && state.nav.mode === "learn" && state.nav.active ? ` · ${state.nav.status}` : "";
  const moved = Date.now() < dragNoteUntil && dragNote ? ` · ${dragNote}` : "";
  $("map-status").textContent = `${state.ros_detail} · ${map} · ${pose}${moved}${state.estop ? " · 急停" : ""}${state.teleop ? " · 遥控中" : ""}${learnNote}`;
  const list = $("place-list");
  list.innerHTML = "";
  const select = $("nav-place");
  const learnSelect = $("learn-place");
  const current = select.value;
  const learnCurrent = learnSelect ? learnSelect.value : "";
  select.innerHTML = '<option value="">用地图上点的位置</option>';
  if (learnSelect) learnSelect.innerHTML = '<option value="">用地图上点的位置</option>';
  (state.places || []).forEach((p) => {
    const li = document.createElement("li");
    li.textContent = `${p.name} · ${p.kind === "keepout" ? "禁行区" : "地点"} `;
    const del = document.createElement("button");
    del.className = "ghost";
    del.textContent = "删除";
    del.onclick = async () => {
      const places = state.places.filter((item) => item.name !== p.name);
      const r = await post("/api/places", { places });
      if (r.ok) state.places = r.places;
    };
    li.appendChild(del);
    list.appendChild(li);
    if (p.kind !== "keepout") {
      const opt = document.createElement("option");
      opt.value = p.name;
      opt.textContent = p.name;
      select.appendChild(opt);
      if (learnSelect) learnSelect.appendChild(opt.cloneNode(true));
    }
  });
  select.value = current;
  if (learnSelect) learnSelect.value = learnCurrent;
  $("nav-status").textContent = state.nav ? state.nav.status : "";
  $("mission-status").textContent = state.mission ? state.mission.status : "";
  $("mission-log").textContent = ((state.mission && state.mission.log) || []).join("\n");
  if (!animating && state.nav && state.nav.mode === "learn" && state.nav.active) {
    $("learn-status").textContent = state.nav.status || "";
  }
  if (state.learn && state.learn.rev !== obstacleRev) {
    obstacleRev = state.learn.rev;
    const box = $("obstacle-list");
    box.innerHTML = "";
    const shapeName = { person: "一个人", pair: "并排两个人", box: "大纸箱", dot: "小圆点" };
    (state.learn.obstacles || []).forEach((ob, index) => {
      const li = document.createElement("li");
      li.textContent = ob.dynamic ? "会动的障碍 " : `${shapeName[ob.shape] || "演示障碍"} `;
      const del = document.createElement("button");
      del.className = "ghost";
      del.textContent = "删除";
      del.onclick = () => post("/api/learn/obstacle", { op: "delete", index });
      li.appendChild(del);
      box.appendChild(li);
    });
  }
  if (tab === "learn" && showCost && state.learn && state.learn.cost_seq !== costSeq && state.learn.cost_seq !== costLoading) {
    const seq = state.learn.cost_seq;
    const counted = (state.learn.obstacles || []).length;
    costLoading = seq;
    const next = new Image();
    next.onload = () => {
      if (seq !== costLoading) return;
      costImg = next;
      costReady = true;
      costSeq = seq;
      costCount = counted;
      costLoading = -1;
      draw();
    };
    next.onerror = () => { if (costLoading === seq) costLoading = -1; };
    next.src = "/cost.png?seq=" + seq + "&t=" + Date.now();
  }
}

function loadMap(seq) {
  if (holdMap || seq === imgSeq || seq === loadingSeq) return;
  loadingSeq = seq;
  const next = new Image();
  next.onload = () => {
    if (seq !== loadingSeq) return;
    shown = next;
    shownReady = true;
    imgSeq = seq;
    loadingSeq = -1;
    draw();
  };
  next.onerror = () => {
    if (seq === loadingSeq) loadingSeq = -1;
  };
  next.src = "/map.png?seq=" + seq;
}

async function poll() {
  try {
    const res = await fetch("/api/state");
    const next = await res.json();
    if ((dogDrag || obDrag >= 0) && state && state.pose && next.pose) {
      next.pose.x = state.pose.x;
      next.pose.y = state.pose.y;
      next.pose.yaw = state.pose.yaw;
    }
    state = next;
    if (state.map && !holdMap) loadMap(state.map.seq);
    renderSide();
    draw();
  } catch (err) {
    $("map-status").textContent = "控制台连接中断";
  }
}
// 第二项只存图的名字，真正的 SVG 由 showLesson 调 lessonFigure() 生成。
// 白话说明（第三项）保持原样，一句都不动。
const LESSONS = {
  dijkstra: ["Dijkstra", "dijkstra", "从起点一圈一圈往外加。每一圈都先处理已经确认离起点最近的格子，先不管目标在哪个方向，所以地图上会铺开一整片，直到碰到目标。黄格子是这一轮新算到的，蓝格子是之前已经确认过的。"],
  astar: ["A*", "astar", "和 Dijkstra 同一张格子，但每次优先算「已经走过的步数，加上离目标的直线距离」。颜色会朝目标伸过去，而不是铺满一整圈。基础功能里的自主导航用的就是这个：墙先按 0.22 米加厚，再搜。"],
  rrt: ["RRT", "rrt", "从起点和终点各长一棵树。在空地上随机撒点，朝那个点一直走到撞墙，另一棵再朝这边接。两棵接到一起就有一条路。绿点接上了，红点撞墙丢掉。同样的图每次撒的点不一样，路也就不一样。"],
  rrtstar: ["RRT*", "rrtstar", "同样是两棵树往一起长。新点会在附近几根树枝里挑更短的一根接上，再把旁边绕远的树枝改接到自己身上。黄色线就是改接。路通常比 RRT 直一些，仍然不是每次都同一条。"],
  none: ["只跟全局路径", "none", "不看旁边的人，只盯着蓝线往前走。前方大约 1.6 米被挡住就停住。先用这个，把人拖到蓝线上，看它停下，再换下面三种。"],
  dwa: ["DWA", "dwa", "每一拍朝前撒几条固定弧线。淡青是试探，深青是选中的。整条都会进墙的扔掉，不会拿来平均。剩下的里面挑更沿蓝线、又离墙远一点的那条，只走这一下。蓝线先不改。"],
  mppi: ["MPPI", "mppi", "先按蓝线估一个走法，再撒一批带噪声的弧线。进墙的不参与平均。若左右两条平均后又正对墙，就改走其中最好的一条。深青是这一拍真正走的。"],
  avoid: ["动态避障", "avoid", "朝前看左、中、右。中间有东西就减速，哪一侧更空就往哪边转。选中的弧线如果会进墙，就原地转向空的一侧，不往墙里开。"],
};

const TUNE_FIELDS = [
  { key: "horizon", label: "往前看", min: 0.8, max: 2.4, step: 0.1, value: 1.6, unit: "米", for: ["dwa", "mppi", "avoid"], hint: "弧线看多远。太短会贴到墙才转，太长会把远处的墙也算进来。" },
  { key: "dwa_track", label: "贴着蓝线", min: 1, max: 8, step: 0.5, value: 5, unit: "", for: ["dwa"], hint: "越大越舍不得离开全局路径，越小越愿意绕开。" },
  { key: "mppi_samples", label: "采样条数", min: 8, max: 40, step: 1, value: 24, unit: "条", for: ["mppi"], hint: "这一拍撒多少条。少了容易抽不到能过的弯，多了每一拍更慢。" },
  { key: "mppi_yaw", label: "转向撒开", min: 0.1, max: 0.8, step: 0.05, value: 0.45, unit: "", for: ["mppi"], hint: "噪声越大，越容易试到和蓝线差很多的转弯。" },
  { key: "mppi_keep", label: "拿最好的几条平均", min: 1, max: 10, step: 1, value: 6, unit: "条", for: ["mppi"], hint: "1 就是只走最好的那条，和 DWA 接近。多了更平滑，也可能左右抵消。" },
  { key: "avoid_gain", label: "让开有多猛", min: 0.2, max: 1, step: 0.05, value: 0.55, unit: "", for: ["avoid"], hint: "探到东西时，额外加上的转向。太大容易在窄走廊里左右晃。" },
];

const tuneState = {};
TUNE_FIELDS.forEach((field) => { tuneState[field.key] = field.value; });

function tunePayload() {
  const body = { op: "tune" };
  TUNE_FIELDS.forEach((field) => { body[field.key] = tuneState[field.key]; });
  return body;
}

function renderTune(kind) {
  const box = $("local-tune");
  const fields = TUNE_FIELDS.filter((field) => field.for.includes(kind));
  if (!fields.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML = "<strong>这一只的旋钮</strong>" + fields.map((field) => {
    const current = tuneState[field.key];
    const shown = Number.isInteger(current) ? String(current) : String(current);
    return `<label>${field.label} <span id="tune-${field.key}-label">${shown}</span>${field.unit}</label>
      <input id="tune-${field.key}" type="range" min="${field.min}" max="${field.max}" step="${field.step}" value="${current}" />
      <p class="hint">${field.hint}</p>`;
  }).join("");
  fields.forEach((field) => {
    const el = document.getElementById("tune-" + field.key);
    el.addEventListener("input", () => {
      const value = Number(el.value);
      tuneState[field.key] = value;
      document.getElementById("tune-" + field.key + "-label").textContent = Number.isInteger(value) ? String(value) : String(value);
      post("/api/learn/demo", tunePayload());
    });
  });
}

// ===== 进阶学习示意图 =====
// 对应 docs/进阶学习配图需求.md：8 张算法图 + 1 张代价地图图。
// 八张算法图共用同一间小房间（同一堵墙、同一起点目标、同一条蓝线），
// 只在叠加层里换算法行为，来回点 Dijkstra/A*、DWA/MPPI 才对得上号。
// 全部内联 SVG，页面直接打开；不引入图片文件、构建流程或新依赖。
//
// 图里的数字以「当前页面内容」为准，不写死。docs/进阶学习配图需求.md 是早期稿，
// 其中「前方约 0.6 米」「未来 0.8 秒」后来已被页面改掉：
//   · 停住距离取 LESSONS.none 白话里的米数（现为 1.6 米，与 server.py 的
//     path_ahead_blocked(cost, pose, path, 1.6) 同值）；
//   · 往前看距离取 TUNE_FIELDS 的 horizon 默认值（现为 1.6 米）。
// 页面文案或旋钮默认值以后再改，图会自动跟着变，不必回头改示意图。
// 示意图非等比例：格距、狗到黄点的像素距离只是「前方一个点」的示意，不按米换算。
const LESSON_STOP_M = (LESSONS.none[2].match(/前方[^0-9]{0,8}([\d.]+)\s*米/) || [, "1.6"])[1];
const LESSON_LOOK_M = (TUNE_FIELDS.find((field) => field.key === "horizon") || { value: 1.6 }).value;
const FIG = { cell: 20, cols: 15, rows: 7, x: 16, y: 20 };
const fx = (col) => FIG.x + col * FIG.cell + FIG.cell / 2;
const fy = (row) => FIG.y + row * FIG.cell + FIG.cell / 2;
const figBox = (col, row, fill, extra = "") =>
  `<rect x="${FIG.x + col * FIG.cell}" y="${FIG.y + row * FIG.cell}" width="${FIG.cell}" height="${FIG.cell}" fill="${fill}" ${extra}/>`;

const FIG_INNER = [[7, 4], [7, 5]];
const FIG_WALL = [];
for (let c = 0; c < FIG.cols; c++) { FIG_WALL.push([c, 0], [c, FIG.rows - 1]); }
for (let r = 1; r < FIG.rows - 1; r++) { FIG_WALL.push([0, r], [FIG.cols - 1, r]); }
FIG_INNER.forEach((cell) => FIG_WALL.push(cell));
const FIG_WALL_KEYS = new Set(FIG_WALL.map(([c, r]) => `${c},${r}`));
const figIsWall = (c, r) => FIG_WALL_KEYS.has(`${c},${r}`);
const FIG_START = [2, 4];
const FIG_GOAL = [12, 4];
const FIG_ROUTE = [[2, 4], [2, 2], [12, 2], [12, 4]];
const FIG_DOG_X = fx(5), FIG_DOG_Y = fy(2);

function figWallDist(c, r) {
  let best = 99;
  for (const [wc, wr] of FIG_INNER) best = Math.min(best, Math.max(Math.abs(c - wc), Math.abs(r - wr)));
  return best;
}

// 底图：能走的格子、墙、未知、墙外两圈加厚（近墙更深）。八张图都用这一张。
function figRoom() {
  const W = FIG.cols * FIG.cell, H = FIG.rows * FIG.cell;
  let s = `<rect x="${FIG.x}" y="${FIG.y}" width="${W}" height="${H}" rx="5" fill="#f4efe4"/>`;
  for (let r = 1; r < FIG.rows - 1; r++) {
    for (let c = 1; c < FIG.cols - 1; c++) {
      if (figIsWall(c, r)) continue;
      const d = figWallDist(c, r);
      if (d === 1) s += figBox(c, r, "rgba(245,158,11,0.55)");
      else if (d === 2) s += figBox(c, r, "rgba(251,191,36,0.20)");
    }
  }
  for (let c = 1; c < FIG.cols; c++) {
    const x = FIG.x + c * FIG.cell;
    s += `<line x1="${x}" y1="${FIG.y}" x2="${x}" y2="${FIG.y + H}" stroke="#d8d1c2" stroke-width="0.7" opacity="0.8"/>`;
  }
  for (let r = 1; r < FIG.rows; r++) {
    const y = FIG.y + r * FIG.cell;
    s += `<line x1="${FIG.x}" y1="${y}" x2="${FIG.x + W}" y2="${y}" stroke="#d8d1c2" stroke-width="0.7" opacity="0.8"/>`;
  }
  s += figBox(12, 1, "#c4ccd4") + figBox(13, 1, "#c4ccd4");
  FIG_WALL.forEach(([c, r]) => { s += figBox(c, r, "#2f3a48"); });
  return s;
}

function figSvg(inner) {
  return `<svg viewBox="0 0 360 168" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet" font-family="Microsoft YaHei, PingFang SC, system-ui, sans-serif"><rect width="360" height="168" fill="#0f172a"/>${figRoom()}${inner}</svg>`;
}
// 标签：半透明深色底衬，保证压在格子上也读得清。最多四个短标签。
function figTag(x, y, text, color = "#e2e8f0", size = 11) {
  const w = Math.round(text.length * (size + 1.2) + 12);
  return `<g><rect x="${x}" y="${y - size - 3}" width="${w}" height="${size + 9}" rx="7" fill="#0f172a" opacity="0.82"/><text x="${x + 6}" y="${y}" fill="${color}" font-size="${size}" font-weight="500">${text}</text></g>`;
}
function figNote(x, y, text, color = "#b6c2d4", size = 10) {
  return `<text x="${x}" y="${y}" fill="${color}" font-size="${size}">${text}</text>`;
}
function figMarks(labels = true) {
  let s = `<circle cx="${fx(FIG_START[0])}" cy="${fy(FIG_START[1])}" r="6" fill="#f8fafc" stroke="#1565c0" stroke-width="2.5"/>`;
  s += `<circle cx="${fx(FIG_GOAL[0])}" cy="${fy(FIG_GOAL[1])}" r="8" fill="none" stroke="#4ade80" stroke-width="2.5"/><circle cx="${fx(FIG_GOAL[0])}" cy="${fy(FIG_GOAL[1])}" r="3" fill="#4ade80"/>`;
  if (labels) {
    s += figTag(fx(FIG_START[0]) - 18, fy(FIG_START[1]) - 11, "起点", "#cbd5e1");
    s += figTag(fx(FIG_GOAL[0]) + 12, fy(FIG_GOAL[1]) - 11, "目标", "#bbf7d0");
  }
  return s;
}
function figRoute() {
  const pts = FIG_ROUTE.map(([c, r]) => `${fx(c)},${fy(r)}`).join(" ");
  return `<polyline points="${pts}" fill="none" stroke="#1565c0" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>`;
}
// 白身子 + 头 + 橙色鼻子，和地图上那只小狗同一个朝向：头朝前。
function figDog(x, y, deg = 0) {
  return `<g transform="translate(${x},${y}) rotate(${deg})" stroke="#2a2724" stroke-width="0.9" stroke-linejoin="round"><ellipse cx="-8" cy="-7" rx="3" ry="2" fill="#6d645b"/><ellipse cx="5" cy="-7" rx="3" ry="2" fill="#6d645b"/><ellipse cx="-8" cy="7" rx="3" ry="2" fill="#6d645b"/><ellipse cx="5" cy="7" rx="3" ry="2" fill="#6d645b"/><rect x="-14" y="-7" width="25" height="14" rx="5" fill="#f7f4ee"/><ellipse cx="10" cy="0" rx="5.5" ry="6" fill="#f7f4ee"/><path d="M15 -3 L20 0 L15 3 Z" fill="#c4552a" stroke="none"/></g>`;
}
function figBlock(c, r) {
  const x = fx(c), y = fy(r);
  return `<circle cx="${x}" cy="${y}" r="17" fill="rgba(225,29,72,0.15)"/><circle cx="${x}" cy="${y}" r="8" fill="#e11d48" stroke="#fff" stroke-width="1.2"/>`;
}
function figArrow(x1, y1, x2, y2, color, width = 2) {
  const a = Math.atan2(y2 - y1, x2 - x1), h = 7;
  const p1 = `${(x2 - h * Math.cos(a - 0.5)).toFixed(1)},${(y2 - h * Math.sin(a - 0.5)).toFixed(1)}`;
  const p2 = `${(x2 - h * Math.cos(a + 0.5)).toFixed(1)},${(y2 - h * Math.sin(a + 0.5)).toFixed(1)}`;
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/><path d="M${x2},${y2} L${p1} L${p2} Z" fill="${color}"/>`;
}

// 1. Dijkstra：从起点铺成一整圈，不朝目标偏；目标还在圈外。
function figureDijkstra() {
  let s = "";
  for (let r = 1; r < FIG.rows - 1; r++) {
    for (let c = 1; c < FIG.cols - 1; c++) {
      if (figIsWall(c, r)) continue;
      const d = Math.hypot(c - FIG_START[0], r - FIG_START[1]);
      if (d <= 2.2) s += figBox(c, r, "rgba(37,99,235,0.62)");
      else if (d <= 3.8) s += figBox(c, r, "rgba(37,99,235,0.48)");
      else if (d <= 5.2) s += figBox(c, r, "rgba(37,99,235,0.32)");
      else if (d <= 6.3) s += figBox(c, r, "#facc15");
    }
  }
  s += `<circle cx="${fx(FIG_START[0])}" cy="${fy(FIG_START[1])}" r="44" fill="none" stroke="#facc15" stroke-width="1.6" stroke-dasharray="4 5" opacity="0.7"/>`;
  s += `<circle cx="${fx(FIG_START[0])}" cy="${fy(FIG_START[1])}" r="84" fill="none" stroke="#facc15" stroke-width="1.6" stroke-dasharray="4 5" opacity="0.7"/>`;
  s += `<circle cx="${fx(FIG_START[0])}" cy="${fy(FIG_START[1])}" r="124" fill="none" stroke="#facc15" stroke-width="1.2" stroke-dasharray="3 7" opacity="0.4"/>`;
  s += figMarks();
  s += figTag(132, 40, "不看目标方向", "#fde68a");
  return figSvg(s);
}

// 2. A*：同一张栅格，已搜索的是朝目标伸过去的一条带，反方向保持空白。
function figureAstar() {
  const band = new Set();
  [[2,4],[2,3],[2,2],[3,2],[4,2],[5,2],[6,2],[7,2],[8,2],[9,2],[10,2],[11,2],[12,2],[12,3],[12,4]].forEach(([c, r]) => {
    band.add(`${c},${r}`);
    if (r === 2 && !figIsWall(c, 3)) band.add(`${c},3`);
  });
  let s = "";
  band.forEach((key) => {
    const [c, r] = key.split(",").map(Number);
    s += figBox(c, r, c >= 11 ? "#facc15" : "rgba(37,99,235,0.55)");
  });
  s += figMarks();
  s += figNote(28, 48, "步数 + 直线距离", "#475569", 10);
  s += figTag(190, 44, "朝目标伸过去", "#c7d2fe");
  return figSvg(s);
}

const FIG_RRT_EDGES = [
  [[2,4],[3,3]], [[3,3],[4,2]], [[4,2],[6,2]], [[6,2],[8,1]], [[8,1],[10,2]],
  [[3,3],[4,4]], [[4,4],[6,5]], [[6,5],[8,4]], [[8,4],[10,3]], [[10,3],[11,2]],
  [[4,2],[5,1]], [[6,2],[7,3]], [[8,4],[9,5]],
];
function figTree(edges, color, width, extra = "") {
  return edges.map(([[a, b], [c, d]]) =>
    `<line x1="${fx(a)}" y1="${fy(b)}" x2="${fx(c)}" y2="${fy(d)}" stroke="${color}" stroke-width="${width}" stroke-linecap="round" ${extra}/>`
  ).join("");
}

// 3. RRT：随机撒点、找最近的枝、走一小步、撞上就丢。
function figureRrt() {
  let s = figTree(FIG_RRT_EDGES, "#a78bfa", 2);
  const ok = [
    { p: [5, 2], from: [4, 2] }, { p: [7, 1], from: [6, 2] },
    { p: [9, 3], from: [8, 4] }, { p: [6, 4], from: [4, 4] },
    { p: [10, 2], from: [8, 1] }, { p: [9, 1], from: [8, 1] },
  ];
  ok.forEach(({ p, from }) => {
    s += `<line x1="${fx(from[0])}" y1="${fy(from[1])}" x2="${fx(p[0])}" y2="${fy(p[1])}" stroke="#4ade80" stroke-width="1.6" stroke-dasharray="3 2"/>`;
    s += `<circle cx="${fx(p[0])}" cy="${fy(p[1])}" r="3.5" fill="#4ade80"/>`;
  });
  [[7, 4], [7, 5], [8, 5]].forEach(([c, r]) => {
    s += `<circle cx="${fx(c)}" cy="${fy(r)}" r="3.5" fill="#fb7185"/>`;
  });
  s += figMarks();
  s += figTag(146, 34, "接上了", "#bbf7d0");
  s += figTag(196, 148, "撞上就丢", "#fecdd3");
  return figSvg(s);
}

// 4. RRT*：同一个构图上画出一次改接，旧枝留成淡紫虚线，新枝是黄色。
function figureRrtstar() {
  let s = figTree(FIG_RRT_EDGES, "#a78bfa", 2, 'opacity="0.55"');
  s += figTree([[[3,3],[4,4]], [[4,4],[6,5]], [[6,5],[8,4]], [[8,4],[10,3]]],
    "#a78bfa", 2, 'opacity="0.3" stroke-dasharray="4 4"');
  const chain = [[2,4],[3,3],[4,2],[8,2],[10,2],[12,2],[12,4]];
  s += `<polyline points="${chain.map(([c, r]) => `${fx(c)},${fy(r)}`).join(" ")}" fill="none" stroke="#7dd3fc" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity="0.9"/>`;
  s += `<line x1="${fx(4)}" y1="${fy(2)}" x2="${fx(8)}" y2="${fy(2)}" stroke="#fbbf24" stroke-width="3.4" stroke-linecap="round"/>`;
  s += `<circle cx="${fx(8)}" cy="${fy(2)}" r="4" fill="#fbbf24"/>`;
  s += figMarks();
  s += figTag(140, 34, "改接到更短的枝", "#fde68a");
  s += figTag(224, 128, "原来的旧枝", "#c4b5fd");
  return figSvg(s);
}

// 5. 只跟全局路径：盯住前方那个点，旁边多出来的障碍不理。距离取页面白话。
function figureFollow() {
  let s = figRoute();
  s += figBlock(9, 3);
  s += figDog(FIG_DOG_X, FIG_DOG_Y);
  const tx = fx(7) + 8;
  s += `<circle cx="${tx}" cy="${FIG_DOG_Y}" r="5" fill="#fbbf24"/>`;
  s += figArrow(FIG_DOG_X + 22, FIG_DOG_Y - 12, tx - 4, FIG_DOG_Y - 4, "#fbbf24", 2);
  s += figMarks(false);
  s += figTag(112, 40, `前方约 ${LESSON_STOP_M} 米`, "#fde68a");
  s += figTag(202, 124, "旁边多了障碍", "#fecdd3");
  return figSvg(s);
}

// 6. DWA：少量整齐的短弧，一条撞障碍扔掉，一条贴路径的选中。
function figureDwa() {
  let s = figRoute();
  s += figDog(FIG_DOG_X, FIG_DOG_Y);
  s += figBlock(9, 3);
  const x = FIG_DOG_X, y = FIG_DOG_Y;
  const arcs = [
    { d: `M${x} ${y} Q ${x + 36} ${y - 26} ${x + 68} ${y - 34}`, c: "#67e8f9", w: 1.6 },
    { d: `M${x} ${y} Q ${x + 40} ${y - 12} ${x + 78} ${y - 14}`, c: "#67e8f9", w: 1.6 },
    { d: `M${x} ${y} Q ${x + 40} ${y + 2} ${x + 80} ${y - 8}`, c: "#22d3ee", w: 3.6 },
    { d: `M${x} ${y} Q ${x + 38} ${y + 18} ${x + 66} ${y + 26}`, c: "#67e8f9", w: 1.6 },
    { d: `M${x} ${y} Q ${x + 42} ${y + 8} ${fx(9) - 4} ${fy(3)}`, c: "#fb7185", w: 2, dash: "5 4" },
  ];
  arcs.forEach((a) => {
    s += `<path d="${a.d}" fill="none" stroke="${a.c}" stroke-width="${a.w}" stroke-linecap="round" ${a.dash ? `stroke-dasharray="${a.dash}"` : ""}/>`;
  });
  s += figMarks(false);
  s += figTag(112, 38, `往前看 ${LESSON_LOOK_M} 米`, "#a5f3fc");
  s += figTag(214, 116, "扔掉", "#fecdd3");
  s += figTag(150, 132, "走这一下", "#a5f3fc");
  return figSvg(s);
}

// 7. MPPI：一条基准短线 + 十几条带抖动的碎试探线，最后平均成一步。
function figureMppi() {
  let s = figRoute();
  s += figDog(FIG_DOG_X, FIG_DOG_Y);
  s += figBlock(9, 3);
  const x = FIG_DOG_X, y = FIG_DOG_Y;
  s += `<path d="M${x} ${y} Q ${x + 30} ${y - 8} ${x + 62} ${y - 10}" fill="none" stroke="#22d3ee" stroke-width="3.2" stroke-linecap="round"/>`;
  const seeds = [-30, -24, -18, -13, -8, -3, 2, 7, 12, 17, 22, 27, 32, 38];
  seeds.forEach((off, i) => {
    const hit = off > 26;
    const seg = hit
      ? `M${x} ${y} L${x + 24} ${y + off * 0.4} L${x + 48} ${y + off * 0.75} L${fx(9) - 6} ${fy(3) - 6}`
      : `M${x} ${y} L${x + 20} ${y + off * 0.35} L${x + 38} ${y + off * 0.7 + (i % 3 - 1) * 3} L${x + 56} ${y + off * 0.9 + (i % 2 ? 4 : -4)}`;
    s += `<path d="${seg}" fill="none" stroke="#67e8f9" stroke-width="1.1" stroke-linecap="round" opacity="${hit ? 0.18 : 0.42}"/>`;
  });
  s += figArrow(x + 62, y - 10, x + 82, y - 13, "#22d3ee", 2.6);
  s += figMarks(false);
  s += figTag(96, 34, "基准", "#a5f3fc");
  s += figTag(182, 132, "好的几条平均一下", "#a5f3fc");
  return figSvg(s);
}

// 8. 动态避障：左中右三根探测线，中间碰到就减速，空的一侧往那边转。
function figureAvoid() {
  let s = figRoute();
  s += figDog(FIG_DOG_X, FIG_DOG_Y);
  s += figBlock(8, 2);
  const x = FIG_DOG_X, y = FIG_DOG_Y;
  s += `<line x1="${x + 18}" y1="${y - 6}" x2="${x + 62}" y2="${y - 34}" stroke="#4ade80" stroke-width="2.4" stroke-linecap="round"/>`;
  s += figArrow(x + 62, y - 34, x + 78, y - 44, "#4ade80", 2.4);
  s += `<line x1="${x + 18}" y1="${y}" x2="${fx(8) - 9}" y2="${y}" stroke="#fb7185" stroke-width="2.4" stroke-dasharray="5 4" stroke-linecap="round"/>`;
  s += `<line x1="${x + 18}" y1="${y + 6}" x2="${x + 52}" y2="${y + 30}" stroke="#fb7185" stroke-width="2.2" stroke-linecap="round"/>`;
  s += figMarks(false);
  s += figTag(96, 36, "往这边转", "#bbf7d0");
  s += figTag(150, 56, "减速", "#fecdd3");
  return figSvg(s);
}

// 代价地图那张：同一小栅格上并排三个状态，不跟单选切换。
function costFigure() {
  const px = [10, 128, 246], cell = 14, n = 5, gy = 32;
  const gx = (i) => px[i] + 19;
  const box = (i, c, r, fill, extra = "") =>
    `<rect x="${gx(i) + c * cell}" y="${gy + r * cell}" width="${cell}" height="${cell}" fill="${fill}" ${extra}/>`;
  let s = `<svg viewBox="0 0 360 168" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet" font-family="Microsoft YaHei, PingFang SC, system-ui, sans-serif"><rect width="360" height="168" fill="#0f172a"/>`;
  px.forEach((x, i) => {
    s += `<rect x="${x}" y="12" width="108" height="128" rx="10" fill="#16233a"/>`;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        s += box(i, c, r, "#f4efe4", 'stroke="#d8d1c2" stroke-width="0.6"');
      }
    }
  });
  // ① 只有墙：中心一个格子
  s += box(0, 2, 2, "#2f3a48");
  // ② 墙外多两圈加厚：紧挨墙的深，外面一圈浅，一眼看出越近越深
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const d = Math.max(Math.abs(c - 2), Math.abs(r - 2));
      if (d === 0) s += box(1, c, r, "#2f3a48");
      else if (d === 1) s += box(1, c, r, "rgba(245,158,11,0.68)");
      else if (d === 2) s += box(1, c, r, "rgba(251,191,36,0.26)");
    }
  }
  // ③ 红点障碍自己也有一圈加厚，旁边用狗身子示意：比一格宽
  const ox = gx(2) + 2 * cell + cell / 2, oy = gy + 2 * cell + cell / 2;
  s += `<circle cx="${ox}" cy="${oy}" r="18" fill="rgba(225,29,72,0.16)"/>`;
  s += `<circle cx="${ox}" cy="${oy}" r="17" fill="none" stroke="rgba(245,158,11,0.65)" stroke-width="3"/>`;
  s += `<circle cx="${ox}" cy="${oy}" r="6" fill="#e11d48" stroke="#fff" stroke-width="1"/>`;
  const dx = gx(2) + cell, dy = gy + 4 * cell + 3, dw = cell * 2, dh = cell - 5;
  s += `<rect x="${dx}" y="${dy}" width="${dw}" height="${dh}" rx="3" fill="#f7f4ee" stroke="#2a2724" stroke-width="0.8"/>`;
  s += `<path d="M${dx + dw},${dy + 1} L${dx + dw + 6},${dy + dh / 2} L${dx + dw},${dy + dh - 1} Z" fill="#c4552a"/>`;
  s += figTag(px[0] + 26, 160, "栅格", "#e2e8f0", 12);
  s += figTag(px[1] + 26, 160, "加厚", "#fde68a", 12);
  s += figTag(px[2] + 16, 160, "演示障碍", "#fecdd3", 12);
  s += figTag(px[2] + 8, 128, "狗比一格宽", "#cbd5e1", 10);
  return s + "</svg>";
}

function lessonFigure(kind) {
  switch (kind) {
    case "dijkstra": return figureDijkstra();
    case "astar": return figureAstar();
    case "rrt": return figureRrt();
    case "rrtstar": return figureRrtstar();
    case "none": return figureFollow();
    case "dwa": return figureDwa();
    case "mppi": return figureMppi();
    case "avoid": return figureAvoid();
    default: return figSvg(figMarks());
  }
}

function showLesson(kind, box) {
  const item = LESSONS[kind];
  if (!item || !box) return;
  box.innerHTML = `<strong>${item[0]}</strong>${lessonFigure(item[1])}<p>${item[2]}</p>`;
}
function paintCells(cells, color) {
  const map = mapOnScreen();
  if (!hctx || !map) return;
  hctx.fillStyle = color;
  cells.forEach(([col, row]) => hctx.fillRect(col, map.height - 1 - row, 1, 1));
}
function learnGoalBody() {
  const place = $("learn-place").value;
  if (place) return { place };
  if (clickGoal) return { x: clickGoal.x, y: clickGoal.y };
  return null;
}
function playFrames(result) {
  const map = mapOnScreen();
  const frames = result.frames || [];
  if (map) {
    heat = document.createElement("canvas");
    heat.width = map.width;
    heat.height = map.height;
    hctx = heat.getContext("2d");
  }
  anim = { edges: [], rewires: [], samples: [] };
  let hot = [];
  let index = 0;
  const token = ++playToken;
  function finish() {
    if (token !== playToken) return;
    animating = false;
    preview = result.path && result.path.length ? result : null;
    const bits = [];
    if (result.expanded) bits.push(`展开 ${result.expanded} 个格子`);
    if (result.nodes) bits.push(`树上 ${result.nodes} 个点`);
    const tail = bits.length ? `（${bits.join("，")}）` : "";
    $("learn-status").textContent = result.ok
      ? `动画结束${tail}。路径只画在图上，狗还没走。`
      : (result.error || "没有找到路");
    draw();
  }
  function step() {
    if (token !== playToken) return;
    if (index >= frames.length) {
      finish();
      return;
    }
    const frame = frames[index++];
    if (frame.t === "wave") {
      if (hot.length) paintCells(hot, "rgba(37,99,235,0.55)");
      paintCells(frame.cells || [], "rgba(250,204,21,0.95)");
      hot = frame.cells || [];
    } else if (frame.t === "sample") {
      anim.samples.push(frame);
      if (anim.samples.length > 30) anim.samples.shift();
      if (frame.edge) anim.edges.push(frame.edge);
      (frame.rewires || []).forEach((edge) => anim.rewires.push(edge));
    }
    draw();
    setTimeout(step, frame.t === "wave" ? 55 : 24);
  }
  if (!frames.length) finish();
  else step();
}
async function runTrace(animate) {
  const goal = learnGoalBody();
  if (!goal) {
    $("learn-status").textContent = "先在地图上点一个位置，或选择地点。";
    return;
  }
  playToken += 1;
  animating = !!animate;
  heat = null;
  anim = null;
  $("learn-status").textContent = animate ? "正在计算搜索过程…" : "正在规划…";
  let result;
  try {
    result = await post("/api/learn/trace", Object.assign({ planner: document.querySelector("input[name=global-planner]:checked").value, animate }, goal));
  } catch (err) {
    animating = false;
    $("learn-status").textContent = "控制台没有回应";
    return;
  }
  if (!animate) {
    animating = false;
    preview = result.ok ? result : null;
    $("learn-status").textContent = result.ok ? "路径已画上，狗还没走。" : (result.error || "没有找到路");
    draw();
    return;
  }
  playFrames(result);
}

document.querySelectorAll("input[name=global-planner]").forEach((el) => {
  el.addEventListener("change", () => showLesson(el.value, $("global-explain")));
});
document.querySelectorAll("input[name=local-planner]").forEach((el) => {
  el.addEventListener("change", () => {
    showLesson(el.value, $("local-explain"));
    renderTune(el.value);
    post("/api/learn/demo", Object.assign({ op: "local", local: el.value }, tunePayload()));
  });
});
document.querySelectorAll("input[name=learn-click]").forEach((el) => {
  el.addEventListener("change", () => {
    learnClick = el.value;
    document.body.classList.toggle("drag-dog", tab === "learn" && learnClick === "dog");
  });
});
$("show-cost").addEventListener("change", () => { showCost = $("show-cost").checked; draw(); });
$("learn-play").onclick = () => runTrace(true);
$("learn-preview").onclick = () => runTrace(false);
$("learn-demo").onclick = async () => {
  const result = await post("/api/learn/demo", {
    op: "start",
    scale: Number($("demo-scale").value),
    local: document.querySelector("input[name=local-planner]:checked").value,
    planner: document.querySelector("input[name=global-planner]:checked").value,
  });
  $("learn-status").textContent = result.ok ? "演示开始，没给真机发速度。" : (result.error || "没有开始演示");
};
$("learn-demo-stop").onclick = () => post("/api/nav/stop", {});
$("demo-scale").addEventListener("input", () => {
  const scale = Number($("demo-scale").value);
  $("demo-scale-label").textContent = Number.isInteger(scale) ? String(scale) : String(scale);
  post("/api/learn/demo", { op: "scale", scale });
});
$("learn-start").onclick = async () => {
  const goal = learnGoalBody();
  if (!goal) {
    $("learn-status").textContent = "先在地图上点一个位置，或选择地点。";
    return;
  }
  playToken += 1;
  animating = false;
  const result = await post("/api/learn/start", Object.assign({
    planner: document.querySelector("input[name=global-planner]:checked").value,
    local: document.querySelector("input[name=local-planner]:checked").value,
  }, goal));
  if (!result.ok) $("learn-status").textContent = result.error || "没有开始";
};
$("learn-stop").onclick = () => post("/api/nav/stop", {});
$("block-path").onclick = async () => {
  const result = await post("/api/learn/obstacle", { op: "path", shape: obstacleShape() });
  if (!result.ok) $("learn-status").textContent = result.error || "没能放上障碍";
};
$("block-side").onclick = async () => {
  const result = await post("/api/learn/obstacle", { op: "side" });
  if (!result.ok) $("learn-status").textContent = result.error || "没能放上障碍";
};
$("delete-last").onclick = () => {
  const list = (state && state.learn && state.learn.obstacles) || [];
  if (!list.length) {
    noteDog("还没有演示障碍。");
    return;
  }
  post("/api/learn/obstacle", { op: "delete", index: list.length - 1 }).then((r) => {
    if (!r.ok && r.error) noteDog(r.error);
    else noteDog("刚放的障碍已删掉。");
  });
};
$("clear-blocks").onclick = () => {
  const had = ((state && state.learn && state.learn.obstacles) || []).length;
  if (state && state.learn) {
    state.learn.obstacles = [];
    obstacleRev = -1;
  }
  draw();
  post("/api/learn/obstacle", { op: "clear" }).then((r) => {
    if (!r.ok && r.error) noteDog(r.error);
    else if (!had) noteDog("现在没有演示障碍。黄橙色是墙边加厚，清不掉。");
    else noteDog("演示障碍已清掉。黄橙色是墙边加厚，会留着。");
  });
};
$("learn-retry").onclick = async () => {
  const result = await post("/api/learn/retry", {});
  if (!result.ok) $("learn-status").textContent = result.error || "现在不能重试";
};
const costBox = $("cost-figure");
if (costBox) costBox.innerHTML = costFigure();
showLesson("astar", $("global-explain"));
showLesson("none", $("local-explain"));
renderTune("none");

setInterval(poll, 500);
poll();
document.body.classList.add("view-3d");

const cloudCanvas = document.getElementById("cloud");
const gl = cloudCanvas.getContext("webgl", { antialias: false, preserveDrawingBuffer: false });
const cloudCam = { yaw: 0.9, pitch: 0.55, dist: 8 };
let cloudTarget = [0, 0, 0];
let cloudSeq = -1;
let accCount = 0;
let liveCount = 0;

function matMul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

function lookAt(eye, target, up) {
  const zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  let zl = Math.hypot(zx, zy, zz) || 1;
  const fz = [zx / zl, zy / zl, zz / zl];
  const rx = up[1] * fz[2] - up[2] * fz[1];
  const ry = up[2] * fz[0] - up[0] * fz[2];
  const rz = up[0] * fz[1] - up[1] * fz[0];
  let rl = Math.hypot(rx, ry, rz) || 1;
  const fx = [rx / rl, ry / rl, rz / rl];
  const ux = [fz[1] * fx[2] - fz[2] * fx[1], fz[2] * fx[0] - fz[0] * fx[2], fz[0] * fx[1] - fz[1] * fx[0]];
  const m = new Float32Array(16);
  m[0] = fx[0]; m[1] = ux[0]; m[2] = fz[0];
  m[4] = fx[1]; m[5] = ux[1]; m[6] = fz[1];
  m[8] = fx[2]; m[9] = ux[2]; m[10] = fz[2];
  m[12] = -(fx[0] * eye[0] + fx[1] * eye[1] + fx[2] * eye[2]);
  m[13] = -(ux[0] * eye[0] + ux[1] * eye[1] + ux[2] * eye[2]);
  m[14] = -(fz[0] * eye[0] + fz[1] * eye[1] + fz[2] * eye[2]);
  m[15] = 1;
  return m;
}

let cloudProg = null;
let accBuf = null;
let liveBuf = null;
if (gl) {
  const vs = `attribute vec3 aPos; uniform mat4 uMvp; uniform float uSize; varying float vH;
    void main() { gl_Position = uMvp * vec4(aPos, 1.0); gl_PointSize = uSize; vH = aPos.y; }`;
  const fs = `precision mediump float; varying float vH; uniform vec3 uTint; uniform float uRainbow;
    void main() {
      vec2 p = gl_PointCoord * 2.0 - 1.0;
      if (dot(p, p) > 1.0) discard;
      float h = clamp((vH + 0.2) / 1.6, 0.0, 1.0);
      vec3 low = vec3(0.22, 0.38, 0.95);
      vec3 mid = vec3(0.25, 0.82, 0.55);
      vec3 high = vec3(0.98, 0.72, 0.22);
      vec3 rainbow = h < 0.5 ? mix(low, mid, h * 2.0) : mix(mid, high, (h - 0.5) * 2.0);
      gl_FragColor = vec4(mix(uTint, rainbow, uRainbow), 1.0);
    }`;
  function shader(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  }
  cloudProg = gl.createProgram();
  gl.attachShader(cloudProg, shader(gl.VERTEX_SHADER, vs));
  gl.attachShader(cloudProg, shader(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(cloudProg);
  accBuf = gl.createBuffer();
  liveBuf = gl.createBuffer();
}

function worldToGl(x, y, z) {
  return [x, z, -y];
}

function paintCloud(acc, live) {
  if (!gl || !cloudProg) return;
  syncCanvas(cloudCanvas);
  const eyeYaw = cloudCam.yaw;
  const eyePitch = Math.max(0.12, Math.min(1.35, cloudCam.pitch));
  cloudCam.pitch = eyePitch;
  const dist = cloudCam.dist;
  const eye = [
    cloudTarget[0] + dist * Math.cos(eyePitch) * Math.cos(eyeYaw),
    cloudTarget[1] + dist * Math.sin(eyePitch),
    cloudTarget[2] + dist * Math.cos(eyePitch) * Math.sin(eyeYaw),
  ];
  const view = lookAt(eye, cloudTarget, [0, 1, 0]);
  const proj = perspective(0.9, cloudCanvas.width / cloudCanvas.height, 0.05, 80);
  const mvp = matMul(proj, view);
  gl.viewport(0, 0, cloudCanvas.width, cloudCanvas.height);
  gl.clearColor(0.09, 0.12, 0.16, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  gl.useProgram(cloudProg);
  gl.uniformMatrix4fv(gl.getUniformLocation(cloudProg, "uMvp"), false, mvp);
  const posLoc = gl.getAttribLocation(cloudProg, "aPos");
  gl.enableVertexAttribArray(posLoc);
  function drawBuf(buf, data, count, tint, size) {
    if (!count) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, 0, 0);
    gl.uniform3fv(gl.getUniformLocation(cloudProg, "uTint"), tint);
    gl.uniform1f(gl.getUniformLocation(cloudProg, "uSize"), size);
    gl.uniform1f(gl.getUniformLocation(cloudProg, "uRainbow"), tint[0] > 0.9 ? 0.0 : 1.0);
    gl.drawArrays(gl.POINTS, 0, count);
  }
  drawBuf(accBuf, acc, accCount, [0.45, 0.78, 0.95], 2.2);
  drawBuf(liveBuf, live, liveCount, [1.0, 0.86, 0.35], 3.0);
}

function recolor(src, count) {
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const x = src[i * 3], y = src[i * 3 + 1], z = src[i * 3 + 2];
    const g = worldToGl(x, y, z);
    out[i * 3] = g[0];
    out[i * 3 + 1] = g[1];
    out[i * 3 + 2] = g[2];
  }
  return out;
}

async function pollCloud() {
  if (tab !== "mapping" || !gl) return;
  try {
    const res = await fetch("/cloud.bin");
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 28) return;
    const head = new DataView(buf);
    const seq = head.getUint32(0, true);
    const nAcc = head.getUint32(4, true);
    const nLive = head.getUint32(8, true);
    const rx = head.getFloat32(12, true);
    const ry = head.getFloat32(16, true);
    const rz = head.getFloat32(20, true);
    cloudTarget = worldToGl(rx, ry, rz);
    const need = 28 + (nAcc + nLive) * 12;
    if (buf.byteLength < need) return;
    if (seq !== cloudSeq) {
      cloudSeq = seq;
      const accBytes = nAcc * 12;
      const accSrc = new Float32Array(buf, 28, nAcc * 3);
      const liveSrc = new Float32Array(buf, 28 + accBytes, nLive * 3);
      accCount = nAcc;
      liveCount = nLive;
      paintCloud(recolor(accSrc, nAcc), recolor(liveSrc, nLive));
      if (!nAcc && !nLive) {
        gl.clearColor(0.09, 0.12, 0.16, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    } else {
      paintCloud(lastAcc, lastLive);
    }
  } catch (err) {
    /* mapping view can wait until the cloud arrives */
  }
}

let lastAcc = new Float32Array(0);
let lastLive = new Float32Array(0);
const _paint = paintCloud;
paintCloud = function (acc, live) {
  lastAcc = acc;
  lastLive = live;
  _paint(acc, live);
};

let cloudDrag = null;
cloudCanvas.addEventListener("pointerdown", (ev) => {
  if (ev.button !== 0) return;
  cloudDrag = [ev.clientX, ev.clientY, cloudCam.yaw, cloudCam.pitch];
  cloudCanvas.setPointerCapture(ev.pointerId);
});
cloudCanvas.addEventListener("pointermove", (ev) => {
  if (!cloudDrag) return;
  cloudCam.yaw = cloudDrag[2] - (ev.clientX - cloudDrag[0]) * 0.008;
  cloudCam.pitch = cloudDrag[3] + (ev.clientY - cloudDrag[1]) * 0.006;
  paintCloud(lastAcc, lastLive);
});
cloudCanvas.addEventListener("pointerup", () => { cloudDrag = null; });
cloudCanvas.addEventListener("wheel", (ev) => {
  ev.preventDefault();
  cloudCam.dist = Math.min(30, Math.max(1.2, cloudCam.dist * (ev.deltaY < 0 ? 0.9 : 1.1)));
  paintCloud(lastAcc, lastLive);
}, { passive: false });
setInterval(pollCloud, 250);
pollCloud();
window.addEventListener("resize", () => {
  draw();
  if (tab === "mapping") paintCloud(lastAcc, lastLive);
});
