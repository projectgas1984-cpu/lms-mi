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

let heartbeatInterval = null;
let unsubLiveSession = null;
let pindahTabCount = 0;
let lastCheatTimestamp = 0;
let lastPerintahId = "";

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

  pindahTabCount = 0;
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
        pindah_tab_count: 0,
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
      showToast(
        `📢 Pesan dari Guru: ${data.pesan_perintah || "Harap fokus mengerjakan ujian dan tidak membuka tab lain!"}`,
        "warn"
      );
    }

    if (data.perintah === "PAKSA_SELESAI" && data.perintah_id !== lastPerintahId) {
      lastPerintahId = data.perintah_id;
      showToast("⛔ Ujian dihentikan oleh Guru/Admin. Mengirim jawaban...", "warn");
      submitUjian(true);
    }
  });

  if (heartbeatInterval) clearInterval(heartbeatInterval);
  heartbeatInterval = setInterval(() => {
    syncLiveTelemetry("MENGERJAKAN");
  }, 30000);
}

async function syncLiveTelemetry(status = "MENGERJAKAN") {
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

function attachAntiCheat() {
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("blur", onWindowBlur);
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
}

export async function mulaiUjian(idUjian, butuhToken) {
  let tokenInput = "";
  if (butuhToken) {
    const t = await askPrompt({
      title: "Token Ujian Diperlukan",
      label: "Masukkan Token Ujian dari Guru:",
      defaultValue: ""
    });
    if (t === null) return;
    tokenInput = t.trim();
  }

  showLoading("Mempersiapkan lembar ujian...");
  try {
    const ujianDoc = await fsGetDoc("bank_soal", idUjian);
    hideLoading();
    if (!ujianDoc) return showToast("Data ujian tidak ditemukan.", "error");

    const realToken = String(ujianDoc.token || "").trim();
    if (realToken && realToken !== tokenInput) {
      return showToast("Token ujian salah!", "error");
    }

    const rawSoal = Array.isArray(ujianDoc.soal_list) ? ujianDoc.soal_list : [];
    if (rawSoal.length === 0) return showToast("Paket soal ini belum memiliki butir soal.", "error");

    let prepared = rawSoal.map((s, idx) => {
      const item = { ...s, _origIdx: idx };
      if (
        ujianDoc.acak_opsi &&
        (s.tipe === "PG" || s.tipe === "LISTENING") &&
        Array.isArray(s.opsi) &&
        s.opsi.length === 4
      ) {
        const letters = ["A", "B", "C", "D"];
        const mapped = s.opsi.map((text, oIdx) => ({
          origKey: letters[oIdx],
          text
        }));
        const shuffledOpsi = shuffleArray(mapped).map((entry, newIdx) => ({
          displayKey: letters[newIdx],
          origKey: entry.origKey,
          text: entry.text
        }));
        item._shuffledOpsi = shuffledOpsi;
      }
      return item;
    });

    if (ujianDoc.acak_soal) {
      prepared = shuffleArray(prepared);
    }

    activeUjian = { ...ujianDoc, id_ujian: ujianDoc.id_ujian || idUjian };
    activeSoalList = prepared;
    currentIdx = 0;
    jawabanMap = {};
    raguMap = {};

    const user = getCurrentUser();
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
    attachAntiCheat();
    startCbtTimer(Number(activeUjian.durasi || 0));
    renderCBTSoal();
    renderPetaSoal();
    initLiveSession();
  } catch (err) {
    hideLoading();
    showToast("Gagal memulai ujian: " + err.message, "error");
  }
}

function startCbtTimer(durasiMenit) {
  if (cbtTimerInterval) clearInterval(cbtTimerInterval);
  const badge = document.getElementById("cbtTimerBadge");
  const noTimerBadge = document.getElementById("cbtNoTimerBadge");
  const timerText = document.getElementById("cbtTimerText");
  const warnBanner = document.getElementById("cbtWarningBanner");

  if (!durasiMenit || durasiMenit <= 0) {
    badge.classList.add("hidden");
    noTimerBadge.classList.remove("hidden");
    return;
  }

  noTimerBadge.classList.add("hidden");
  badge.classList.remove("hidden");
  cbtSecondsLeft = durasiMenit * 60;

  const updateUI = () => {
    const m = Math.floor(cbtSecondsLeft / 60);
    const s = cbtSecondsLeft % 60;
    timerText.innerText = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;

    if (cbtSecondsLeft <= 300) {
      badge.className =
        "px-3.5 py-1.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-700 text-sm font-extrabold flex items-center gap-1.5 animate-pulse";
      warnBanner.classList.remove("hidden");
    } else {
      badge.className =
        "px-3.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-extrabold flex items-center gap-1.5";
    }
  };

  updateUI();
  cbtTimerInterval = setInterval(() => {
    cbtSecondsLeft -= 1;
    if (cbtSecondsLeft <= 0) {
      clearInterval(cbtTimerInterval);
      cbtTimerInterval = null;
      showToast("Waktu ujian habis! Mengirim jawaban otomatis...", "warn");
      submitUjian(true);
      return;
    }
    updateUI();
  }, 1000);
}

function renderCBTSoal() {
  const s = activeSoalList[currentIdx];
  if (!s) return;

  document.getElementById("cbtNomorLabel").innerText = `Soal No. ${currentIdx + 1} dari ${activeSoalList.length}`;
  document.getElementById("cbtTipeBadge").innerText = s.tipe || "PG";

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
      const hasAns =
        s.tipe === "MENJODOHKAN"
          ? ans && typeof ans === "object" && Object.keys(ans).length > 0
          : ans !== undefined && String(ans).trim() !== "";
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
  renderCBTSoal();
  renderPetaSoal();
  syncLiveTelemetry("MENGERJAKAN");
}

export function jawabIsian(origIdx, val) {
  jawabanMap[origIdx] = val;
  renderPetaSoal();
}

export function jawabJodoh(origIdx, pIdx, val) {
  if (!jawabanMap[origIdx] || typeof jawabanMap[origIdx] !== "object") {
    jawabanMap[origIdx] = {};
  }
  jawabanMap[origIdx][pIdx] = val;
  renderPetaSoal();
  syncLiveTelemetry("MENGERJAKAN");
}

export function toggleRagu() {
  const s = activeSoalList[currentIdx];
  if (!s) return;
  raguMap[s._origIdx] = !raguMap[s._origIdx];
  renderPetaSoal();
  syncLiveTelemetry("MENGERJAKAN");
}

export function lompatSoal(idx) {
  currentIdx = idx;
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
    renderCBTSoal();
    renderPetaSoal();
    syncLiveTelemetry("MENGERJAKAN");
  }
}

