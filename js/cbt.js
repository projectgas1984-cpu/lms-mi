import { fsGetDoc, fsSetDoc, fsUpdateDoc, fsListenDoc } from "./firebase.js";
import { callGAS } from "./api.js";
import {
  showLoading,
  hideLoading,
  showToast,
  askConfirm,
  askPrompt,
  showView,
  fixDriveUrl,
  formatTextRTL,
  renderAvatarHTML
} from "./ui.js";
import { getCurrentUser } from "./auth.js";
import { loadSiswaDashboard } from "./siswa.js";

let activeUjian = null;
let activeSoalList = [];
let currentIdx = 0;
let jawabanMap = {};
let raguMap = {};

let isCbtActive = false;
let cbtTimerInterval = null;
let cbtSecondsLeft = 0;
let isNetworkOffline = !navigator.onLine;

let heartbeatInterval = null;
let unsubLiveSession = null;
let pindahTabCount = 0;
let lastCheatTimestamp = 0;
let lastPerintahId = "";

const ACTIVE_CBT_KEY = "lms_mi_active_cbt";

function getDraftStorageKey(nisn, idUjian) {
  return `lms_mi_cbt_draft_${nisn}_${idUjian}`;
}

function saveLocalCbtState() {
  const user = getCurrentUser();
  if (!user || !activeUjian || !isCbtActive) return;

  const draft = {
    idUjian: String(activeUjian.id_ujian),
    currentIdx,
    jawabanMap,
    raguMap,
    pindahTabCount,
    cbtSecondsLeft,
    soalOrder: activeSoalList.map(s => ({
      origIdx: s._origIdx,
      shuffledOpsi: s._shuffledOpsi || null,
      shuffledUrutan: s._shuffledUrutan || null
    })),
    updatedAt: Date.now()
  };

  try {
    localStorage.setItem(getDraftStorageKey(user.nisn, activeUjian.id_ujian), JSON.stringify(draft));
    localStorage.setItem(
      ACTIVE_CBT_KEY,
      JSON.stringify({ nisn: String(user.nisn), idUjian: String(activeUjian.id_ujian) })
    );
  } catch (_) {}

  updateStatusSimpanUI();
}

function clearLocalCbtState(nisn, idUjian) {
  try {
    localStorage.removeItem(ACTIVE_CBT_KEY);
    if (nisn && idUjian) {
      localStorage.removeItem(getDraftStorageKey(nisn, idUjian));
    }
  } catch (_) {}
}

function updateStatusSimpanUI() {
  const statusEl = document.getElementById("cbtStatusSimpan");
  if (!statusEl) return;
  if (isNetworkOffline || !navigator.onLine) {
    statusEl.innerText = "⚠️ Offline — Tersimpan di perangkat";
    statusEl.className = "text-xs font-semibold text-amber-600";
  } else {
    statusEl.innerText = "✓ Tersimpan otomatis";
    statusEl.className = "text-xs text-emerald-600 font-medium";
  }
}

function handleNetworkOnline() {
  isNetworkOffline = false;
  updateStatusSimpanUI();
  updateTimerBadgeUI();
  if (isCbtActive) {
    showToast("Jaringan kembali tersambung. Timer & sinkronisasi dilanjutkan.");
    syncLiveTelemetry("MENGERJAKAN");
  }
}

