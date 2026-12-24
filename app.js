import * as THREE from "three";
import { MindARThree } from "mindar-image-three";

const params = new URLSearchParams(window.location.search);
const tankId = params.get("ho") || "1";
const isDebug = params.get("debug") === "1";

const el = (id) => document.getElementById(id);
const arContainer = el("arContainer");
const freezeCanvas = el("freezeCanvas");
const fallback2D = el("fallback2D");
const fallbackImg = el("fallbackImg");
const svgLayer = el("svgLayer");
const labelsLayer = el("labelsLayer");
const hudTop = el("hudTop");
const scanHint = el("scanHint");
const scanFrame = el("scanFrame");
const scanHintText = el("scanHintText");
const skipQrBtn = el("skipQrBtn");
const startScreen = el("startScreen");
const startBtn = el("startBtn");
const open2DStartBtn = el("open2DStartBtn");
const freezeBtn = el("freezeBtn");
const mode2DBtn = el("mode2DBtn");
const statusText = el("statusText");
const plantCard = el("plantCard");
const inAppWarning = el("inAppWarning");

let tankData = null;
let items = [];
let selectedId = null;
let mindarThree = null;
let isTracking = false;
let isFrozen = false;
let is2DMode = false;
let arStarted = false;
let step = "scan-qr"; // "scan-qr" -> "aim-plants"
let lastQrCheck = 0;
let syncDebugUI = null;

const tmpVec = new THREE.Vector3();
const SVG_NS = "http://www.w3.org/2000/svg";
const qrCanvas = document.createElement("canvas");
const qrCtx = qrCanvas.getContext("2d", { willReadFrequently: true });

// 1. Cảnh báo nếu khách mở từ Zalo / Facebook / Messenger
const isInApp = /Zalo|FBAN|FBAV|FB_IAB|Instagram|Line|TikTok|BytedanceWebview|MicroMessenger/i.test(
  navigator.userAgent || ""
);
if (isInApp) {
  inAppWarning.hidden = false;
  el("dismissWarnBtn").addEventListener("click", () => {
    inAppWarning.hidden = true;
  });
}

// 2. Tải dữ liệu hồ từ plants.json
async function initData() {
  try {
    const res = await fetch(`./plants.json?v=${Date.now()}`);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const allData = await res.json();
    tankData = allData[tankId] || allData["1"];

    el("startTitle").textContent = tankData.title;
    el("tankTitle").textContent = tankData.title;
    el("tankSubtitle").textContent = tankData.subtitle;
    fallbackImg.src = tankData.photo2d;
    startBtn.disabled = false;
    buildOverlayElements();
    if (isDebug) setupDebugPanel();
  } catch (err) {
    statusText.textContent = "Lỗi đọc file plants.json (kiểm tra lại dấu phẩy hoặc dấu ngoặc trong file).";
    console.error(err);
  }
}

// 3. Tạo nhãn tên (4 trái + 4 phải) và đường stroke SVG
function buildOverlayElements() {
  svgLayer.innerHTML = "";
  labelsLayer.innerHTML = "";
  items = tankData.plants.map((p) => {
    const lineEl = document.createElementNS(SVG_NS, "polyline");
    lineEl.setAttribute("class", "callout-line");

    const dotOuter = document.createElementNS(SVG_NS, "circle");
    dotOuter.setAttribute("class", "callout-dot-outer");
    dotOuter.setAttribute("r", "7");

    const dotInner = document.createElementNS(SVG_NS, "circle");
    dotInner.setAttribute("class", "callout-dot-inner");
    dotInner.setAttribute("r", "2.6");

    svgLayer.append(lineEl, dotOuter, dotInner);

    const labelEl = document.createElement("button");
    labelEl.type = "button";
    labelEl.className = `plant-label ${p.side}`;
    labelEl.textContent = p.name;

    const topPercent = 20 + (p.slot ?? 0) * 13;
    labelEl.style.top = `${topPercent}%`;
    if (p.side === "left") labelEl.style.left = "8px";
    else labelEl.style.right = "8px";

    labelEl.addEventListener("click", () => selectPlant(p.id));
    labelsLayer.appendChild(labelEl);

    return {
      data: p,
      node: new THREE.Object3D(),
      lineEl,
      dotOuter,
      dotInner,
      labelEl,
      sx: null,
      sy: null,
    };
  });
  setOverlayVisible(false);
}

