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

// 3. Tạo 8 chấm thiết kế (./images/dot.png) và 8 đường stroke ẩn
function buildOverlayElements() {
  svgLayer.innerHTML = "";
  dotsLayer.innerHTML = "";
  const dotImgSrc = tankData.dotImage || "./images/dot.png";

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
    icon.src = dotImgSrc;
    icon.alt = "";
    icon.onerror = () => {
      icon.hidden = true;
      fallback.hidden = false;
    };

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

// 4. Chọn chấm -> mở stroke mới & tự thu stroke cũ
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

// 5. Vòng lặp 60fps: vị trí 8 chấm + kéo/thu stroke chống lật nét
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
  it.lineEl.style.opacity = "1";
  it.lineEl.style.strokeDasharray = `${len}`;
  it.lineEl.style.strokeDashoffset = `${len * (1 - eased)}`;

  it.endDot.setAttribute("cx", endX.toFixed(1));
  it.endDot.setAttribute("cy", endY.toFixed(1));
  it.endDot.style.opacity = eased > 0.88 ? "1" : "0";
}

function animateOverlay(now) {
  const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
  lastFrameTime = now;

  if (is2DMode && fallbackImg.complete && fallbackImg.naturalWidth > 0) {
    const r = fallbackImg.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      items.forEach((it) => {
        it.sx = r.left + (it.data.x2d / 100) * r.width;
        it.sy = r.top + (it.data.y2d / 100) * r.height;
      });
    }
  }

  const cardRect = plantCard.getBoundingClientRect();
  items.forEach((it) => {
    if (it.sx !== null && it.sy !== null) {
      it.dotBtn.style.visibility = "visible";
      it.dotBtn.style.transform = `translate3d(${it.sx.toFixed(1)}px, ${it.sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      updateStroke(it, dt, cardRect);
    } else {
      it.dotBtn.style.visibility = "hidden";
      it.lineEl.style.opacity = "0";
      it.endDot.style.opacity = "0";
    }
  });

  requestAnimationFrame(animateOverlay);
}

// 6. Khởi động Camera WebAR (nâng HD an toàn + lọc rung)
async function startAR() {
  if (!tankData) {
    statusText.textContent = "Chưa tải được dữ liệu plants.json.";
    return;
  }

  startBtn.disabled = true;
  statusText.textContent = "Đang nạp dữ liệu & mở camera...";
  arContainer.innerHTML = "";

  try {
    mindarThree = new MindARThree({
      container: arContainer,
      imageTargetSrc: tankData.target,
      uiLoading: "no",
      uiScanning: "no",
      uiError: "no",
      filterMinCF: 0.0001,
      filterBeta: 0.001,
      warmupTolerance: 6,
      missTolerance: 15,
    });

    const { renderer, scene, camera } = mindarThree;
    const anchor = mindarThree.addAnchor(0);

    items.forEach((it) => {
      it.node.position.set(it.data.x, it.data.y, it.data.z);
      anchor.group.add(it.node);
    });

    anchor.onTargetFound = () => {
      isTracking = true;
      if (!isFrozen) {
        items.forEach((it) => {
          it.sx = null;
          it.sy = null;
        });
        if (!is2DMode) {
          scanHint.hidden = true;
          setOverlayVisible(true);
        }
      }
    };

    anchor.onTargetLost = () => {
      isTracking = false;
      if (!isFrozen && !is2DMode) {
        setOverlayVisible(false);
        scanHint.hidden = false;
      }
    };

    // Nâng nét HD 1280x720 an toàn (nếu thiết bị không hỗ trợ sẽ tự lùi về mặc định)
    if (!window._arCamUpgraded && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      window._arCamUpgraded = true;
      try {
        const origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          if (constraints && constraints.video && typeof constraints.video === "object") {
            const enhanced = {
              ...constraints,
              video: {
                ...constraints.video,
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
            };
            try {
              return await origGetUserMedia(enhanced);
            } catch {
              return origGetUserMedia(constraints);
            }
          }
          return origGetUserMedia(constraints);
        };
      } catch (patchErr) {
        console.warn("Bỏ qua nâng HD:", patchErr);
      }
    }

    await mindarThree.start();
    arStarted = true;
    startScreen.hidden = true;
    hudTop.hidden = false;
    scanHint.hidden = false;

    const smoothFactor = 0.12;
    const deadzone = 2.5;
    renderer.setAnimationLoop(() => {
      renderer.render(scene, camera);
      if (isTracking && !isFrozen && !is2DMode) {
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
            const dist = Math.hypot(rawX - it.sx, rawY - it.sy);
            if (dist > deadzone) {
              it.sx += (rawX - it.sx) * smoothFactor;
              it.sy += (rawY - it.sy) * smoothFactor;
            }
          }
        });
      }
    });
  } catch (err) {
    console.error(err);
    const errName = (err && err.name) || "Lỗi";
    const errMsg = (err && err.message) || String(err);
    statusText.textContent = `Không mở được AR (${errName}: ${errMsg}).`;
    startBtn.disabled = false;
  }
}

// 7. Nút Ghim hình
freezeBtn.addEventListener("click", () => {
  if (!arStarted || is2DMode) return;
  if (!isFrozen) {
    const video = arContainer.querySelector("video");
    if (!video || !isTracking || video.readyState < 2) return;
    const dpr = window.devicePixelRatio || 1;
    freezeCanvas.width = window.innerWidth * dpr;
    freezeCanvas.height = window.innerHeight * dpr;
    const ctx = freezeCanvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0d130f";
    ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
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

// 8. Chế độ Sơ đồ 2D dự phòng
function toggle2DMode(forceOn) {
  if (!tankData) {
    statusText.textContent = "Dữ liệu plants.json chưa tải được.";
    return;
  }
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
  } else {
    freezeBtn.hidden = false;
    if (!arStarted) {
      startAR();
    } else {
      const showAR = isTracking || isFrozen;
      setOverlayVisible(showAR);
      scanHint.hidden = showAR;
    }
  }
}

mode2DBtn.addEventListener("click", () => toggle2DMode());
open2DStartBtn.addEventListener("click", () => toggle2DMode(true));
startBtn.addEventListener("click", startAR);

// 9. Bảng cân chỉnh tọa độ ẩn (?ho=1&debug=1)
function setupDebugPanel() {
  const panel = el("debugPanel");
  const select = el("dbgSelect");
  const slX = el("slX");
  const slY = el("slY");
  const slZ = el("slZ");
  const valX = el("valX");
  const valY = el("valY");
  const valZ = el("valZ");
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
      setTimeout(() => {
        el("dbgCopy").textContent = "Copy JSON";
      }, 1500);
    } catch {
      prompt("Copy toàn bộ đoạn này dán vào mục plants trong plants.json:", json);
    }
  });

  if (items.length > 0) loadSelected();
}

initData();