function handleNetworkOffline() {
  isNetworkOffline = true;
  saveLocalCbtState();
  updateTimerBadgeUI();
  if (isCbtActive) {
    showToast("Koneksi terputus! Timer dijeda sementara dan jawaban tetap aman di perangkat.", "warn");
  }
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function getLiveDocId() {
  const user = getCurrentUser();
  if (!user || !activeUjian) return null;
  return `${user.nisn}_${activeUjian.id_ujian}`;
}

function countTerjawab() {
  return activeSoalList.filter(s => {
    const ans = jawabanMap[s._origIdx];
    if (s.tipe === "MENJODOHKAN") {
      return ans && typeof ans === "object" && Object.keys(ans).length > 0;
    }
    if (s.tipe === "PGK_MCMA" || s.tipe === "MENGURUTKAN") {
      return Array.isArray(ans) && ans.length > 0;
    }
    return ans !== undefined && String(ans).trim() !== "";
  }).length;
}

function countRagu() {
  return Object.values(raguMap).filter(Boolean).length;
}

async function initLiveSession() {
  const user = getCurrentUser();
  const docId = getLiveDocId();
  if (!user || !docId) return;

  lastPerintahId = "";

  try {
    await fsSetDoc(
      "sesi_ujian_live",
      docId,
      {
        nisn: String(user.nisn),
        nama: user.nama,
        kelas: String(user.kelas),
        id_ujian: String(activeUjian.id_ujian),
        judul_ujian: activeUjian.judul_ujian || "",
        mapel: activeUjian.mapel || "",
        soal_aktif: currentIdx + 1,
        terjawab: countTerjawab(),
        total_soal: activeSoalList.length,
        ragu_count: countRagu(),
        pindah_tab_count: pindahTabCount,
        pindah_tab_ack: 0,
        teguran_count: 0,
        status: "MENGERJAKAN",
        perintah: "",
        pesan_perintah: "",
        perintah_id: "",
        last_heartbeat: new Date().toISOString()
      },
      false
    );
  } catch (_) {}

  if (unsubLiveSession) unsubLiveSession();
  unsubLiveSession = fsListenDoc("sesi_ujian_live", docId, data => {
    if (!data || !isCbtActive) return;

    if (data.perintah === "TEGUR" && data.perintah_id && data.perintah_id !== lastPerintahId) {
      lastPerintahId = data.perintah_id;
      const msg = data.pesan_perintah || "Harap fokus mengerjakan ujian dan tidak membuka tab lain!";
      showToast(`📢 Pesan Pengawas: ${msg}`, "warn");
      const warnBanner = document.getElementById("cbtWarningBanner");
      if (warnBanner) {
        warnBanner.classList.remove("hidden");
        warnBanner.innerHTML = `<span>📢 <b>Pesan Pengawas:</b> ${msg}</span>`;
      }
    }

    if (data.perintah === "PAKSA_SELESAI" && data.perintah_id !== lastPerintahId) {
      lastPerintahId = data.perintah_id;
      showToast("⛔ Ujian dihentikan oleh Guru/Admin. Mengirim jawaban...", "warn");
      submitUjian(true);
    }
  });

  if (heartbeatInterval) clearInterval(heartbeatInterval);
  heartbeatInterval = setInterval(() => {
    if (!isNetworkOffline && navigator.onLine) {
      syncLiveTelemetry("MENGERJAKAN");
    }
  }, 30000);
}

async function syncLiveTelemetry(status = "MENGERJAKAN") {
  if (isNetworkOffline || !navigator.onLine) return;
  const docId = getLiveDocId();
  if (!docId) return;
  try {
    await fsUpdateDoc("sesi_ujian_live", docId, {
      soal_aktif: currentIdx + 1,
      terjawab: countTerjawab(),
      total_soal: activeSoalList.length,
      ragu_count: countRagu(),
      pindah_tab_count: pindahTabCount,
      status,
      last_heartbeat: new Date().toISOString()
    });
  } catch (_) {}
}

function handleAntiCheatTrigger() {
  if (!isCbtActive) return;
  const now = Date.now();
  if (now - lastCheatTimestamp < 1500) return;
  lastCheatTimestamp = now;

  pindahTabCount += 1;
  saveLocalCbtState();
  showToast(
    `⚠️ Peringatan (${pindahTabCount}x): Anda terdeteksi keluar dari layar ujian! Aktivitas ini tercatat di layar Guru.`,
    "error"
  );
  syncLiveTelemetry("MENGERJAKAN");
}

function onVisibilityChange() {
  if (document.hidden) handleAntiCheatTrigger();
}

function onWindowBlur() {
  handleAntiCheatTrigger();
}

function attachCbtListeners() {
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("online", handleNetworkOnline);
  window.addEventListener("offline", handleNetworkOffline);
}

function cleanupCbtRuntime() {
  isCbtActive = false;
  if (cbtTimerInterval) {
    clearInterval(cbtTimerInterval);
    cbtTimerInterval = null;
  }
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
  if (unsubLiveSession) {
    unsubLiveSession();
    unsubLiveSession = null;
  }
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("blur", onWindowBlur);
  window.removeEventListener("online", handleNetworkOnline);
  window.removeEventListener("offline", handleNetworkOffline);
}

export async function resumeActiveCBT() {
  const user = getCurrentUser();
  if (!user) return false;
  try {
    const raw = localStorage.getItem(ACTIVE_CBT_KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw);
    if (!saved || String(saved.nisn) !== String(user.nisn) || !saved.idUjian) return false;
    await mulaiUjian(saved.idUjian, false, true);
    return true;
  } catch {
    return false;
  }
}

export async function mulaiUjian(idUjian, butuhToken, isResume = false) {
  const user = getCurrentUser();
  if (!user) return;

  let savedDraft = null;
  try {
    const rawDraft = localStorage.getItem(getDraftStorageKey(user.nisn, idUjian));
    if (rawDraft) savedDraft = JSON.parse(rawDraft);
  } catch (_) {}

  let tokenInput = "";
  if (butuhToken && !isResume && !savedDraft) {
    const t = await askPrompt({
      title: "Token Ujian Diperlukan",
      label: "Masukkan Token Ujian dari Guru:",
      defaultValue: ""
    });
    if (t === null) return;
    tokenInput = t.trim();
  }

  showLoading(isResume ? "Melanjutkan sesi ujian Anda..." : "Mempersiapkan lembar ujian...");
  try {
    const ujianDoc = await fsGetDoc("bank_soal", idUjian);
    hideLoading();
    if (!ujianDoc) {
      clearLocalCbtState(user.nisn, idUjian);
      return showToast("Data ujian tidak ditemukan.", "error");
    }

    const realToken = String(ujianDoc.token || "").trim();
    if (realToken && !isResume && !savedDraft && realToken !== tokenInput) {
      return showToast("Token ujian salah!", "error");
    }

    const rawSoal = Array.isArray(ujianDoc.soal_list) ? ujianDoc.soal_list : [];
    if (rawSoal.length === 0) return showToast("Paket soal ini belum memiliki butir soal.", "error");

    let prepared = [];
    if (savedDraft && Array.isArray(savedDraft.soalOrder) && savedDraft.soalOrder.length === rawSoal.length) {
      prepared = savedDraft.soalOrder.map(ord => {
        const s = rawSoal[ord.origIdx] || rawSoal[0];
        const item = { ...s, _origIdx: ord.origIdx };
        if (ord.shuffledOpsi) item._shuffledOpsi = ord.shuffledOpsi;
        if (ord.shuffledUrutan) item._shuffledUrutan = ord.shuffledUrutan;
        return item;
      });
    } else {
      prepared = rawSoal.map((s, idx) => {
        const item = { ...s, _origIdx: idx };
        if (
          ujianDoc.acak_opsi &&
          (s.tipe === "PG" || s.tipe === "LISTENING" || s.tipe === "PGK_MCMA") &&
          Array.isArray(s.opsi) &&
          s.opsi.length === 4
        ) {
          const letters = ["A", "B", "C", "D"];
          const mapped = s.opsi.map((text, oIdx) => ({ origKey: letters[oIdx], text }));
          item._shuffledOpsi = shuffleArray(mapped).map((entry, newIdx) => ({
            displayKey: letters[newIdx],
            origKey: entry.origKey,
            text: entry.text
          }));
        }
        if (s.tipe === "MENGURUTKAN" && Array.isArray(s.opsi)) {
          item._shuffledUrutan = shuffleArray(s.opsi);
        }
        return item;
      });
      if (ujianDoc.acak_soal) {
        prepared = shuffleArray(prepared);
      }
    }

    activeUjian = { ...ujianDoc, id_ujian: ujianDoc.id_ujian || idUjian };
    activeSoalList = prepared;
    currentIdx = savedDraft ? Math.min(savedDraft.currentIdx || 0, prepared.length - 1) : 0;
    jawabanMap = savedDraft && savedDraft.jawabanMap ? savedDraft.jawabanMap : {};
    raguMap = savedDraft && savedDraft.raguMap ? savedDraft.raguMap : {};
    pindahTabCount = savedDraft ? Number(savedDraft.pindahTabCount || 0) : 0;
    isNetworkOffline = !navigator.onLine;

    document.getElementById("cbtJudul").innerText = activeUjian.judul_ujian;
    document.getElementById("cbtMapel").innerText = activeUjian.mapel;
    document.getElementById("cbtPesertaFoto").innerHTML = renderAvatarHTML(user.foto, user.nama);
    document.getElementById("cbtPesertaNama").innerText = user.nama;
    document.getElementById("cbtPesertaMeta").innerText = `NISN: ${user.nisn} • Kelas ${user.kelas}`;

    document.getElementById("cbtArena").classList.remove("hidden");
    document.getElementById("cbtHasilBox").classList.add("hidden");
    document.getElementById("cbtWarningBanner").classList.add("hidden");

    showView("viewCBT");
    isCbtActive = true;
    attachCbtListeners();

    const durasiMenit = Number(activeUjian.durasi || 0);
    const resumeSeconds = savedDraft && typeof savedDraft.cbtSecondsLeft === "number" ? savedDraft.cbtSecondsLeft : null;
    startCbtTimer(durasiMenit, resumeSeconds);

    saveLocalCbtState();
    renderCBTSoal();
    renderPetaSoal();
    initLiveSession();

    if (savedDraft) {
      showToast("Melanjutkan pengerjaan soal dari posisi terakhir.");
    }
  } catch (err) {
    hideLoading();
    showToast("Gagal memulai ujian: " + err.message, "error");
  }
}

function updateTimerBadgeUI() {
  const badge = document.getElementById("cbtTimerBadge");
  const timerText = document.getElementById("cbtTimerText");
  const warnBanner = document.getElementById("cbtWarningBanner");
  if (!badge || !timerText || badge.classList.contains("hidden")) return;

  const m = Math.floor(cbtSecondsLeft / 60);
  const s = cbtSecondsLeft % 60;
  const timeFmt = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;

  if (isNetworkOffline || !navigator.onLine) {
    timerText.innerText = `${timeFmt} (Jeda)`;
    badge.className =
      "px-3.5 py-1.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-800 text-sm font-extrabold flex items-center gap-1.5";
    return;
  }

  timerText.innerText = timeFmt;
  if (cbtSecondsLeft <= 300) {
    badge.className =
      "px-3.5 py-1.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-700 text-sm font-extrabold flex items-center gap-1.5 animate-pulse";
    if (warnBanner) warnBanner.classList.remove("hidden");
  } else {
    badge.className =
      "px-3.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-extrabold flex items-center gap-1.5";
  }
}

function startCbtTimer(durasiMenit, resumeSeconds = null) {
  if (cbtTimerInterval) clearInterval(cbtTimerInterval);
  const badge = document.getElementById("cbtTimerBadge");
  const noTimerBadge = document.getElementById("cbtNoTimerBadge");

  if (!durasiMenit || durasiMenit <= 0) {
    badge.classList.add("hidden");
    noTimerBadge.classList.remove("hidden");
    cbtSecondsLeft = 0;
    return;
  }

  noTimerBadge.classList.add("hidden");
  badge.classList.remove("hidden");
  cbtSecondsLeft = resumeSeconds !== null && resumeSeconds > 0 ? resumeSeconds : durasiMenit * 60;

  updateTimerBadgeUI();
  cbtTimerInterval = setInterval(() => {
    if (!isCbtActive || isNetworkOffline || !navigator.onLine) {
      updateTimerBadgeUI();
      return;
    }
    cbtSecondsLeft -= 1;
    saveLocalCbtState();
    if (cbtSecondsLeft <= 0) {
      clearInterval(cbtTimerInterval);
      cbtTimerInterval = null;
      showToast("Waktu ujian habis! Mengirim jawaban otomatis...", "warn");
      submitUjian(true);
      return;
    }
    updateTimerBadgeUI();
  }, 1000);
}

function renderCBTSoal() {
  const s = activeSoalList[currentIdx];
  if (!s) return;

  document.getElementById("cbtNomorLabel").innerText = `Soal No. ${currentIdx + 1} dari ${activeSoalList.length}`;
  document.getElementById("cbtTipeBadge").innerText =
    s.tipe === "PGK_MCMA" ? "PGK (Multi Jawaban)" : s.tipe || "PG";

  const bacaanBox = document.getElementById("cbtBacaanBox");
  if (s.bacaan && s.bacaan.trim()) {
    bacaanBox.innerHTML = `<p class="text-[11px] font-bold text-amber-800 uppercase mb-1">📖 Bacaan / Wacana</p>${formatTextRTL(s.bacaan)}`;
    bacaanBox.classList.remove("hidden");
  } else {
    bacaanBox.classList.add("hidden");
  }

  document.getElementById("cbtTeksSoal").innerHTML = formatTextRTL(s.teks);

  const mediaBox = document.getElementById("cbtMediaBox");
  if (s.mediaUrl) {
    if (s.tipe === "LISTENING") {
      mediaBox.innerHTML = `<audio controls class="w-full"><source src="${fixDriveUrl(s.mediaUrl)}" />Browser tidak mendukung audio.</audio>`;
    } else {
      const url = fixDriveUrl(s.mediaUrl);
      mediaBox.innerHTML = `<img src="${url}" onclick="zoomImage('${url}')" class="max-h-60 rounded-xl border border-slate-200 cursor-zoom-in hover:opacity-95" title="Klik untuk memperbesar" />`;
    }
  } else {
    mediaBox.innerHTML = "";
  }

  const opsiBox = document.getElementById("cbtOpsiBox");
  const savedAns = jawabanMap[s._origIdx];

  if (s.tipe === "PG" || s.tipe === "LISTENING") {
    const letters = ["A", "B", "C", "D"];
    const items = s._shuffledOpsi
      ? s._shuffledOpsi
      : (s.opsi || []).map((text, idx) => ({
          displayKey: letters[idx],
          origKey: letters[idx],
          text
        }));

    opsiBox.innerHTML = items
      .map(item => {
        const isSelected = savedAns === item.origKey;
        return `
        <button onclick="jawabPG(${s._origIdx}, '${item.origKey}')" class="w-full text-left p-3.5 rounded-xl border transition flex items-start gap-3 ${
          isSelected
            ? "border-emerald-600 bg-emerald-50 text-emerald-950 font-semibold ring-2 ring-emerald-500/30"
            : "border-slate-200 hover:bg-slate-50 text-slate-800"
        }">
          <span class="w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
            isSelected ? "bg-emerald-700 text-white" : "bg-slate-100 text-slate-700"
          }">${item.displayKey}</span>
          <span class="text-sm sm:text-base pt-0.5">${formatTextRTL(item.text)}</span>
        </button>`;
      })
      .join("");
  } else if (s.tipe === "PGK_MCMA") {
    const letters = ["A", "B", "C", "D"];
    const items = s._shuffledOpsi
      ? s._shuffledOpsi
      : (s.opsi || []).map((text, idx) => ({
          displayKey: letters[idx],
          origKey: letters[idx],
          text
        }));
    const selectedArr = Array.isArray(savedAns) ? savedAns : [];

    opsiBox.innerHTML = `
      <p class="text-xs font-semibold text-emerald-700 mb-1">✓ Pilih lebih dari satu jawaban yang benar:</p>
      ${items
        .map(item => {
          const isSelected = selectedArr.includes(item.origKey);
          return `
          <button onclick="toggleJawabMCMA(${s._origIdx}, '${item.origKey}')" class="w-full text-left p-3.5 rounded-xl border transition flex items-start gap-3 ${
            isSelected
              ? "border-emerald-600 bg-emerald-50 text-emerald-950 font-semibold ring-2 ring-emerald-500/30"
              : "border-slate-200 hover:bg-slate-50 text-slate-800"
          }">
            <span class="w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
              isSelected ? "bg-emerald-700 text-white" : "bg-slate-100 text-slate-700"
            }">${isSelected ? "☑" : "☐"} ${item.displayKey}</span>
            <span class="text-sm sm:text-base pt-0.5">${formatTextRTL(item.text)}</span>
          </button>`;
        })
        .join("")}`;
  } else if (s.tipe === "ISIAN") {
    opsiBox.innerHTML = `
      <textarea rows="4" oninput="jawabIsian(${s._origIdx}, this.value)" placeholder="Ketik jawaban Anda di sini..." class="w-full p-3.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600">${savedAns || ""}</textarea>`;
  } else if (s.tipe === "MENJODOHKAN") {
    const pairs = Array.isArray(s.opsi) ? s.opsi : [];
    const kananList = pairs.map(p => p.kanan);
    const currentPairAns = savedAns && typeof savedAns === "object" ? savedAns : {};

    opsiBox.innerHTML = pairs
      .map(
        (p, pIdx) => `
      <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/50 grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
        <span class="text-sm font-medium text-slate-800">${formatTextRTL(p.kiri)}</span>
        <select onchange="jawabJodoh(${s._origIdx}, ${pIdx}, this.value)" class="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white">
          <option value="">-- Pilih Pasangan --</option>
          ${kananList
            .map(k => `<option value="${k}" ${currentPairAns[pIdx] === k ? "selected" : ""}>${k}</option>`)
            .join("")}
        </select>
      </div>`
      )
      .join("");
  } else if (s.tipe === "MENGURUTKAN") {
    const currentList = Array.isArray(savedAns)
      ? savedAns
      : s._shuffledUrutan || (Array.isArray(s.opsi) ? s.opsi : []);
    const isConfirmed = Array.isArray(savedAns) && savedAns.length > 0;

    opsiBox.innerHTML = `
      <div class="space-y-2">
        <p class="text-xs font-semibold text-emerald-700">⇅ Susun urutan yang benar menggunakan tombol naik (↑) atau turun (↓):</p>
        ${currentList
          .map(
            (itemText, uIdx) => `
            <div class="p-3 rounded-xl border ${isConfirmed ? "border-emerald-300 bg-emerald-50/40" : "border-slate-200 bg-slate-50/60"} flex items-center justify-between gap-2">
              <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-7 h-7 rounded-lg bg-slate-900 text-white text-xs font-bold flex items-center justify-center shrink-0">${uIdx + 1}</span>
                <span class="text-sm text-slate-800 font-medium">${formatTextRTL(itemText)}</span>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button onclick="geserUrutan(${s._origIdx}, ${uIdx}, -1)" ${uIdx === 0 ? "disabled" : ""} class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 text-xs font-bold">↑</button>
                <button onclick="geserUrutan(${s._origIdx}, ${uIdx}, 1)" ${uIdx === currentList.length - 1 ? "disabled" : ""} class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 text-xs font-bold">↓</button>
              </div>
            </div>`
          )
          .join("")}
        ${
          !isConfirmed
            ? `<button onclick="konfirmasiUrutan(${s._origIdx})" class="mt-1 px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold">✓ Tandai Urutan Ini Sudah Benar</button>`
            : `<p class="text-[11px] font-semibold text-emerald-700">✓ Urutan jawaban sudah tersimpan.</p>`
        }
      </div>`;
  }

  document.getElementById("btnPrevSoal").disabled = currentIdx === 0;
  document.getElementById("btnNextSoal").innerText =
    currentIdx === activeSoalList.length - 1 ? "Selesai →" : "Selanjutnya →";
}