export function confirmKeluarCBT() {
  askConfirm("Yakin keluar dari ujian? Progres jawaban saat ini belum dikirim.", async () => {
    await syncLiveTelemetry("OFFLINE");
    cleanupCbtRuntime();
    loadSiswaDashboard("UJIAN");
  });
}

export function konfirmasiSelesaiUjian() {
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

    if (s.tipe === "PG" || s.tipe === "LISTENING") {
      autoTotal += 1;
      isBenar = String(ans || "").trim().toUpperCase() === String(s.kunci || "").trim().toUpperCase();
      if (isBenar) autoBenar += 1;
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
    } else if (s.tipe === "ISIAN") {
      hasEsai = true;
    }

    return {
      no: idx + 1,
      tipe: s.tipe,
      teks: s.teks,
      jawabanSiswa: String(displayAns || "-"),
      kunci: s.tipe === "MENJODOHKAN" ? (s.opsi || []).map(p => `${p.kiri} → ${p.kanan}`).join("; ") : s.kunci || "",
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
  lihatHasilUjian,
  jawabPG,
  jawabIsian,
  jawabJodoh,
  toggleRagu,
  lompatSoal,
  pindahSoal,
  confirmKeluarCBT,
  konfirmasiSelesaiUjian,
  tutupHasilCBT
});
