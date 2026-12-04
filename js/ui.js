let confirmCallback = null;
let promptResolve = null;
const loadedAssets = new Set();

export function showLoading(text = "Memproses data...") {
  const el = document.getElementById("loadingOverlay");
  document.getElementById("loadingText").innerText = text;
  el.classList.remove("hidden");
}

export function hideLoading() {
  document.getElementById("loadingOverlay").classList.add("hidden");
}

export function showToast(msg, type = "success") {
  const box = document.getElementById("toastBox");
  box.innerText = msg;
  const color =
    type === "error"
      ? "bg-rose-600"
      : type === "warn"
      ? "bg-amber-600"
      : "bg-emerald-700";
  box.className = `fixed top-4 right-4 z-50 max-w-sm px-4 py-3 rounded-xl shadow-lg text-sm font-medium text-white transition-all ${color}`;
  box.classList.remove("hidden");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => box.classList.add("hidden"), 3500);
}

export function askConfirm(msg, cb) {
  document.getElementById("confirmMessage").innerText = msg;
  confirmCallback = cb;
  document.getElementById("confirmModal").classList.remove("hidden");
}

export function closeConfirm(ok) {
  document.getElementById("confirmModal").classList.add("hidden");
  if (ok && confirmCallback) confirmCallback();
  confirmCallback = null;
}

// Pengganti prompt() bawaan browser agar rapi di HP & tablet
export function askPrompt({ title = "Masukkan Data", label = "", defaultValue = "", placeholder = "" }) {
  return new Promise(resolve => {
    promptResolve = resolve;
    document.getElementById("promptModalTitle").innerText = title;
    document.getElementById("promptModalLabel").innerText = label;
    const input = document.getElementById("promptModalInput");
    input.value = defaultValue;
    input.placeholder = placeholder;
    document.getElementById("promptModal").classList.remove("hidden");
    setTimeout(() => input.focus(), 60);
  });
}

export function closePrompt(ok) {
  const modal = document.getElementById("promptModal");
  const val = document.getElementById("promptModalInput").value;
  modal.classList.add("hidden");
  if (promptResolve) {
    promptResolve(ok ? val : null);
    promptResolve = null;
  }
}

export function showView(id) {
  const views = ["viewMaintenance", "viewLogin", "viewSiswa", "viewCBT", "viewGuru", "viewAdmin"];
  views.forEach(v => {
    const el = document.getElementById(v);
    if (v === id) {
      el.classList.remove("hidden");
      el.classList.add("view-fade-in");
    } else {
      el.classList.add("hidden");
      el.classList.remove("view-fade-in");
    }
  });
}

export function renderSkeletonCards(count = 3) {
  return Array.from({ length: count })
    .map(
      () => `
      <div class="bg-white border border-slate-200 rounded-2xl p-4 animate-pulse space-y-3">
        <div class="flex justify-between items-center">
          <div class="h-4 bg-slate-200 rounded w-1/2"></div>
          <div class="h-4 bg-emerald-100 rounded-full w-10"></div>
        </div>
        <div class="h-2.5 bg-slate-200 rounded-full w-full"></div>
        <div class="h-3 bg-slate-100 rounded w-2/3"></div>
      </div>`
    )
    .join("");
}

export function formatTextRTL(txt) {
  const safe = String(txt || "").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return safe
    .split(/\r?\n/)
    .map(line => {
      if (line.trim() === "") return `<div class="h-3"></div>`;
      const hasArabic = /[\u0600-\u06FF]/.test(line);
      const hasLatin = /[a-zA-Z]/.test(line);
      if (hasArabic && !hasLatin) {
        return `<div dir="rtl" class="arabic-text">${line}</div>`;
      }
      const formattedLine = hasArabic
        ? line.replace(
            /([\u0600-\u06FF\u064B-\u065F\u0670]+(?:\s+[\u0600-\u06FF\u064B-\u065F\u0670]+)*)/g,
            '<span dir="rtl" class="arabic-inline">$1</span>'
          )
        : line;
      return `<div dir="ltr" class="text-left">${formattedLine}</div>`;
    })
    .join("");
}

export function fixDriveUrl(url) {
  const s = String(url || "").trim();
  if (!s) return "";
  const match = s.match(/id=([a-zA-Z0-9_-]+)/) || s.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (match && (s.includes("drive.google.com") || s.includes("googleusercontent.com"))) {
    return "https://lh3.googleusercontent.com/d/" + match[1] + "=s800";
  }
  return s;
}

export function zoomImage(url) {
  document.getElementById("zoomImg").src = fixDriveUrl(url);
  document.getElementById("zoomModal").classList.remove("hidden");
}

export function renderAvatarHTML(fotoUrl, nama) {
  const fixed = fixDriveUrl(fotoUrl);
  const inisial = String(nama || "S").trim().charAt(0).toUpperCase();
  return fixed
    ? `<img src="${fixed}" alt="${nama}" class="w-full h-full object-cover" onerror="this.outerHTML='<span>${inisial}</span>'" />`
    : `<span>${inisial}</span>`;
}

export function previewLabelFoto(input, labelId) {
  document.getElementById(labelId).innerText =
    input.files && input.files[0] ? "✓ " + input.files[0].name.slice(0, 12) : "📷 Foto (Opsional)";
}

export function compressImageFile(file, maxDim = 1280, quality = 0.82) {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        let w = img.width,
          h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round(h * (maxDim / w));
            w = maxDim;
          } else {
            w = Math.round(w * (maxDim / h));
            h = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

// Lazy-load library berat (PDF.js & Cropper.js) hanya saat Guru membutuhkannya
export function loadScriptOnce(src) {
  if (loadedAssets.has(src)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => {
      loadedAssets.add(src);
      resolve();
    };
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

export function loadCSSOnce(href) {
  if (loadedAssets.has(href)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
  loadedAssets.add(href);
}