function renderPetaSoal() {
  const grid = document.getElementById("cbtPetaGrid");
  grid.innerHTML = activeSoalList
    .map((s, idx) => {
      const ans = jawabanMap[s._origIdx];
      let hasAns = false;
      if (s.tipe === "MENJODOHKAN") {
        hasAns = ans && typeof ans === "object" && Object.keys(ans).length > 0;
      } else if (s.tipe === "PGK_MCMA" || s.tipe === "MENGURUTKAN") {
        hasAns = Array.isArray(ans) && ans.length > 0;
      } else {
        hasAns = ans !== undefined && String(ans).trim() !== "";
      }

      const isRagu = Boolean(raguMap[s._origIdx]);
      const isActive = idx === currentIdx;

      let cls = "bg-slate-100 text-slate-700 hover:bg-slate-200";
      if (isRagu) cls = "bg-amber-400 text-slate-950 font-bold";
      else if (hasAns) cls = "bg-emerald-600 text-white font-bold";

      return `<button onclick="lompatSoal(${idx})" class="h-9 rounded-lg text-xs transition ${cls} ${
        isActive ? "ring-2 ring-slate-900 ring-offset-1" : ""
      }">${idx + 1}</button>`;
    })
    .join("");
}

export function jawabPG(origIdx, origKey) {
  jawabanMap[origIdx] = origKey;
  saveLocalCbtState();
  renderCBTSoal();
  renderPetaSoal();
  syncLiveTelemetry("MENGERJAKAN");
}

