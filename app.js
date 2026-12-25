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
const fallbackError = el("fallbackError");
const svgLayer = el("svgLayer");
const dotsLayer = el("dotsLayer");
const hudTop = el("hudTop");
const scanHint = el("scanHint");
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
let syncDebugUI = null;
let lastFrameTime = performance.now();

const tmpVec = new THREE.Vector3();
const SVG_NS = "http://www.w3.org/2000/svg";

function swapImagesPath(src) {
  if (!src) return null;
  if (src.includes("./images/")) return src.replace("./images/", "./");
  if (src.startsWith("./")) return src.replace("./", "./images/");
  return null;
}

// 1. Cảnh báo nếu mở trong Zalo / Facebook / Messenger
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

    fallbackImg.dataset.triedAlt = "";
    fallbackImg.onload = () => {
      fallbackError.hidden = true;
    };
    fallbackImg.onerror = () => {
      if (!fallbackImg.dataset.triedAlt) {
        fallbackImg.dataset.triedAlt = "1";
        const alt = swapImagesPath(tankData.photo2d);
        if (alt) {
          fallbackImg.src = alt;
          return;
        }
      }
      fallbackError.hidden = false;
    };
    fallbackImg.src = tankData.photo2d;
    startBtn.disabled = false;

    buildOverlayElements();
    if (isDebug) setupDebugPanel();
    requestAnimationFrame(animateOverlay);
  } catch (err) {
    statusText.textContent = "Lỗi đọc file plants.json (kiểm tra dấu phẩy hoặc dấu ngoặc).";
    console.error(err);
  }
}

// 3. Tạo 8 chấm thiết kế (tự thử cả ./dot.png lẫn ./images/dot.png)
function buildOverlayElements() {
  svgLayer.innerHTML = "";
  dotsLayer.innerHTML = "";
  const dotImgSrc = tankData.dotImage || "./dot.png";

  items = tankData.plants.map((p) => {
    const lineEl = document.createElementNS(SVG_NS, "polyline");
    lineEl.setAttribute("class", "callout-line");
    lineEl.style.opacity = "0";

    const endDot = document.createElementNS(SVG_NS, "circle");
    endDot.setAttribute("class", "callout-end-dot");
    endDot.setAttribute("r", "3");
    endDot.style.opacity = "0";

    svgLayer.append(lineEl, endDot);

    const dotBtn = document.createElement("button");
    dotBtn.type = "button";
    dotBtn.className = "plant-dot";
    dotBtn.setAttribute("aria-label", p.name);

    const pulse = document.createElement("span");
    pulse.className = "dot-pulse";

    const fallback = document.createElement("span");
    fallback.className = "dot-fallback";
    fallback.hidden = true;

    const icon = document.createElement("img");
    icon.className = "dot-icon";
    icon.alt = "";
    icon.onerror = () => {
      if (!icon.dataset.triedAlt) {
        icon.dataset.triedAlt = "1";
        const alt = swapImagesPath(dotImgSrc);
        if (alt) {
          icon.src = alt;
          return;
        }
      }
      icon.hidden = true;
      fallback.hidden = false;
    };
    icon.src = dotImgSrc;

    dotBtn.append(pulse, icon, fallback);

    if (isDebug) {
      const tag = document.createElement("span");
      tag.className = "dot-debug-tag";
      tag.textContent = p.name;
      dotBtn.appendChild(tag);
    }

    dotBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      selectPlant(p.id);
    });
    dotsLayer.appendChild(dotBtn);

    return {
      data: p,
      node: new THREE.Object3D(),
      lineEl,
      endDot,
      dotBtn,
      sx: null,
      sy: null,
      strokeProgress: 0,
    };
  });

  setOverlayVisible(false);
}

function setOverlayVisible(visible) {
  svgLayer.classList.toggle("is-visible", visible);
  dotsLayer.classList.toggle("is-visible", visible);
  if (!visible && !isDebug) {
    selectPlant(null);
  }
}

// 4. Chọn chấm -> kéo stroke mới & tự thu stroke cũ
function selectPlant(id) {
  if (id === null) {
    selectedId = null;
  } else {
    selectedId = !isDebug && selectedId === id ? null : id;
  }

  items.forEach((it) => {
    const active = it.data.id === selectedId;
    const dimmed = selectedId !== null && !active;
    it.dotBtn.classList.toggle("is-active", active);
    it.dotBtn.classList.toggle("is-dimmed", dimmed);
  });

  if (isDebug) {
    if (syncDebugUI && selectedId) syncDebugUI(selectedId);
    return;
  }

  if (selectedId) {
    const found = items.find((it) => it.data.id === selectedId).data;
    el("cardName").textContent = found.name;
    el("cardSci").textContent = found.scientific;
    el("cardNote").textContent = found.note;
    plantCard.classList.add("is-open");
  } else {
    plantCard.classList.remove("is-open");
  }
}

el("closeCard").addEventListener("click", (e) => {
  e.stopPropagation();
  selectPlant(null);
});

document.addEventListener("click", (e) => {
  if (isDebug || !selectedId) return;
  if (e.target.closest(".plant-dot, #plantCard, #hudTop, #debugPanel, #startScreen, #inAppWarning")) {
    return;
  }
  selectPlant(null);
});

// 5. Vòng lặp vẽ 8 chấm & hiệu ứng kéo/thu stroke chống lật nét
function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function updateStroke(it, dt, cardRect) {
  const target = it.data.id === selectedId && !isDebug ? 1 : 0;
  const speed = 1 / 0.36;

  if (it.strokeProgress < target) {
    it.strokeProgress = Math.min(target, it.strokeProgress + dt * speed);
  } else if (it.strokeProgress > target) {
    it.strokeProgress = Math.max(target, it.strokeProgress - dt * speed);
  }

  if (it.strokeProgress <= 0.005 || it.sx === null || it.sy === null) {
    it.lineEl.style.opacity = "0";
    it.endDot.style.opacity = "0";
    return;
  }

  const eased = easeInOutCubic(it.strokeProgress);
  const sx = it.sx;
  const sy = it.sy;
  const minX = cardRect.left + 26;
  const maxX = cardRect.right - 26;
  const endY = cardRect.top;

  let pointsStr = "";
  let endX = clamp(sx, minX, maxX);
  let len = 0;

  if (sy < endY - 4) {
    const dy = endY - sy;
    const bend = Math.min(34, dy * 0.32);
    const dir = clamp((window.innerWidth / 2 - sx) / 80, -1, 1);
    const midX = clamp(sx + dir * bend, minX, maxX);
    const midY = sy + bend;
    endX = midX;

    len = Math.hypot(midX - sx, midY - sy) + Math.hypot(endX - midX, endY - midY);
    pointsStr = `${sx.toFixed(1)},${sy.toFixed(1)} ${midX.toFixed(1)},${midY.toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}`;
  } else {
    len = Math.hypot(endX - sx, endY - sy);
    pointsStr = `${sx.toFixed(1)},${sy.toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}`;
  }

  it.lineEl.setAttribute("points", pointsStr);
  it.