function setOverlayVisible(visible) {
  const op = visible ? "1" : "0";
  svgLayer.style.opacity = op;
  labelsLayer.style.opacity = op;
  labelsLayer.style.pointerEvents = visible ? "auto" : "none";
}

function drawCallout(item, sx, sy) {
  const r = item.labelEl.getBoundingClientRect();
  const isLeft = item.data.side === "left";
  const lx = isLeft ? r.right : r.left;
  const ly = r.top + r.height / 2;
  const stubX = isLeft ? lx + 12 : lx - 12;

  item.lineEl.setAttribute("points", `${lx},${ly} ${stubX},${ly} ${sx},${sy}`);
  item.dotOuter.setAttribute("cx", sx);
  item.dotOuter.setAttribute("cy", sy);
  item.dotInner.setAttribute("cx", sx);
  item.dotInner.setAttribute("cy", sy);
}

function selectPlant(id) {
  selectedId = !isDebug && selectedId === id ? null : id;
  items.forEach((it) => {
    const active = it.data.id === selectedId;
    const dimmed = selectedId !== null && !active;
    it.labelEl.classList.toggle("is-active", active);
    it.labelEl.classList.toggle("is-dimmed", dimmed);
    it.lineEl.classList.toggle("is-active", active);
    it.lineEl.classList.toggle("is-dimmed", dimmed);
    it.dotOuter.classList.toggle("is-dimmed", dimmed);
    it.dotInner.classList.toggle("is-dimmed", dimmed);
  });

  if (isDebug && syncDebugUI && selectedId) {
    syncDebugUI(selectedId);
    return;
  }

  if (selectedId) {
    const found = items.find((it) => it.data.id === selectedId).data;
    el("cardName").textContent = found.name;
    el("cardSci").textContent = found.scientific;
    el("cardNote").textContent = found.note;
    plantCard.hidden = false;
  } else {
    plantCard.hidden = true;
  }
}

el("closeCard").addEventListener("click", () => {
  if (selectedId) selectPlant(selectedId);
});

// 4. Quản lý 2 bước: Quét QR chân hồ -> Lia lên thảm thực vật
function setStep(nextStep) {
  step = nextStep;
  if (step === "scan-qr") {
    scanFrame.className = "scan-frame qr-box";
    scanHintText.innerHTML = "Đưa camera lại gần mã QR ở chân hồ";
    skipQrBtn.hidden = false;
    freezeBtn.hidden = true;
    scanHint.hidden = false;
    setOverlayVisible(false);
  } else {
    scanFrame.className = "scan-frame tank-box";
    scanHintText.innerHTML = "Đã nhận diện hồ ✓<br/>Hãy lia camera lên thảm thực vật ↑";
    skipQrBtn.hidden = true;
    freezeBtn.hidden = is2DMode;
    if (isTracking && !is2DMode) {
      scanHint.hidden = true;
      setOverlayVisible(true);
    } else if (!is2DMode) {
      scanHint.hidden = false;
      setOverlayVisible(false);
    }
  }
}

skipQrBtn.addEventListener("click", () => setStep("aim-plants"));

function checkQrFrame(video) {
  if (!window.jsQR || !video || video.readyState < 2 || !video.videoWidth) return;
  const now = performance.now();
  if (now - lastQrCheck < 200) return;
  lastQrCheck = now;

  const w = 480;
  const h = Math.round((video.videoHeight / video.videoWidth) * w);
  qrCanvas.width = w;
  qrCanvas.height = h;
  qrCtx.drawImage(video, 0, 0, w, h);

  const imgData = qrCtx.getImageData(0, 0, w, h);
  const code = window.jsQR(imgData.data, imgData.width, imgData.height, {
    inversionAttempts: "attemptBoth", // Đọc được cả QR trắng trên nền tối
  });

  if (code && code.data && (code.data.includes("http") || code.data.includes("ho="))) {
    if (navigator.vibrate) navigator.vibrate(40);
    setStep("aim-plants");
  }
}