export function toggleJawabMCMA(origIdx, origKey) {
  const current = Array.isArray(jawabanMap[origIdx]) ? [...jawabanMap[origIdx]] : [];
  const pos = current.indexOf(origKey);
  if (pos >= 0) current.splice(pos, 1);
  else current.push(origKey);

  jawabanMap[origIdx] = current.sort();
  saveLocalCbtState();
  renderCBTSoal();
  renderPetaSoal();
  syncLiveTelemetry("MENGERJAKAN");
}

export function jawabIsian(origIdx, val) {
  jawabanMap[origIdx] = val;
  saveLocalCbtState();
  renderPetaSoal();
}

export function jawabJodoh(origIdx, pIdx, val) {
  if (!jawabanMap[origIdx] || typeof jawabanMap[origIdx] !== "object") {
    jawabanMap[origIdx] = {};
  }
  jawabanMap[origIdx][pIdx] = val;
  saveLocalCbtState();
  renderPetaSoal();
  syncLiveTelemetry("MENGERJAKAN");
}

export function geserUrutan(origIdx, uIdx, delta) {
  const s = activeSoalList.find(x => x._origIdx === origIdx);
  if (!s) return;
  const baseList = Array.isArray(jawabanMap[origIdx])
    ? [...jawabanMap[origIdx]]
    : [...(s._shuffledUrutan || s.opsi || [])];
  const targetIdx = uIdx + delta;
  if (targetIdx < 0 || targetIdx >= baseList.length) return;

  [baseList[uIdx], baseList[targetIdx]] = [baseList[targetIdx], baseList[uIdx]];
  jawabanMap[origIdx] = baseList;
  saveLocalCbtState();
  renderCBTSoal();
  renderPetaSoal();
  syncLiveTelemetry("MENGERJAKAN");
}

