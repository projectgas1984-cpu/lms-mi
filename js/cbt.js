import { fsGetDoc, fsSetDoc, fsQuery } from "./firebase.js";
import { callGAS } from "./api.js";
import {
  showLoading,
  hideLoading,
  showToast,
  askConfirm,
  askPrompt,
  showView,
  formatTextRTL,
  fixDriveUrl,
  zoomImage,
  renderAvatarHTML
} from "./ui.js";
import { getCurrentUser } from "./auth.js";

let cbtInfo = null;
let cbtSoalList = [];
let cbtIndex = 0;
let cbtJawaban = {};
let cbtRagu = {};
let cbtPlayCount = {};
let cbtTimerInterval = null;
let cbtTimeLeft = 0;
let cbtWarned5Min = false;

export function stopCBTTimer() {
  if (cbtTimerInterval) {
    clearInterval(cbtTimerInterval);
    cbtTimerInterval = null;
  }
}

function playWarningBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch (e) {}
}

function formatTimer(sec) {
  const s = Math.max(0, sec);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = n => String(n).padStart(2, "0");
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function startCBTTimer() {
  stopCBTTimer();
  const user = getCurrentUser();
  const badge = document.getElementById("cbtTimerBadge");
  const noTimerBadge = document.getElementById("cbtNoTimerBadge");
  const warnBanner = document.getElementById("cbtWarningBanner");
  const textEl = document.getElementById("cbtTimerText");
  warnBanner.classList.add("hidden");

  if (!cbtInfo || !cbtInfo.Durasi || cbtInfo.Durasi <= 0) {
    badge.classList.add("hidden");
    noTimerBadge.classList.remove("hidden");
    return;
  }

  badge.classList.remove("hidden");
  noTimerBadge.classList.add("hidden");
  const storageKey = "cbt_end_" + user.nisn + "_" + cbtInfo.ID_Ujian;
  let endTime = Number(localStorage.getItem(storageKey));
  if (!endTime || isNaN(endTime)) {
    endTime = Date.now() + cbtInfo.Durasi * 60 * 1000;
    localStorage.setItem(storageKey, String(endTime));
  }

  const tick = () => {
    cbtTimeLeft = Math.ceil((endTime - Date.now()) / 1000);
    textEl.innerText = formatTimer(cbtTimeLeft);
    if (cbtTimeLeft <= 300 && cbtTimeLeft > 0) {
      badge.className =
        "px-3.5 py-1.5 rounded-xl bg-rose-100 border border-rose-300 text-rose-700 text-sm font-extrabold flex items-center gap-1.5 animate-pulse";
      warnBanner.classList.remove("hidden");
      if (!cbtWarned5Min) {
        cbtWarned5Min = true;
        showToast("⚠️ Sisa waktu kurang dari 5 menit!", "warn");
        playWarningBeep();
      }
    } else if (cbtTimeLeft > 300) {
      badge.className =
        "px-3.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-extrabold flex items-center gap-1.5";
    }
    if (cbtTimeLeft <= 0) {
      stopCBTTimer();
      document.getElementById("confirmModal").classList.add("hidden");
      showToast("⏱️ Waktu habis! Jawaban dikirim otomatis.", "warn");
      kirimJawabanUjian(true);
    }
  };
  tick();
  cbtTimerInterval = setInterval(tick, 1000);
}

export async function mulaiUjian(idUjian, butuhToken) {
  const user = getCurrentUser();
  let tokenInput = "";
  if (butuhToken) {
    tokenInput = await askPrompt({
      title: "Token Ujian",
      label: "Masukkan Token Ujian dari Guru:",
      placeholder: "Ketik token..."
    });
    if (tokenInput === null) return;
  }

  showLoading("Menyiapkan soal CBT...");
  try {
    const [ujianDoc, existingNilai] = await Promise.all([
      fsGetDoc("bank_soal", idUjian),
      fsGetDoc("nilai_ujian", `${user.nisn}_${idUjian}`)
    ]);
    hideLoading();

    if (!ujianDoc || String(ujianDoc.status_ujian || "").toUpperCase() !== "AKTIF") {
      return showToast("Ujian belum tersedia atau ditutup.", "error");
    }

    const jenis = String(ujianDoc.jenis || "UJIAN").toUpperCase();
    if (existingNilai) {
      const izin = String(existingNilai.izin_ulang || "").toUpperCase();
      if (jenis !== "LATIHAN" && izin !== "DISETUJUI") {
        return showToast("Anda sudah mengerjakan ujian ini. Minta izin Guru untuk mengulang.", "error");
      }
    }

    const tokenRequired = String(ujianDoc.token || "").trim();
    if (tokenRequired && String(tokenInput || "").trim().toUpperCase() !== tokenRequired.toUpperCase()) {
      return showToast("Token ujian salah atau belum diisi.", "error");
    }

    cbtInfo = {
      ID_Ujian: ujianDoc.id_ujian || idUjian,
      Judul: ujianDoc.judul_ujian,
      Mapel: ujianDoc.mapel,
      Jenis: jenis,
      Durasi: Number(ujianDoc.durasi || 0)
    };

    const rawSoal = ujianDoc.soal_list || [];
    cbtIndex = 0;
    cbtPlayCount = {};
    cbtWarned5Min = false;

    cbtSoalList = rawSoal.map((s, idx) => {
      const base = {
        index: idx,
        tipe: String(s.tipe || "PG").toUpperCase(),
        bacaan: s.bacaan || "",
        teks: s.teks || "",
        mediaUrl: s.mediaUrl || "",
        opsi: s.opsi || [],
        kunci: s.kunci || "",
        bobot: Number(s.bobot || 10),
        penjelasan: s.penjelasan || ""
      };

      if (base.tipe === "PG" || base.tipe === "LISTENING") {
        const letters = ["A", "B", "C", "D"];
        const mapped = (base.opsi || []).map((txt, i) => ({ key: letters[i], text: txt }));
        for (let i = mapped.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [mapped[i], mapped[j]] = [mapped[j], mapped[i]];
        }
        return { ...base, shuffledOpsi: mapped };
      } else if (base.tipe === "MENJODOHKAN") {
        const kananList = (base.opsi || []).map(p => p.kanan);
        for (let i = kananList.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [kananList[i], kananList[j]] = [kananList[j], kananList[i]];
        }
        return { ...base, shuffledKanan: kananList };
      }
      return base;
    });

    const saved = localStorage.getItem("cbt_" + user.nisn + "_" + idUjian);
    cbtJawaban = saved ? JSON.parse(saved) : {};
    cbtRagu = {};

    document.getElementById("cbtJudul").innerText = cbtInfo.Judul;
    document.getElementById("cbtMapel").innerText = cbtInfo.Mapel;
    document.getElementById("cbtPesertaFoto").innerHTML = renderAvatarHTML(user.foto, user.nama);
    document.getElementById("cbtPesertaNama").innerText = user.nama;
    document.getElementById("cbtPesertaMeta").innerText = "NISN: " + user.nisn + " • Kelas " + user.kelas;
    document.getElementById("cbtArena").classList.remove("hidden");
    document.getElementById("cbtHasilBox").classList.add("hidden");
    showView("viewCBT");
    renderSoalCBT();
    startCBTTimer();
  } catch (err) {
    hideLoading();
    showToast("Gagal menyiapkan soal: " + err.message, "error");
  }
}

function renderSoalCBT() {
  const s = cbtSoalList[cbtIndex];
  document.getElementById("cbtNomorLabel").innerText = "Soal No. " + (cbtIndex + 1);
  document.getElementById("cbtTipeBadge").innerText = s.tipe;
  const bBox = document.getElementById("cbtBacaanBox");
  if (s.bacaan && s.bacaan.trim() !== "") {
    bBox.innerHTML = `<p class="text-[11px] font-bold uppercase tracking-wide text-amber-800 mb-1.5">📖 Teks Bacaan / Wacana</p>${formatTextRTL(s.bacaan)}`;
    bBox.classList.remove("hidden");
  } else {
    bBox.innerHTML = "";
    bBox.classList.add("hidden");
  }

  document.getElementById("cbtTeksSoal").innerHTML = formatTextRTL(s.teks);
  const mBox = document.getElementById("cbtMediaBox");
  if (s.mediaUrl) {
    if (s.tipe === "LISTENING") {
      const played = cbtPlayCount[cbtIndex] || 0;
      mBox.innerHTML = `<div class="p-3 bg-slate-50 border rounded-xl flex items-center justify-between gap-3"><audio id="cbtAudioPlayer" src="${s.mediaUrl}" onplay="catatPutarAudio(${cbtIndex})"></audio><button onclick="putarAudioCBT(${cbtIndex})" class="px-4 py-2 rounded-lg bg-emerald-700 text-white text-xs font-semibold">▶ Putar Audio</button><span class="text-xs text-slate-500">Diputar: <b id="playCountLbl">${played}</b> / 2 kali</span></div>`;
    } else {
      const imgSrc = fixDriveUrl(s.mediaUrl);
      mBox.innerHTML = `<img src="${imgSrc}" onclick="zoomImage('${imgSrc}')" class="max-h-64 rounded-xl border cursor-zoom-in" title="Klik untuk perbesar" />`;
    }
  } else {
    mBox.innerHTML = "";
  }

  const oBox = document.getElementById("cbtOpsiBox");
  const currentAns = cbtJawaban[cbtIndex];
  if (s.tipe === "PG" || s.tipe === "LISTENING") {
    const displayLabels = ["A", "B", "C", "D"];
    oBox.innerHTML = (s.shuffledOpsi || [])
      .map((opt, i) => {
        const selected = currentAns === opt.key;
        return `<button onclick="pilihJawabanCBT('${opt.key}')" class="w-full text-left p-3.5 rounded-xl border flex items-start gap-3 transition ${selected ? "border-emerald-600 bg-emerald-50 ring-1 ring-emerald-600" : "border-slate-200 hover:bg-slate-50"}"><span class="w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${selected ? "bg-emerald-700 text-white" : "bg-slate-100 text-slate-700"}">${displayLabels[i] || i + 1}</span><div class="flex-1 text-sm">${formatTextRTL(opt.text)}</div></button>`;
      })
      .join("");
  } else if (s.tipe === "ISIAN") {
    oBox.innerHTML = `<textarea id="cbtIsianInput" oninput="ketikJawabanCBT(this.value)" rows="4" placeholder="Tulis jawaban kamu di sini..." class="w-full p-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600">${currentAns || ""}</textarea>`;
  } else if (s.tipe === "MENJODOHKAN") {
    const ansObj = currentAns || {};
    oBox.innerHTML = (s.opsi || [])
      .map(
        (pair, pIdx) => `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center p-3 rounded-xl border border-slate-200">
        <div class="text-sm font-semibold">${formatTextRTL(pair.kiri)}</div>
        <select onchange="pilihJodohCBT(${pIdx}, this.value)" class="px-3 py-2 rounded-lg border text-sm bg-white">
          <option value="">-- Pilih Pasangan --</option>
          ${(s.shuffledKanan || []).map(k => `<option value="${k}" ${ansObj[pIdx] === k ? "selected" : ""}>${k}</option>`).join("")}
        </select>
      </div>`
      )
      .join("");
  }

  document.getElementById("btnPrevSoal").disabled = cbtIndex === 0;
  document.getElementById("btnNextSoal").innerText =
    cbtIndex === cbtSoalList.length - 1 ? "Cek Peta Soal" : "Selanjutnya →";
  renderPetaSoal();
}

export function putarAudioCBT(idx) {
  if ((cbtPlayCount[idx] || 0) >= 2) return showToast("Batas pemutaran audio (2 kali) sudah habis.", "warn");
  document.getElementById("cbtAudioPlayer").play();
}

export function catatPutarAudio(idx) {
  cbtPlayCount[idx] = (cbtPlayCount[idx] || 0) + 1;
  const lbl = document.getElementById("playCountLbl");
  if (lbl) lbl.innerText = cbtPlayCount[idx];
}

function autoSaveCBT() {
  const user = getCurrentUser();
  localStorage.setItem("cbt_" + user.nisn + "_" + cbtInfo.ID_Ujian, JSON.stringify(cbtJawaban));
}

export function pilihJawabanCBT(val) {
  cbtJawaban[cbtIndex] = val;
  autoSaveCBT();
  renderSoalCBT();
}

export function ketikJawabanCBT(val) {
  cbtJawaban[cbtIndex] = val;
  autoSaveCBT();
  renderPetaSoal();
}

export function pilihJodohCBT(pIdx, val) {
  if (!cbtJawaban[cbtIndex]) cbtJawaban[cbtIndex] = {};
  cbtJawaban[cbtIndex][pIdx] = val;
  autoSaveCBT();
  renderPetaSoal();
}

export function toggleRagu() {
  cbtRagu[cbtIndex] = !cbtRagu[cbtIndex];
  renderPetaSoal();
}

export function pindahSoal(delta) {
  const next = cbtIndex + delta;
  if (next >= 0 && next < cbtSoalList.length) {
    cbtIndex = next;
    renderSoalCBT();
  }
}

export function lompatSoal(idx) {
  cbtIndex = idx;
  renderSoalCBT();
}

function renderPetaSoal() {
  document.getElementById("cbtPetaGrid").innerHTML = cbtSoalList
    .map((_, i) => {
      const isCurrent = i === cbtIndex;
      const isRagu = cbtRagu[i];
      const hasAns =
        cbtJawaban[i] !== undefined &&
        String(cbtJawaban[i]).trim() !== "" &&
        (typeof cbtJawaban[i] !== "object" || Object.keys(cbtJawaban[i]).length > 0);
      const cls = isRagu
        ? "bg-amber-400 text-slate-900"
        : hasAns
        ? "bg-emerald-600 text-white"
        : "bg-slate-100 text-slate-700";
      return `<button onclick="lompatSoal(${i})" class="h-9 rounded-lg text-xs font-bold ${cls} ${isCurrent ? "ring-2 ring-slate-900" : ""}">${i + 1}</button>`;
    })
    .join("");
}

export function confirmKeluarCBT() {
  if (!document.getElementById("cbtHasilBox").classList.contains("hidden")) {
    tutupHasilCBT();
    return;
  }
  askConfirm("Keluar dari layar ujian? Waktu tetap berjalan dan jawaban sementara tersimpan.", () => {
    stopCBTTimer();
    showView("viewSiswa");
  });
}

export function konfirmasiSelesaiUjian() {
  askConfirm("Yakin ingin mengirim semua jawaban sekarang?", () => kirimJawabanUjian(false));
}

function renderReviewJawabanHTML(d, statusKoreksi) {
  if (d.tipe === "MENJODOHKAN") {
    let obj = {};
    try {
      obj = typeof d.jawabanSiswa === "string" ? JSON.parse(d.jawabanSiswa || "{}") : d.jawabanSiswa || {};
    } catch (e) {}
    const pairs = Array.isArray(d.opsi) ? d.opsi : [];
    if (pairs.length === 0) {
      return `<div class="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs"><b>Jawaban Kamu:</b> ${d.jawabanSiswa || "-"}</div>`;
    }
    return (
      `<div class="space-y-1.5 mb-2">` +
      pairs
        .map((p, pIdx) => {
          const jwb = String(obj[pIdx] || "-");
          const ok = jwb.trim() === String(p.kanan || "").trim();
          return `<div class="p-2 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${ok ? "bg-emerald-50 border-emerald-200 text-emerald-900" : "bg-rose-50 border-rose-200 text-rose-900"}"><span><b>${p.kiri}</b> → ${jwb}</span><span class="font-bold">${ok ? "✓ Cocok" : "✕ Seharusnya: " + p.kanan}</span></div>`;
        })
        .join("") +
      `</div>`
    );
  }
  if (d.tipe === "ISIAN") {
    const sudah = String(statusKoreksi || "").toLowerCase() === "selesai";
    return `<div class="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs mb-2"><span class="font-bold text-slate-600 block mb-0.5">Jawaban Kamu:</span><div class="text-slate-900">${formatTextRTL(d.jawabanSiswa || "-")}</div><span class="inline-block mt-1.5 text-[11px] font-semibold ${sudah ? "text-emerald-700" : "text-amber-700"}">${sudah ? "✓ Sudah dikoreksi oleh Guru" : "⏳ Menunggu koreksi Guru"}</span></div>`;
  }
  const jwbTeks = d.jawabanSiswaTeks || d.jawabanSiswa || "-";
  const boxCls = d.benar
    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
    : "bg-rose-50 border-rose-200 text-rose-900";
  let html = `<div class="p-2.5 rounded-lg border text-xs mb-2 ${boxCls}"><span class="font-bold block mb-0.5">${d.benar ? "✓ Jawaban Kamu (Benar):" : "✕ Jawaban Kamu:"}</span><div>${formatTextRTL(jwbTeks)}</div></div>`;
  if (!d.benar && d.kunciTeks) {
    html += `<div class="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50/70 text-emerald-900 text-xs mb-2"><span class="font-bold block mb-0.5">🔑 Kunci Jawaban Benar:</span><div>${formatTextRTL(d.kunciTeks)}</div></div>`;
  }
  return html;
}

function tampilkanHasilCBT(res, info) {
  const user = getCurrentUser();
  document.getElementById("cbtJudul").innerText = info.Judul;
  document.getElementById("cbtMapel").innerText = info.Mapel;
  document.getElementById("cbtArena").classList.add("hidden");
  document.getElementById("cbtHasilBox").classList.remove("hidden");
  document.getElementById("hasilStatus").innerText = res.statusKoreksi;
  document.getElementById("hasilFoto").innerHTML = renderAvatarHTML(user.foto, user.nama);
  document.getElementById("hasilNama").innerText = user.nama;
  document.getElementById("hasilMeta").innerText = "NISN: " + user.nisn + " • Kelas " + user.kelas;
  document.getElementById("hasilUjianInfo").innerText = info.Mapel + " — " + info.Judul;

  const rank = Number(res.peringkat || 0);
  const cardEl = document.getElementById("hasilCard");
  const fotoEl = document.getElementById("hasilFoto");
  const badgeEl = document.getElementById("hasilRankBadge");
  if (rank >= 1 && rank <= 3) {
    const medalIcon = rank === 1 ? "🏆" : rank === 2 ? "🥈" : "🥉";
    cardEl.className =
      "relative bg-gradient-to-b from-amber-50/70 to-white border-2 border-amber-400 ring-4 ring-amber-200/60 rounded-2xl p-6 text-center shadow-md overflow-hidden";
    fotoEl.className =
      "w-20 h-20 rounded-full bg-amber-100 text-amber-800 border-2 border-amber-400 ring-2 ring-amber-200 overflow-hidden flex items-center justify-center font-bold text-2xl shadow-xs";
    badgeEl.className =
      "absolute top-3 right-3 px-3 py-1 rounded-full text-xs font-extrabold flex items-center gap-1.5 bg-amber-100 text-amber-900 border border-amber-300 shadow-xs";
    badgeEl.innerHTML = `<span>${medalIcon}</span><span>Juara #${rank}</span>`;
  } else {
    cardEl.className =
      "relative bg-white border-2 border-emerald-500 rounded-2xl p-6 text-center shadow-sm overflow-hidden";
    fotoEl.className =
      "w-20 h-20 rounded-full bg-emerald-100 text-emerald-800 border-2 border-emerald-500 overflow-hidden flex items-center justify-center font-bold text-2xl shadow-xs";
    badgeEl.className =
      "absolute top-3 right-3 px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1 bg-emerald-50 text-emerald-700 border border-emerald-200";
    badgeEl.innerHTML = rank > 0 ? `<span>Peringkat #${rank}</span>` : "";
  }
  if (rank <= 0) badgeEl.classList.add("hidden");

  if (window.anime) {
    window.anime({
      targets: { val: 0 },
      val: res.nilaiAuto,
      round: 1,
      duration: 900,
      update: anim => (document.getElementById("hasilSkorAngka").innerText = anim.animations[0].currentValue)
    });
  } else {
    document.getElementById("hasilSkorAngka").innerText = res.nilaiAuto;
  }

  const list = res.detail || [];
  const jmlBenar = list.filter(d => d.tipe !== "ISIAN" && d.benar).length;
  const jmlSalah = list.filter(d => d.tipe !== "ISIAN" && !d.benar).length;
  const jmlIsian = list.filter(d => d.tipe === "ISIAN").length;

  document.getElementById("hasilReviewSummary").innerHTML =
    `<span class="font-bold text-slate-900">📋 Review Jawaban (${list.length} Soal)</span>` +
    `<div class="flex flex-wrap gap-2 text-xs font-bold">` +
    `<span class="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800">✓ Benar: ${jmlBenar}</span>` +
    `<span class="px-2.5 py-1 rounded-lg bg-rose-100 text-rose-800">✕ Kurang Tepat: ${jmlSalah}</span>` +
    (jmlIsian > 0
      ? `<span class="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-800">✍️ Isian: ${jmlIsian}</span>`
      : "") +
    `</div>`;

  document.getElementById("hasilPembahasanList").innerHTML =
    list.length === 0
      ? `<div class="bg-white border border-slate-200 rounded-xl p-4 text-sm text-slate-500 text-center">Detail jawaban belum tersedia untuk ujian ini.</div>`
      : list
          .map(d => {
            const isIsian = d.tipe === "ISIAN";
            const sudahKoreksi = String(res.statusKoreksi || "").toLowerCase() === "selesai";
            const badgeCls = isIsian
              ? sudahKoreksi
                ? "bg-emerald-100 text-emerald-700"
                : "bg-amber-100 text-amber-800"
              : d.benar
              ? "bg-emerald-100 text-emerald-700"
              : "bg-rose-100 text-rose-700";
            const badgeTxt = isIsian
              ? sudahKoreksi
                ? "Sudah Dikoreksi"
                : "Menunggu Koreksi"
              : d.benar
              ? "✓ Benar"
              : "✕ Kurang Tepat";
            return `
              <div class="bg-white border border-emerald-100 rounded-xl p-4 text-sm shadow-xs">
                <div class="flex justify-between items-center mb-2">
                  <span class="font-bold text-slate-900">Soal #${d.no} <span class="text-xs font-semibold text-slate-500">(${d.tipe})</span></span>
                  <span class="text-xs font-bold px-2.5 py-0.5 rounded-full ${badgeCls}">${badgeTxt}</span>
                </div>
                ${d.bacaan ? `<div class="mb-2 p-2.5 rounded-lg bg-amber-50/70 border border-amber-200 text-xs text-slate-700 max-h-32 overflow-y-auto"><b>📖 Bacaan:</b> ${formatTextRTL(d.bacaan)}</div>` : ""}
                <div class="text-slate-800 mb-3">${formatTextRTL(d.teks)}</div>
                ${d.mediaUrl && d.tipe !== "LISTENING" ? `<img src="${fixDriveUrl(d.mediaUrl)}" onclick="zoomImage('${fixDriveUrl(d.mediaUrl)}')" class="max-h-40 rounded-lg border mb-3 cursor-zoom-in" />` : ""}
                ${renderReviewJawabanHTML(d, res.statusKoreksi)}
                ${d.penjelasan ? `<div class="p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600"><b>💡 Pembahasan:</b> ${d.penjelasan}</div>` : ""}
              </div>`;
          })
          .join("");
}

export async function lihatHasilUjian(idUjian) {
  const user = getCurrentUser();
  showLoading("Memuat hasil & review jawaban...");
  try {
    const [row, semuaNilai] = await Promise.all([
      fsGetDoc("nilai_ujian", `${user.nisn}_${idUjian}`),
      fsQuery("nilai_ujian", [["id_ujian", "==", idUjian]])
    ]);
    hideLoading();
    if (!row) return showToast("Riwayat hasil ujian tidak ditemukan.", "error");

    const pesertaUjian = [...semuaNilai].sort((a, b) => Number(b.skor_akhir || 0) - Number(a.skor_akhir || 0));
    const idxPeringkat = pesertaUjian.findIndex(n => String(n.nisn) === String(user.nisn));
    const peringkat = idxPeringkat >= 0 ? idxPeringkat + 1 : 1;

    stopCBTTimer();
    showView("viewCBT");
    tampilkanHasilCBT(
      {
        nilaiAuto: Number(row.skor_akhir || 0),
        statusKoreksi: row.status_koreksi || "Selesai",
        peringkat,
        detail: row.detail_jawaban || []
      },
      { ID_Ujian: idUjian, Judul: row.judul_ujian, Mapel: row.mapel }
    );
  } catch (err) {
    hideLoading();
    showToast("Gagal memuat hasil ujian: " + err.message, "error");
  }
}

export async function kirimJawabanUjian(isAuto = false) {
  stopCBTTimer();
  const user = getCurrentUser();
  showLoading(isAuto ? "Waktu habis! Menyimpan jawaban..." : "Mengirim & menilai jawaban...");

  try {
    const letters = ["A", "B", "C", "D"];
    let totalBobotAuto = 0;
    let skorDiperolehAuto = 0;
    let adaIsian = false;

    const detail = cbtSoalList.map((s, idx) => {
      const tipe = s.tipe;
      const bobot = Number(s.bobot || 10);
      const jwbSiswa = cbtJawaban[idx];
      const opsiArr = s.opsi || [];
      let benar = false;
      let teksJawaban = "";
      let jawabanSiswaTeks = "";
      let kunciTeks = "";

      if (tipe === "PG" || tipe === "LISTENING") {
        totalBobotAuto += bobot;
        const jKey = String(jwbSiswa || "").trim().toUpperCase();
        const kKey = String(s.kunci || "").trim().toUpperCase();
        teksJawaban = jKey || "-";
        const jIdx = letters.indexOf(jKey);
        const kIdx = letters.indexOf(kKey);
        jawabanSiswaTeks = jIdx >= 0 && opsiArr[jIdx] ? jKey + ". " + opsiArr[jIdx] : jKey || "-";
        kunciTeks = kIdx >= 0 && opsiArr[kIdx] ? kKey + ". " + opsiArr[kIdx] : kKey;

        if (jKey && jKey === kKey) {
          benar = true;
          skorDiperolehAuto += bobot;
        }
      } else if (tipe === "MENJODOHKAN") {
        totalBobotAuto += bobot;
        const objJwb = jwbSiswa || {};
        let cocok = 0;
        opsiArr.forEach((p, pIdx) => {
          if (String(objJwb[pIdx] || "").trim() === String(p.kanan || "").trim()) cocok++;
        });
        if (opsiArr.length > 0 && cocok === opsiArr.length) {
          benar = true;
          skorDiperolehAuto += bobot;
        } else if (opsiArr.length > 0) {
          skorDiperolehAuto += (cocok / opsiArr.length) * bobot;
        }
        teksJawaban = JSON.stringify(objJwb);
        jawabanSiswaTeks = teksJawaban;
      } else if (tipe === "ISIAN") {
        adaIsian = true;
        teksJawaban = String(jwbSiswa || "-");
        jawabanSiswaTeks = teksJawaban;
      }

      return {
        no: idx + 1,
        tipe,
        bacaan: s.bacaan || "",
        mediaUrl: s.mediaUrl || "",
        teks: s.teks,
        opsi: opsiArr,
        jawabanSiswa: teksJawaban,
        jawabanSiswaTeks,
        kunciTeks,
        benar,
        penjelasan: s.penjelasan || ""
      };
    });

    const nilaiAuto = totalBobotAuto > 0 ? Math.round((skorDiperolehAuto / totalBobotAuto) * 100) : 0;
    const statusKoreksi = adaIsian ? "Menunggu Koreksi Esai" : "Selesai";
    const now = new Date();
    const waktu =
      String(now.getDate()).padStart(2, "0") +
      "/" +
      String(now.getMonth() + 1).padStart(2, "0") +
      "/" +
      now.getFullYear() +
      " " +
      String(now.getHours()).padStart(2, "0") +
      ":" +
      String(now.getMinutes()).padStart(2, "0");

    const docId = `${user.nisn}_${cbtInfo.ID_Ujian}`;
    const idRekap = "RK" + Date.now();

    await fsSetDoc(
      "nilai_ujian",
      docId,
      {
        id_rekap: idRekap,
        waktu,
        nisn: String(user.nisn),
        nama: user.nama,
        kelas: String(user.kelas),
        id_ujian: cbtInfo.ID_Ujian,
        judul_ujian: cbtInfo.Judul,
        mapel: cbtInfo.Mapel,
        skor_otomatis: nilaiAuto,
        skor_esai: 0,
        skor_akhir: nilaiAuto,
        status_koreksi: statusKoreksi,
        izin_ulang: "",
        detail_jawaban: detail
      },
      false
    );

    // Sinkronisasi rekap nilai ke Google Sheets di latar belakang (non-blocking)
    callGAS("syncNilaiSheet", {
      idRekap,
      waktu,
      nisn: user.nisn,
      nama: user.nama,
      kelas: user.kelas,
      idUjian: cbtInfo.ID_Ujian,
      judulUjian: cbtInfo.Judul,
      mapel: cbtInfo.Mapel,
      skorOtomatis: nilaiAuto,
      skorEsai: 0,
      skorAkhir: nilaiAuto,
      statusKoreksi,
      izinUlang: "",
      detail
    }).catch(() => {});

    const pesertaUjian = await fsQuery("nilai_ujian", [["id_ujian", "==", cbtInfo.ID_Ujian]]);
    pesertaUjian.sort((a, b) => Number(b.skor_akhir || 0) - Number(a.skor_akhir || 0));
    const idxPeringkat = pesertaUjian.findIndex(n => String(n.nisn) === String(user.nisn));
    const peringkat = idxPeringkat >= 0 ? idxPeringkat + 1 : 1;

    localStorage.removeItem("cbt_" + user.nisn + "_" + cbtInfo.ID_Ujian);
    localStorage.removeItem("cbt_end_" + user.nisn + "_" + cbtInfo.ID_Ujian);

    hideLoading();
    tampilkanHasilCBT(
      {
        nilaiAuto,
        statusKoreksi,
        peringkat,
        detail
      },
      cbtInfo
    );
  } catch (err) {
    hideLoading();
    showToast("Gagal mengirim jawaban: " + err.message, "error");
  }
}

export async function tutupHasilCBT() {
  await window.loadSiswaDashboard();
}

Object.assign(window, {
  stopCBTTimer,
  mulaiUjian,
  putarAudioCBT,
  catatPutarAudio,
  pilihJawabanCBT,
  ketikJawabanCBT,
  pilihJodohCBT,
  toggleRagu,
  pindahSoal,
  lompatSoal,
  confirmKeluarCBT,
  konfirmasiSelesaiUjian,
  lihatHasilUjian,
  tutupHasilCBT
});