// 5. Khởi chạy WebAR (chạy mượt trên cả Safari iOS và Chrome Android)
async function startAR() {
  startBtn.disabled = true;
  statusText.textContent = "Đang nạp dữ liệu & mở camera...";

  try {
    mindarThree = new MindARThree({
      container: arContainer,
      imageTargetSrc: tankData.target,
      uiLoading: "no",
      uiScanning: "no",
      uiError: "no",
      filterMinCF: 0.0005,
      filterBeta: 0.005,
      warmupTolerance: 4,
      missTolerance: 8,
    });

    const { renderer, scene, camera } = mindarThree;
    const anchor = mindarThree.addAnchor(0);

    items.forEach((it) => {
      it.node.position.set(it.data.x, it.data.y, it.data.z);
      anchor.group.add(it.node);
    });

    anchor.onTargetFound = () => {
      isTracking = true;
      items.forEach((it) => { it.sx = null; it.sy = null; });
      if (!is2DMode && step === "aim-plants") {
        scanHint.hidden = true;
        setOverlayVisible(true);
      }
    };

    anchor.onTargetLost = () => {
      isTracking = false;
      if (!isFrozen && !is2DMode && step === "aim-plants") {
        setOverlayVisible(false);
        scanHintText.innerHTML = "Hãy đưa camera hướng vào mặt trước thảm thực vật";
        scanHint.hidden = false;
      }
    };

    await mindarThree.start();
    arStarted = true;
    startScreen.hidden = true;
    hudTop.hidden = false;

    const arVideo = arContainer.querySelector("video");
    setStep(isDebug ? "aim-plants" : "scan-qr");

    const smoothFactor = 0.28;
    renderer.setAnimationLoop(() => {
      renderer.render(scene, camera);

      if (step === "scan-qr" && !is2DMode && !isFrozen) {
        checkQrFrame(arVideo);
        return;
      }

      if (isTracking && !isFrozen && !is2DMode && step === "aim-plants") {
        scene.updateMatrixWorld(true);
        const cRect = renderer.domElement.getBoundingClientRect();
        items.forEach((it) => {
          it.node.getWorldPosition(tmpVec);
          tmpVec.project(camera);
          if (tmpVec.z < -1 || tmpVec.z > 1) return;

          const rawX = cRect.left + (tmpVec.x * 0.5 + 0.5) * cRect.width;
          const rawY = cRect.top + (-tmpVec.y * 0.5 + 0.5) * cRect.height;
          if (it.sx === null) {
            it.sx = rawX;
            it.sy = rawY;
          } else {
            it.sx += (rawX - it.sx) * smoothFactor;
            it.sy += (rawY - it.sy) * smoothFactor;
          }
          drawCallout(it, it.sx, it.sy);
        });
      }
    });
  } catch (err) {
    console.error(err);
    statusText.textContent = "Không mở được camera. Hãy kiểm tra quyền Camera hoặc bấm Xem sơ đồ 2D.";
    startBtn.disabled = false;
  }
}

// 6. Nút Ghim hình
freezeBtn.addEventListener("click", () => {
  if (!arStarted || is2DMode || step !== "aim-plants") return;
  if (!isFrozen) {
    const video = arContainer.querySelector("video");
    if (!video || !isTracking) return;
    const dpr = window.devicePixelRatio || 1;
    freezeCanvas.width = window.innerWidth * dpr;
    freezeCanvas.height = window.innerHeight * dpr;
    const ctx = freezeCanvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const vRect = video.getBoundingClientRect();
    ctx.drawImage(video, vRect.left, vRect.top, vRect.width, vRect.height);
    freezeCanvas.hidden = false;
    isFrozen = true;
    freezeBtn.textContent = "Tiếp tục quét";
    freezeBtn.classList.add("active");
    setOverlayVisible(true);
    scanHint.hidden = true;
  } else {
    freezeCanvas.hidden = true;
    isFrozen = false;
    freezeBtn.textContent = "Ghim hình";
    freezeBtn.classList.remove("active");
    if (!isTracking) {
      setOverlayVisible(false);
      scanHint.hidden = false;
    }
  }
});