export function konfirmasiUrutan(origIdx) {
  const s = activeSoalList.find(x => x._origIdx === origIdx);
  if (!s) return;
  jawabanMap[origIdx] = [...(s._shuffledUrutan || s.opsi || [])];
  saveLocalCbtState();
  renderCBTSoal();
  renderPetaSoal();
  syncLiveTelemetry("MENGERJAKAN");
}

export function toggleRagu() {
  const s = activeSoalList[currentIdx];
  if (!s) return;
  raguMap[s._origIdx] = !raguMap[s._origIdx];
  saveLocalCbtState();
  renderPetaSoal();
  syncLiveTelemetry("MENGERJAKAN");
}

export function lompatSoal(idx) {
  currentIdx = idx;
  saveLocalCbtState();
  renderCBTSoal();
  renderPetaSoal();
  syncLiveTelemetry("MENGERJAKAN");
}

export function pindahSoal(delta) {
  if (delta > 0 && currentIdx === activeSoalList.length - 1) {
    return konfirmasiSelesaiUjian();
  }
  const next = currentIdx + delta;
  if (next >= 0 && next < activeSoalList.length) {
    currentIdx = next;
    saveLocalCbtState();
    renderCBTSoal();
    renderPetaSoal();
    syncLiveTelemetry("MENGERJAKAN");
  }
}

export function confirmKeluarCBT() {
  askConfirm("Keluar sementara dari ruang soal? Jawaban & sisa waktu Anda tersimpan di perangkat.", async () => {
    saveLocalCbtState();
    try {
      localStorage.removeItem(ACTIVE_CBT_KEY);
    } catch (_) {}
    await syncLiveTelemetry("OFFLINE");
    cleanupCbtRuntime();
    loadSiswaDashboard("UJIAN");
  });
}

export function konfirmasiSelesaiUjian() {
  if (isNetworkOffline || !navigator.onLine) {
    return showToast(
      "Tidak dapat mengirim jawaban saat offline. Jawaban tersimpan aman di perangkat—tunggu jaringan kembali.",
      "error"
    );
  }
  const terjawab = countTerjawab();
  const total = activeSoalList.length;
  const pesan =
    terjawab < total
      ? `Baru ${terjawab} dari ${total} soal yang dijawab. Yakin ingin mengakhiri dan mengirim jawaban sekarang?`
      : `Semua ${total} soal sudah dijawab. Kirim jawaban ujian sekarang?`;
  askConfirm(pesan, () => submitUjian(false));
}

async function submitUjian(isAuto = false) {
  const user = getCurrentUser();
  if (!user || !activeUjian) return;

  cleanupCbtRuntime();
  showLoading(isAuto ? "Mengirim jawaban otomatis..." : "Menghitung nilai ujian...");

  let autoBenar = 0;
  let autoTotal = 0;
  let hasEsai = false;

  const sortedByOrig = [...activeSoalList].sort((a, b) => a._origIdx - b._origIdx);
  const detailJawaban = sortedByOrig.map((s, idx) => {
    const ans = jawabanMap[s._origIdx];
    let isBenar = false;
    let displayAns = ans !== undefined ? ans : "";
    let displayKunci = s.kunci || "";

    if (s.tipe === "PG" || s.tipe === "LISTENING") {
      autoTotal += 1;
      isBenar = String(ans || "").trim().toUpperCase() === String(s.kunci || "").trim().toUpperCase();
      if (isBenar) autoBenar += 1;
    } else if (s.tipe === "PGK_MCMA") {
      autoTotal += 1;
      const kunciArr = [
        ...new Set(
          String(s.kunci || "")
            .toUpperCase()
            .split(",")
            .map(x => x.trim())
            .filter(Boolean)
        )
      ].sort();
      const ansArr = Array.isArray(ans)
        ? [...new Set(ans.map(x => String(x).trim().toUpperCase()))].sort()
        : [];
      isBenar =
        kunciArr.length > 0 &&
        kunciArr.length === ansArr.length &&
        kunciArr.every((v, i) => v === ansArr[i]);
      if (isBenar) autoBenar += 1;
      displayAns = ansArr.join(", ") || "-";
      displayKunci = kunciArr.join(", ");
    } else if (s.tipe === "MENJODOHKAN") {
      autoTotal += 1;
      const pairs = Array.isArray(s.opsi) ? s.opsi : [];
      const ansObj = ans && typeof ans === "object" ? ans : {};
      let allMatch = pairs.length > 0;
      displayAns = pairs
        .map((p, pIdx) => {
          const picked = ansObj[pIdx] || "-";
          if (picked !== p.kanan) allMatch = false;
          return `${p.kiri} → ${picked}`;
        })
        .join("; ");
      isBenar = allMatch;
      if (isBenar) autoBenar += 1;
      displayKunci = pairs.map(p => `${p.kiri} → ${p.kanan}`).join("; ");
    } else if (s.tipe === "MENGURUTKAN") {
      autoTotal += 1;
      const correctOrder = Array.isArray(s.opsi) ? s.opsi : [];
      const studentOrder = Array.isArray(ans) ? ans : [];
      isBenar =
        correctOrder.length > 0 &&
        studentOrder.length === correctOrder.length &&
        correctOrder.every((v, i) => String(v).trim() === String(studentOrder[i]).trim());
      if (isBenar) autoBenar += 1;
      displayAns = studentOrder.length > 0 ? studentOrder.join(" → ") : "-";
      displayKunci = correctOrder.join(" → ");
    } else if (s.tipe === "ISIAN") {
      hasEsai = true;
    }

    return {
      no: idx + 1,
      tipe: s.tipe,
      teks: s.teks,
      jawabanSiswa: String(displayAns || "-"),
      kunci: displayKunci,
      benar: isBenar,
      penjelasan: s.penjelasan || ""
    };
  });

  const skorOtomatis = autoTotal > 0 ? Math.round((autoBenar / autoTotal) * 100) : 0;
  const skorAkhir = skorOtomatis;
  const statusKoreksi = hasEsai ? "Menunggu Koreksi Esai" : "Selesai";
  const waktu = new Date().toLocaleString("id-ID");
  const idRekap = "RKP" + Date.now();
  const docId = `${user.nisn}_${activeUjian.id_ujian}`;

  try {
    await Promise.all([
      fsSetDoc(
        "nilai_ujian",
        docId,
        {
          id_rekap: idRekap,
          waktu,
          nisn: String(user.nisn),
          nama: user.nama,
          kelas: String(user.kelas),
          id_ujian: activeUjian.id_ujian,
          judul_ujian: activeUjian.judul_ujian,
          mapel: activeUjian.mapel,
          skor_otomatis: skorOtomatis,
          skor_esai: 0,
          skor_akhir: skorAkhir,
          status_koreksi: statusKoreksi,
          izin_ulang: "",
          pindah_tab_count: pindahTabCount,
          detail_jawaban: detailJawaban
        },
        false
      ),
      syncLiveTelemetry("SELESAI")
    ]);

    clearLocalCbtState(user.nisn, activeUjian.id_ujian);

    callGAS("syncNilaiSheet", {
      idRekap,
      waktu,
      nisn: user.nisn,
      nama: user.nama,
      kelas: user.kelas,
      idUjian: activeUjian.id_ujian,
      judulUjian: activeUjian.judul_ujian,
      mapel: activeUjian.mapel,
      skorOtomatis,
      skorEsai: 0,
      skorAkhir,
      statusKoreksi,
      izinUlang: "",
      detail: detailJawaban
    }).catch(() => {});

    hideLoading();
    tampilkanHasilCBT(user, activeUjian.mapel, activeUjian.judul_ujian, skorAkhir, statusKoreksi, detailJawaban);
  } catch (err) {
    hideLoading();
    showToast("Gagal mengirim jawaban: " + err.message, "error");
  }
}