// 7. Chế độ Sơ đồ 2D dự phòng
function render2DCallouts() {
  const r = fallbackImg.getBoundingClientRect();
  if (!r.width || !r.height) return;
  items.forEach((it) => {
    const sx = r.left + (it.data.x2d / 100) * r.width;
    const sy = r.top + (it.data.y2d / 100) * r.height;
    drawCallout(it, sx, sy);
  });
}

function toggle2DMode(forceOn) {
  is2DMode = typeof forceOn === "boolean" ? forceOn : !is2DMode;
  startScreen.hidden = true;
  hudTop.hidden = false;
  fallback2D.hidden = !is2DMode;
  mode2DBtn.classList.toggle("active", is2DMode);
  mode2DBtn.textContent = is2DMode ? "Quay lại AR" : "Sơ đồ 2D";

  if (is2DMode) {
    scanHint.hidden = true;
    freezeBtn.hidden = true;
    setOverlayVisible(true);
    if (fallbackImg.complete && fallbackImg.naturalWidth > 0) {
      requestAnimationFrame(render2DCallouts);
    } else {
      fallbackImg.onload = () => requestAnimationFrame(render2DCallouts);
    }
  } else {
    if (!arStarted) {
      startAR();
    } else {
      freezeBtn.hidden = step !== "aim-plants";
      const showAR = step === "aim-plants" && (isTracking || isFrozen);
      setOverlayVisible(showAR);
      scanHint.hidden = showAR;
    }
  }
}

mode2DBtn.addEventListener("click", () => toggle2DMode());
open2DStartBtn.addEventListener("click", () => toggle2DMode(true));
startBtn.addEventListener("click", startAR);
window.addEventListener("resize", () => { if (is2DMode) render2DCallouts(); });

// 8. Bảng cân chỉnh ẩn (?debug=1)
function setupDebugPanel() {
  const panel = el("debugPanel");
  const select = el("dbgSelect");
  const slX = el("slX"), slY = el("slY"), slZ = el("slZ");
  const valX = el("valX"), valY = el("valY"), valZ = el("valZ");
  panel.hidden = false;

  items.forEach((it) => {
    const opt = document.createElement("option");
    opt.value = it.data.id;
    opt.textContent = it.data.name;
    select.appendChild(opt);
  });

  const loadSelected = () => {
    const it = items.find((i) => i.data.id === select.value);
    if (!it) return;
    slX.value = it.data.x;
    slY.value = it.data.y;
    slZ.value = it.data.z;
    valX.textContent = it.data.x.toFixed(3);
    valY.textContent = it.data.y.toFixed(3);
    valZ.textContent = it.data.z.toFixed(3);
    if (selectedId !== it.data.id) selectPlant(it.data.id);
  };

  syncDebugUI = (id) => {
    if (select.value !== id) select.value = id;
    loadSelected();
  };

  const applySliders = () => {
    const it = items.find((i) => i.data.id === select.value);
    if (!it) return;
    it.data.x = parseFloat(slX.value);
    it.data.y = parseFloat(slY.value);
    it.data.z = parseFloat(slZ.value);
    valX.textContent = it.data.x.toFixed(3);
    valY.textContent = it.data.y.toFixed(3);
    valZ.textContent = it.data.z.toFixed(3);
    it.node.position.set(it.data.x, it.data.y, it.data.z);
  };

  select.addEventListener("change", loadSelected);
  [slX, slY, slZ].forEach((s) => s.addEventListener("input", applySliders));

  el("dbgCopy").addEventListener("click", async () => {
    const json = JSON.stringify(items.map((i) => i.data), null, 2);
    try {
      await navigator.clipboard.writeText(json);
      el("dbgCopy").textContent = "Đã copy!";
      setTimeout(() => (el("dbgCopy").textContent = "Copy JSON"), 1500);
    } catch {
      prompt("Copy toàn bộ đoạn này dán vào mục plants của hồ trong plants.json:", json);
    }
  });

  if (items.length > 0) loadSelected();
}

initData();