export async function lihatHasilUjian(idUjian) {
  const user = getCurrentUser();
  if (!user) return;
  showLoading("Memuat hasil & pembahasan...");
  try {
    const nilaiDoc = await fsGetDoc("nilai_ujian", `${user.nisn}_${idUjian}`);
    hideLoading();
    if (!nilaiDoc) return showToast("Data nilai tidak ditemukan.", "error");

    showView("viewCBT");
    document.getElementById("cbtJudul").innerText = nilaiDoc.judul_ujian || "Hasil Ujian";
    document.getElementById("cbtMapel").innerText = nilaiDoc.mapel || "";

    tampilkanHasilCBT(
      user,
      nilaiDoc.mapel,
      nilaiDoc.judul_ujian,
      Number(nilaiDoc.skor_akhir || 0),
      nilaiDoc.status_koreksi || "Selesai",
      nilaiDoc.detail_jawaban || []
    );
  } catch (err) {
    hideLoading();
    showToast("Gagal memuat hasil: " + err.message, "error");
  }
}

function tampilkanHasilCBT(user, mapel, judul, skor, statusKoreksi, detailJawaban) {
  document.getElementById("cbtArena").classList.add("hidden");
  document.getElementById("cbtHasilBox").classList.remove("hidden");

  document.getElementById("hasilFoto").innerHTML = renderAvatarHTML(user.foto, user.nama);
  document.getElementById("hasilNama").innerText = user.nama;
  document.getElementById("hasilMeta").innerText = `NISN: ${user.nisn} • Kelas ${user.kelas}`;
  document.getElementById("hasilUjianInfo").innerText = `${mapel} — ${judul}`;
  document.getElementById("hasilSkorAngka").innerText = skor;
  document.getElementById("hasilStatus").innerText = statusKoreksi;

  const benarCount = detailJawaban.filter(d => d.benar).length;
  document.getElementById("hasilReviewSummary").innerHTML = `
    <span class="font-bold text-slate-900">Pembahasan Jawaban</span>
    <span class="text-xs font-semibold px-3 py-1 rounded-full bg-emerald-50 text-emerald-800">${benarCount} Benar dari ${detailJawaban.length} Soal</span>`;

  document.getElementById("hasilPembahasanList").innerHTML = detailJawaban
    .map(
      d => `
    <div class="card-clean p-4 border-l-4 ${
      d.tipe === "ISIAN"
        ? "border-l-amber-400"
        : d.benar
        ? "border-l-emerald-600"
        : "border-l-rose-500"
    }">
      <div class="flex justify-between items-center mb-1.5">
        <span class="text-xs font-bold text-slate-500">Soal #${d.no} (${d.tipe})</span>
        <span class="text-xs font-bold px-2 py-0.5 rounded ${
          d.tipe === "ISIAN"
            ? "bg-amber-100 text-amber-800"
            : d.benar
            ? "bg-emerald-100 text-emerald-800"
            : "bg-rose-100 text-rose-800"
        }">${d.tipe === "ISIAN" ? "Esai" : d.benar ? "✓ Benar" : "✕ Salah"}</span>
      </div>
      <p class="text-sm font-medium text-slate-900 mb-2">${formatTextRTL(d.teks)}</p>
      <p class="text-xs text-slate-600"><b>Jawaban Anda:</b> ${d.jawabanSiswa}</p>
      ${d.kunci ? `<p class="text-xs text-emerald-700 mt-0.5"><b>Kunci Jawaban:</b> ${d.kunci}</p>` : ""}
      ${d.penjelasan ? `<p class="text-xs text-slate-500 mt-1.5 pt-1.5 border-t border-slate-100">💡 ${d.penjelasan}</p>` : ""}
    </div>`
    )
    .join("");

  window.scrollTo({ top: 0, behavior: "smooth" });
}

export function tutupHasilCBT() {
  cleanupCbtRuntime();
  loadSiswaDashboard("UJIAN");
}

Object.assign(window, {
  mulaiUjian,
  resumeActiveCBT,
  lihatHasilUjian,
  jawabPG,
  toggleJawabMCMA,
  jawabIsian,
  jawabJodoh,
  geserUrutan,
  konfirmasiUrutan,
  toggleRagu,
  lompatSoal,
  pindahSoal,
  confirmKeluarCBT,
  konfirmasiSelesaiUjian,
  tutupHasilCBT
});
