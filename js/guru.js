import { fsGetDoc, fsSetDoc, fsUpdateDoc, fsDeleteDoc, fsGetAll } from "./firebase.js";
import { callGAS } from "./api.js";
import {
  showLoading,
  hideLoading,
  showToast,
  askConfirm,
  askPrompt,
  showView,
  fixDriveUrl,
  compressImageFile,
  loadScriptOnce,
  loadCSSOnce
} from "./ui.js";
import { getCurrentUser } from "./auth.js";
import { loadLeaderboard } from "./siswa.js";

const PDFJS_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
const PDFJS_WORKER = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
const CROPPER_CSS = "https://cdnjs.cloudflare.com/ajax/libs/cropperjs/1.6.2/cropper.min.css";
const CROPPER_JS = "https://cdnjs.cloudflare.com/ajax/libs/cropperjs/1.6.2/cropper.min.js";

let guruData = null;
let draftSoal = [];
let editingUjianId = null;
let lksPageImages = [];
let cropperInstance = null;
let activeCropIdx = null;
let activeKoreksiDocId = null;

const GURU_TAB_TITLES = {
  BERANDA: "Beranda Guru",
  BUAT: "Scan LKS & Buat Soal",
  BANK: "Bank Soal & Paket Ujian",
  MATERI: "Manajemen Bahan Ajar",
  NILAI: "Rekap Nilai & Koreksi",
  PERINGKAT: "Papan Peringkat Siswa"
};

async function ensurePdfJs() {
  await loadScriptOnce(PDFJS_URL);
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  }
}

async function ensureCropperJs() {
  loadCSSOnce(CROPPER_CSS);
  await loadScriptOnce(CROPPER_JS);
}

function toSuperscriptText(raw) {
  const clean = raw.trim();
  if (!clean) return "";
  const supMap = {
    "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴",
    "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
    "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾",
    "n": "ⁿ", "i": "ⁱ"
  };
  const chars = [...clean];
  if (chars.every(ch => ch === " " || supMap[ch])) {
    return chars.map(ch => supMap[ch] || "").join("");
  }
  return clean.length === 1 ? `^${clean}` : `^(${clean})`;
}

async function extractLinesFromPDF(pdf) {
  const allLines = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const rawItems = (content.items || [])
      .map(it => {
        const str = it.str || "";
        const x = it.transform ? it.transform[4] : 0;
        const y = it.transform ? it.transform[5] : 0;
        const fontSize = it.transform
          ? Math.hypot(it.transform[0], it.transform[1]) || it.height || 11
          : it.height || 11;
        return { str, x, y, width: it.width || 0, fontSize, isSup: false };
      })
      .filter(it => it.str.trim() !== "");

    if (rawItems.length === 0) continue;

    const sizes = rawItems.map(it => it.fontSize).sort((a, b) => a - b);
    const medianFont = sizes[Math.floor(sizes.length / 2)] || 11;

    const normalItems = [];
    const smallItems = [];
    for (const it of rawItems) {
      if (it.fontSize < medianFont * 0.88 && it.str.trim().length <= 8) {
        smallItems.push(it);
      } else {
        normalItems.push(it);
      }
    }

    normalItems.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of normalItems) {
      let target = lines.find(l => Math.abs(l.y - it.y) <= medianFont * 0.45);
      if (!target) {
        target = { y: it.y, baseFont: it.fontSize, items: [] };
        lines.push(target);
      }
      target.items.push(it);
    }

    for (const sup of smallItems) {
      let bestLine = null;
      let bestDist = Infinity;

      for (const l of lines) {
        const dy = sup.y - l.y;
        if (dy >= -l.baseFont * 0.25 && dy <= l.baseFont * 0.9) {
          const dist = Math.abs(dy);
          if (dist < bestDist) {
            bestDist = dist;
            bestLine = l;
          }
        }
      }

      if (bestLine) {
        bestLine.items.push(sup);
      } else {
        lines.push({ y: sup.y, baseFont: sup.fontSize, items: [sup] });
      }
    }

    lines.sort((a, b) => b.y - a.y);

    for (const l of lines) {
      l.items.sort((a, b) => a.x - b.x);

      const lineSizes = l.items.map(it => it.fontSize).sort((a, b) => a - b);
      const lineMaxFont = lineSizes[lineSizes.length - 1] || l.baseFont;
      const mainItems = l.items.filter(it => it.fontSize >= lineMaxFont * 0.88);
      const baseYs = (mainItems.length ? mainItems : l.items).map(it => it.y).sort((a, b) => a - b);
      const baseY = baseYs[Math.floor(baseYs.length / 2)] || l.y;

      let lineText = "";
      let prevEndX = null;

      for (let i = 0; i < l.items.length; i++) {
        const it = l.items[i];
        const trimmed = it.str.trim();
        const isRaised = it.y - baseY > lineMaxFont * 0.08;
        const isSmaller = it.fontSize < lineMaxFont * 0.88;
        const isShortMath = trimmed.length <= 8 && /^[0-9+\-=()ni]+$/i.test(trimmed);

        if (i > 0 && isRaised && (isSmaller || (it.y - baseY > lineMaxFont * 0.18 && isShortMath))) {
          it.isSup = true;
        }

        if (it.isSup) {
          lineText += toSuperscriptText(it.str);
        } else {
          if (prevEndX !== null && it.x - prevEndX > lineMaxFont * 0.16) {
            lineText += " ";
          }
          lineText += trimmed;
        }
        prevEndX = it.x + it.width;
      }

      const cleaned = lineText.replace(/\s+/g, " ").trim();
      if (cleaned) allLines.push(cleaned);
    }
  }

  return allLines;
}

function normalizeMcmaKunci(val) {
  const letters = String(val || "")
    .toUpperCase()
    .match(/[A-D]/g);
  if (!letters || letters.length === 0) return "A";
  return [...new Set(letters)].sort().join(",");
}

function parseAikenMIFromLines(lines) {
  const soalList = [];
  let current = null;
  let lastField = "";
  let lastOpsiIdx = -1;
  let sharedBacaan = null;
  let collectingSharedBacaan = false;

  const pushCurrent = () => {
    if (!current || !current.teks) return;
    if (current._rawPasangan && current.tipe === "MENJODOHKAN") {
      current.opsi = current._rawPasangan
        .split("|")
        .map(pair => {
          const [kiri, kanan] = pair.split("=").map(s => (s || "").trim());
          return { kiri, kanan };
        })
        .filter(p => p.kiri && p.kanan);
      delete current._rawPasangan;
    }
    if (current._rawUrutan && current.tipe === "MENGURUTKAN") {
      current.opsi = current._rawUrutan
        .split("|")
        .map(s => s.trim())
        .filter(Boolean);
      delete current._rawUrutan;
    }
    if (current.tipe === "PG" || current.tipe === "LISTENING") {
      while (current.opsi.length < 4) current.opsi.push("");
      if (!current.kunci) current.kunci = "A";
    } else if (current.tipe === "PGK_MCMA") {
      while (current.opsi.length < 4) current.opsi.push("");
      current.kunci = normalizeMcmaKunci(current.kunci);
    } else if (current.tipe === "MENGURUTKAN") {
      current.opsi = (current.opsi || []).filter(item => String(item).trim() !== "");
      current.kunci = "";
    }
    soalList.push(current);
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 1. Deteksi header bacaan bersama
    const matchBacaanRange = line.match(
      /(?:nomer|nomor|no\.?|soal)\s*(\d{1,3})\s*(?:-|–|—|s\/d|sd|sampai)\s*(\d{1,3})/i
    );
    if (matchBacaanRange && !/^\d{1,3}[.)]\s+/.test(line)) {
      pushCurrent();
      current = null;
      lastField = "";
      lastOpsiIdx = -1;
      sharedBacaan = {
        start: Number(matchBacaanRange[1]),
        end: Number(matchBacaanRange[2]),
        text: line,
        hasBody: false
      };
      collectingSharedBacaan = true;
      continue;
    }

    // 2. Deteksi awal nomor soal
    const matchSoal = line.match(/^(\d{1,3})[.)]\s+(.+)$/);
    if (matchSoal) {
      collectingSharedBacaan = false;
      pushCurrent();
      const noSoal = Number(matchSoal[1]);
      let bacaanUntukSoal = "";
      if (sharedBacaan && noSoal >= sharedBacaan.start && noSoal <= sharedBacaan.end) {
        bacaanUntukSoal = sharedBacaan.text;
      } else if (sharedBacaan && noSoal > sharedBacaan.end) {
        sharedBacaan = null;
      }

      current = {
        tipe: "PG",
        bacaan: bacaanUntukSoal,
        teks: matchSoal[2].trim(),
        opsi: [],
        kunci: "",
        mediaUrl: "",
        penjelasan: "",
        bobot: 10
      };
      lastField = "teks";
      lastOpsiIdx = -1;
      continue;
    }

    if (collectingSharedBacaan && sharedBacaan) {
      sharedBacaan.text += (sharedBacaan.hasBody ? " " : "\n") + line;
      sharedBacaan.hasBody = true;
      continue;
    }

    // 3. Tag BACAAN:
    const matchBacaanTag = line.match(/^BACAAN\s*:\s*(.+)$/i);
    if (matchBacaanTag) {
      if (current) {
        current.bacaan = matchBacaanTag[1].trim();
        lastField = "bacaan";
        lastOpsiIdx = -1;
      } else {
        sharedBacaan = { start: 1, end: 999, text: matchBacaanTag[1].trim(), hasBody: true };
        collectingSharedBacaan = true;
      }
      continue;
    }

    if (!current) continue;

    // 4. Deteksi Opsi A, B, C, D
    const matchOpsi = line.match(/^([A-D])[.)]\s+(.+)$/i);
    if (matchOpsi && ["PG", "LISTENING", "PGK_MCMA", "MENGURUTKAN"].includes(current.tipe)) {
      const idx = matchOpsi[1].toUpperCase().charCodeAt(0) - 65;
      current.opsi[idx] = matchOpsi[2].trim();
      lastField = "opsi";
      lastOpsiIdx = idx;
      continue;
    }

    // 5. Deteksi Tag TIPE, KUNCI, PEMBAHASAN, PASANGAN, URUTAN
    const matchTipe = line.match(/^TIPE\s*:\s*(.+)$/i);
    if (matchTipe) {
      let t = matchTipe[1].trim().toUpperCase();
      if (t === "PGK" || t === "MCMA" || t === "PGK MCMA") t = "PGK_MCMA";
      current.tipe = t;
      if (current.tipe === "ISIAN") current.opsi = [];
      lastField = "tipe";
      lastOpsiIdx = -1;
      continue;
    }

    const matchKunci = line.match(/^(?:KUNCI|JAWABAN|ANSWER)\s*:\s*(.+)$/i);
    if (matchKunci) {
      const val = matchKunci[1].trim();
      if (current.tipe === "PG" || current.tipe === "LISTENING") {
        current.kunci = val.charAt(0).toUpperCase();
      } else if (current.tipe === "PGK_MCMA") {
        current.kunci = normalizeMcmaKunci(val);
      } else {
        current.kunci = val;
      }
      lastField = "kunci";
      lastOpsiIdx = -1;
      continue;
    }

    const matchBahasan = line.match(/^PEMBAHASAN\s*:\s*(.+)$/i);
    if (matchBahasan) {
      current.penjelasan = matchBahasan[1].trim();
      lastField = "penjelasan";
      lastOpsiIdx = -1;
      continue;
    }

    const matchPasangan = line.match(/^PASANGAN\s*:\s*(.+)$/i);
    if (matchPasangan && current.tipe === "MENJODOHKAN") {
      current._rawPasangan = matchPasangan[1].trim();
      lastField = "pasangan";
      lastOpsiIdx = -1;
      continue;
    }

    const matchUrutan = line.match(/^URUTAN\s*:\s*(.+)$/i);
    if (matchUrutan && current.tipe === "MENGURUTKAN") {
      current._rawUrutan = matchUrutan[1].trim();
      lastField = "urutan";
      lastOpsiIdx = -1;
      continue;
    }

    // 6. Sambung baris lanjutan (termasuk opsi A-D multi-baris)
    if (lastField === "opsi" && lastOpsiIdx >= 0) {
      current.opsi[lastOpsiIdx] += " " + line;
    } else if (lastField === "pasangan") {
      current._rawPasangan += " " + line;
    } else if (lastField === "urutan") {
      current._rawUrutan += " " + line;
    } else if (lastField === "penjelasan") {
      current.penjelasan += " " + line;
    } else if (lastField === "bacaan") {
      current.bacaan += " " + line;
    } else if (current.opsi.length === 0 && !current.kunci) {
      current.teks += " " + line;
    }
  }

  pushCurrent();
  return soalList;
}

export function switchGuruTab(tab) {
  ["BERANDA", "BUAT", "BANK", "MATERI", "NILAI", "PERINGKAT", "LIVE"].forEach(t => {
    const cap = t.charAt(0) + t.slice(1).toLowerCase();
    const panel = document.getElementById("guruPanel" + cap);
    if (panel) panel.classList.toggle("hidden", t !== tab);

    const sideBtn = document.getElementById("gSide" + cap);
    if (sideBtn) {
      sideBtn.className =
        t === tab
          ? "w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-sm font-semibold bg-emerald-700 text-white shadow-xs transition"
          : "w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-sm font-medium text-slate-600 hover:bg-emerald-50 hover:text-emerald-800 transition";
    }

    const botBtn = document.getElementById("gBot" + cap);
    if (botBtn) {
      botBtn.className =
        t === tab
          ? "relative flex-1 flex flex-col items-center justify-center py-1.5 text-emerald-700 font-bold"
          : "relative flex-1 flex flex-col items-center justify-center py-1.5 text-slate-400 hover:text-slate-600 font-medium";
    }
  });

  const titleEl = document.getElementById("guruPageTitle");
  if (titleEl) titleEl.innerText = GURU_TAB_TITLES[tab] || "Panel Guru";

  if (tab === "PERINGKAT") loadLeaderboard("guruLeaderboardBody", "guruPodiumBox");
  if (tab === "NILAI") renderGuruChart("guruNilaiChart", "guruChartInstance");
  if (tab === "BERANDA") renderGuruChart("guruBerandaChart", "guruBerandaChartInstance");
  if (tab === "LIVE" && window.startGuruLiveMonitor) window.startGuruLiveMonitor();
  else if (window.stopGuruLiveMonitor) window.stopGuruLiveMonitor();
}

export async function loadGuruDashboard(targetTab = "BERANDA") {
  const user = getCurrentUser();
  if (!user) return;

  showLoading("Memuat ruang kerja guru...");
  try {
    const [mapelDocs, ujianDocs, materiDocs, nilaiDocs] = await Promise.all([
      fsGetAll("master_mapel"),
      fsGetAll("bank_soal"),
      fsGetAll("materi"),
      fsGetAll("nilai_ujian")
    ]);
    hideLoading();

    const nipStr = String(user.nip);
    const ujianList = ujianDocs
      .filter(u => String(u.pembuat_nip) === nipStr || String(u.status_berbagi).toUpperCase() === "BERSAMA")
      .map(u => ({
        ID_Ujian: u.id_ujian || u.id,
        Kelas: String(u.kelas || ""),
        Mapel: u.mapel || "Umum",
        Judul_Ujian: u.judul_ujian || "",
        Pembuat_NIP: String(u.pembuat_nip || ""),
        Status_Berbagi: u.status_berbagi || "PRIBADI",
        Status_Ujian: String(u.status_ujian || "AKTIF").toUpperCase(),
        Token: u.token || "",
        Jenis: String(u.jenis || "UJIAN").toUpperCase(),
        Durasi: Number(u.durasi || 0),
        Is_Mine: String(u.pembuat_nip) === nipStr,
        Soal_List: Array.isArray(u.soal_list) ? u.soal_list : []
      }));

    const materiList = materiDocs
      .map(m => ({
        ID_Materi: m.id_materi || m.id,
        Kelas: String(m.kelas || ""),
        Mapel: m.mapel || "",
        Urutan_Bab: Number(m.urutan_bab || 1),
        Judul: m.judul || "",
        Tipe_Konten: m.tipe_konten || "TEKS",
        Isi_Teks: m.isi_teks || "",
        Link_Media: m.link_media || "",
        Pembuat_NIP: m.pembuat_nip || ""
      }))
      .sort((a, b) => Number(a.Kelas) - Number(b.Kelas) || a.Urutan_Bab - b.Urutan_Bab);

    const nilaiList = nilaiDocs.map(n => ({
      Doc_ID: n.id,
      ID_Rekap: n.id_rekap || n.id,
      Waktu: n.waktu || "",
      NISN: String(n.nisn || ""),
      Nama: n.nama || "",
      Kelas: String(n.kelas || ""),
      ID_Ujian: n.id_ujian || "",
      Judul_Ujian: n.judul_ujian || "",
      Mapel: n.mapel || "",
      Skor_Otomatis: Number(n.skor_otomatis || 0),
      Skor_Esai: Number(n.skor_esai || 0),
      Skor_Akhir: Number(n.skor_akhir || 0),
      Status_Koreksi: n.status_koreksi || "Selesai",
      Izin_Ulang: String(n.izin_ulang || "").toUpperCase(),
      Detail: n.detail_jawaban || []
    }));

    const mapelMaster = mapelDocs.map(m => ({
      ID_Mapel: m.id_mapel || m.id,
      Kelas: String(m.kelas || ""),
      Nama_Mapel: m.nama_mapel || ""
    }));

    guruData = { mapelMaster, ujianList, materiList, nilaiList };

    document.getElementById("guruNama").innerText = user.nama;
    document.getElementById("guruHeroNama").innerText = "Assalamu'alaikum, " + user.nama;
    showView("viewGuru");

    const antrean = nilaiList.filter(
      n => String(n.Status_Koreksi).includes("Menunggu") || n.Izin_Ulang === "DIMINTA"
    );
    const perluTindakan = antrean.length;

    document.getElementById("kpiGuruUjian").innerText = ujianList.length;
    document.getElementById("kpiGuruMateri").innerText = materiList.length;
    document.getElementById("kpiGuruKoreksi").innerText = perluTindakan;
    document.getElementById("kpiGuruSubmit").innerText = nilaiList.length;

    const sideBadge = document.getElementById("gSideNilaiBadge");
    const botBadge = document.getElementById("gBotNilaiBadge");
    if (sideBadge) {
      sideBadge.innerText = perluTindakan;
      sideBadge.classList.toggle("hidden", perluTindakan === 0);
    }
    if (botBadge) {
      botBadge.innerText = perluTindakan;
      botBadge.classList.toggle("hidden", perluTindakan === 0);
    }

    if (window.motionAnimate) {
      window.motionAnimate(".guru-kpi", { opacity: [0, 1], y: [8, 0] }, { duration: 0.25 });
    }

    const inboxEl = document.getElementById("guruActionInbox");
    if (inboxEl) {
      inboxEl.innerHTML =
        antrean.length === 0
          ? `<div class="p-4 rounded-xl bg-emerald-50/50 border border-emerald-100 text-xs text-emerald-800 flex items-center gap-2.5"><span class="text-base">✓</span><span>Tidak ada antrean koreksi esai maupun permintaan izin ulang saat ini.</span></div>`
          : antrean
              .slice(0, 6)
              .map(n => {
                const butuhEsai = String(n.Status_Koreksi).includes("Menunggu");
                const butuhIzin = n.Izin_Ulang === "DIMINTA";
                return `
                <div class="p-3 rounded-xl bg-amber-50/60 border border-amber-200/80 flex flex-wrap items-center justify-between gap-2">
                  <div class="min-w-0">
                    <p class="font-bold text-slate-900 text-xs truncate">${n.Nama} (Kelas ${n.Kelas})</p>
                    <p class="text-[11px] text-slate-600 truncate">${n.Judul_Ujian}</p>
                  </div>
                  <div class="flex flex-wrap gap-1.5 shrink-0">
                    ${butuhEsai ? `<button onclick="bukaKoreksiModal('${n.Doc_ID}')" class="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-semibold">✍️ Koreksi</button>` : ""}
                    ${butuhIzin ? `<button onclick="setujuiUlang('${n.Doc_ID}')" class="px-2.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-semibold">✓ Izinkan Ulang</button>` : ""}
                  </div>
                </div>`;
              })
              .join("");
    }

    const recent = [...nilaiList].reverse().slice(0, 5);
    document.getElementById("guruRecentList").innerHTML =
      recent.length === 0
        ? `<p class="text-xs text-slate-400">Belum ada siswa yang mengumpulkan ujian.</p>`
        : recent
            .map(
              n => `
          <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-100 flex justify-between items-center gap-2">
            <div class="min-w-0">
              <p class="font-bold text-slate-800 text-xs truncate">${n.Nama} (Kls ${n.Kelas})</p>
              <p class="text-[11px] text-slate-500 truncate">${n.Judul_Ujian}</p>
            </div>
            <span class="font-extrabold text-sm shrink-0 ${String(n.Status_Koreksi).includes("Menunggu") ? "text-amber-600" : "text-emerald-700"}">${n.Skor_Akhir}</span>
          </div>`
            )
            .join("");

    updateDropdownMapel("buatKelas", "buatMapel");
    updateDropdownMapel("matKelas", "matMapel");
    renderGuruBankSoal();
    renderGuruMateri();
    renderGuruNilai();
    switchGuruTab(targetTab);
  } catch (err) {
    hideLoading();
    showToast("Gagal memuat data guru: " + err.message, "error");
  }
}

export function updateDropdownMapel(kelasSelectId, mapelSelectId) {
  if (!guruData) return;
  const k = document.getElementById(kelasSelectId).value;
  const list = (guruData.mapelMaster || []).filter(m => String(m.Kelas) === String(k));
  document.getElementById(mapelSelectId).innerHTML =
    list.length === 0
      ? `<option value="Umum">Umum (Belum ada mapel dari Admin)</option>`
      : list.map(m => `<option value="${m.Nama_Mapel}">${m.Nama_Mapel}</option>`).join("");
}

export function openAIGeneratorModal() {
  document.getElementById("aiKisiFile").value = "";
  document.getElementById("aiGenModal").classList.remove("hidden");
}

export async function prosesGenerateSoalAI() {
  const kelas = document.getElementById("buatKelas").value;
  const mapel = document.getElementById("buatMapel").value;
  const jumlah = document.getElementById("aiJumlah").value;
  const tipe = document.getElementById("aiTipe").value;
  const level = document.getElementById("aiLevel").value;
  let kisiKisi = document.getElementById("aiKisiText").value.trim();
  const file = document.getElementById("aiKisiFile").files[0];

  if (!kisiKisi && !file) {
    return showToast("Isi kisi-kisi manual atau upload file kisi-kisi terlebih dahulu.", "error");
  }

  document.getElementById("aiGenModal").classList.add("hidden");
  showLoading("AI sedang menyusun soal dari kisi-kisi...");

  try {
    let base64 = "";
    if (file) {
      const fName = (file.name || "").toLowerCase();
      const isPdf = file.type === "application/pdf" || fName.endsWith(".pdf");
      const isText = file.type.startsWith("text/") || fName.endsWith(".txt") || fName.endsWith(".csv");
      const isImage = file.type.startsWith("image/") || /\.(jpg|jpeg|png|webp)$/i.test(fName);

      if (isPdf) {
        await ensurePdfJs();
        const buf = await file.arrayBuffer();
        const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
        const lines = await extractLinesFromPDF(pdf);
        const extractedText = lines.join("\n").trim();

        if (extractedText.length >= 20) {
          kisiKisi = (kisiKisi ? kisiKisi + "\n\n" : "") + extractedText.slice(0, 12000);
        } else {
          const page = await pdf.getPage(1);
          const viewport = page.getViewport({ scale: 1.6 });
          const canvas = document.createElement("canvas");
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
          base64 = canvas.toDataURL("image/jpeg", 0.85);
        }
      } else if (isText) {
        const textContent = (await file.text()).trim();
        if (!textContent) {
          hideLoading();
          return showToast("File teks kisi-kisi kosong.", "error");
        }
        kisiKisi = (kisiKisi ? kisiKisi + "\n\n" : "") + textContent.slice(0, 12000);
      } else if (isImage) {
        base64 = await compressImageFile(file, 1400, 0.85);
      } else {
        hideLoading();
        return showToast("Format file belum didukung. Simpan kisi-kisi sebagai PDF, TXT, atau Gambar (JPG/PNG).", "error");
      }
    }

    const res = await callGAS("generateSoalAI", {
      kelas,
      mapel,
      jumlah,
      tipe,
      level,
      kisiKisi,
      base64,
      mimeType: "image/jpeg"
    });
    hideLoading();
    if (res.status !== "success") return showToast(res.message, "error");

    draftSoal = [...draftSoal, ...res.soal.map(s => ({ ...s, bacaan: s.bacaan || "", mediaUrl: "", bobot: 10 }))];
    renderDraftSoal();
    showToast(res.soal.length + " soal berhasil dibuat AI! Silakan periksa sebelum disimpan.");
  } catch (err) {
    hideLoading();
    showToast("Gagal membuat soal AI: " + err.message, "error");
  }
}

export async function handleScanLKS(e) {
  const file = e.target.files[0];
  if (!file) return;

  const fName = (file.name || "").toLowerCase();
  const isPdf = file.type === "application/pdf" || fName.endsWith(".pdf");

  if (isPdf) {
    showLoading("Membaca teks PDF...");
    try {
      await ensurePdfJs();
      const buf = await file.arrayBuffer();
      const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
      const lines = await extractLinesFromPDF(pdf);

      // Hanya pakai parser teks jika PDF benar-benar memakai format template Aiken-MI
      const hasAikenMarkers = lines.some(
        l =>
          /^(?:TIPE|KUNCI|JAWABAN|ANSWER|PASANGAN|URUTAN)\s*:/i.test(l.trim()) ||
          /^[A-D][.)]\s+/i.test(l.trim())
      );
      const parsedAiken = hasAikenMarkers ? parseAikenMIFromLines(lines) : [];

      if (parsedAiken.length > 0) {
        draftSoal = [...draftSoal, ...parsedAiken];
        renderDraftSoal();
        hideLoading();
        e.target.value = "";
        showToast(`Berhasil membaca ${parsedAiken.length} soal langsung dari teks PDF!`);
        return;
      }

      // Jika bukan template Aiken-MI (misalnya LKS tabel/matematika/gambar), lanjut scan visual AI
      const total = pdf.numPages;
      let totalAdded = 0;

      for (let p = 1; p <= total; p++) {
        showLoading(`Memindai PDF halaman ${p} dari ${total}...`);
        const page = await pdf.getPage(p);
        const viewport = page.getViewport({ scale: 1.7 });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        const imgBase64 = canvas.toDataURL("image/jpeg", 0.84);
        const pageIdx = lksPageImages.push(imgBase64) - 1;

        const res = await callGAS("scanLKS", { base64: imgBase64, mimeType: "image/jpeg" });
        if (res.status === "success" && Array.isArray(res.soal)) {
          draftSoal = [
            ...draftSoal,
            ...res.soal.map(s => ({ ...s, bacaan: s.bacaan || "", mediaUrl: "", bobot: 10, _srcPageIdx: pageIdx }))
          ];
          totalAdded += res.soal.length;
          renderDraftSoal();
        }
      }
      hideLoading();
      showToast(`Selesai! ${totalAdded} soal diekstrak dari ${total} halaman PDF.`);
    } catch (err) {
      hideLoading();
      showToast("Gagal memproses PDF: " + err.message, "error");
    }
    e.target.value = "";
    return;
  }

  if (!file.type.startsWith("image/")) {
    e.target.value = "";
    return showToast("Hanya file gambar atau PDF yang diizinkan.", "error");
  }

  showLoading("Mengompres & memindai soal LKS...");
  try {
    const imgBase64 = await compressImageFile(file, 1400, 0.85);
    const pageIdx = lksPageImages.push(imgBase64) - 1;
    const res = await callGAS("scanLKS", { base64: imgBase64, mimeType: "image/jpeg" });
    hideLoading();
    e.target.value = "";
    if (res.status !== "success") return showToast(res.message, "error");

    draftSoal = [
      ...draftSoal,
      ...res.soal.map(s => ({ ...s, bacaan: s.bacaan || "", mediaUrl: "", bobot: 10, _srcPageIdx: pageIdx }))
    ];
    renderDraftSoal();
    showToast(res.soal.length + " soal berhasil diekstrak dari LKS!");
  } catch (err) {
    hideLoading();
    showToast("Gagal memindai gambar: " + err.message, "error");
  }
}

export function tambahSoalManual() {
  draftSoal.push({
    tipe: "PG",
    bacaan: "",
    teks: "",
    opsi: ["", "", "", ""],
    kunci: "A",
    mediaUrl: "",
    penjelasan: "",
    bobot: 10
  });
  renderDraftSoal();
}

export function updateDraft(idx, field, val) {
  if (draftSoal[idx]) draftSoal[idx][field] = val;
}

export function updateDraftOpsi(idx, oIdx, val) {
  if (draftSoal[idx] && draftSoal[idx].opsi) draftSoal[idx].opsi[oIdx] = val;
}

export function toggleDraftKunciMCMA(idx, letter) {
  if (!draftSoal[idx]) return;
  const currentSet = new Set(
    String(draftSoal[idx].kunci || "")
      .toUpperCase()
      .split(",")
      .map(x => x.trim())
      .filter(x => ["A", "B", "C", "D"].includes(x))
  );
  if (currentSet.has(letter)) {
    currentSet.delete(letter);
  } else {
    currentSet.add(letter);
  }
  draftSoal[idx].kunci = [...currentSet].sort().join(",");
}

export function updateDraftPair(idx, pIdx, side, val) {
  if (draftSoal[idx] && draftSoal[idx].opsi && draftSoal[idx].opsi[pIdx]) {
    draftSoal[idx].opsi[pIdx][side] = val;
  }
}

export function addDraftPair(idx) {
  if (draftSoal[idx]) {
    draftSoal[idx].opsi.push({ kiri: "", kanan: "" });
    renderDraftSoal();
  }
}

export function updateDraftUrutan(idx, uIdx, val) {
  if (draftSoal[idx] && Array.isArray(draftSoal[idx].opsi)) {
    draftSoal[idx].opsi[uIdx] = val;
  }
}

export function addDraftUrutan(idx) {
  if (draftSoal[idx] && Array.isArray(draftSoal[idx].opsi)) {
    draftSoal[idx].opsi.push("");
    renderDraftSoal();
  }
}

export function removeDraftUrutan(idx, uIdx) {
  if (draftSoal[idx] && Array.isArray(draftSoal[idx].opsi) && draftSoal[idx].opsi.length > 2) {
    draftSoal[idx].opsi.splice(uIdx, 1);
    renderDraftSoal();
  }
}

export function removeDraftSoal(idx) {
  draftSoal.splice(idx, 1);
  renderDraftSoal();
}

function renderDraftSoal() {
  const box = document.getElementById("draftSoalContainer");
  const saveBar = document.getElementById("saveSoalBar");
  const countLbl = document.getElementById("draftSoalCountLabel");

  saveBar.classList.toggle("hidden", draftSoal.length === 0);
  if (countLbl) countLbl.innerText = `Draft: ${draftSoal.length} Soal siap disimpan`;

  box.innerHTML = draftSoal
    .map((s, idx) => {
      const mcmaKunciSet = new Set(
        String(s.kunci || "")
          .toUpperCase()
          .split(",")
          .map(x => x.trim())
      );

      let jawabanEditorHTML = "";
      if (s.tipe === "PG" || s.tipe === "LISTENING") {
        jawabanEditorHTML = `
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            ${["A", "B", "C", "D"]
              .map(
                (h, oIdx) =>
                  `<input type="text" value="${(s.opsi && s.opsi[oIdx]) || ""}" oninput="updateDraftOpsi(${idx}, ${oIdx}, this.value)" placeholder="Opsi ${h}" class="px-3 py-2 rounded-lg border text-sm bg-white" />`
              )
              .join("")}
          </div>
          <div class="flex items-center gap-2">
            <span class="text-xs font-semibold">Kunci Jawaban:</span>
            <select onchange="updateDraft(${idx}, 'kunci', this.value)" class="px-3 py-1.5 rounded-lg border text-xs font-bold bg-white">
              ${["A", "B", "C", "D"].map(h => `<option value="${h}" ${s.kunci === h ? "selected" : ""}>${h}</option>`).join("")}
            </select>
          </div>`;
      } else if (s.tipe === "PGK_MCMA") {
        jawabanEditorHTML = `
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            ${["A", "B", "C", "D"]
              .map(
                (h, oIdx) =>
                  `<input type="text" value="${(s.opsi && s.opsi[oIdx]) || ""}" oninput="updateDraftOpsi(${idx}, ${oIdx}, this.value)" placeholder="Opsi ${h}" class="px-3 py-2 rounded-lg border text-sm bg-white" />`
              )
              .join("")}
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <span class="text-xs font-semibold text-slate-700">Kunci Jawaban Benar (Pilih lebih dari 1):</span>
            ${["A", "B", "C", "D"]
              .map(
                h => `
                <label class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-bold cursor-pointer">
                  <input type="checkbox" ${mcmaKunciSet.has(h) ? "checked" : ""} onchange="toggleDraftKunciMCMA(${idx}, '${h}')" class="accent-emerald-700" />
                  <span>${h}</span>
                </label>`
              )
              .join("")}
          </div>`;
      } else if (s.tipe === "MENJODOHKAN") {
        jawabanEditorHTML = `
          <div class="space-y-2">
            ${(s.opsi || [])
              .map(
                (p, pIdx) =>
                  `<div class="grid grid-cols-2 gap-2"><input type="text" value="${p.kiri}" oninput="updateDraftPair(${idx}, ${pIdx}, 'kiri', this.value)" placeholder="Sisi Kiri" class="px-2 py-1.5 rounded-lg border text-xs bg-white" /><input type="text" value="${p.kanan}" oninput="updateDraftPair(${idx}, ${pIdx}, 'kanan', this.value)" placeholder="Pasangan Kanan" class="px-2 py-1.5 rounded-lg border text-xs bg-white" /></div>`
              )
              .join("")}
            <button onclick="addDraftPair(${idx})" class="text-xs text-emerald-700 font-semibold">+ Tambah Pasangan</button>
          </div>`;
      } else if (s.tipe === "MENGURUTKAN") {
        jawabanEditorHTML = `
          <div class="space-y-2">
            <p class="text-[11px] font-semibold text-emerald-800">Susun item di bawah sesuai URUTAN YANG BENAR (dari #1 ke terakhir). Di layar siswa akan diacak otomatis:</p>
            ${(s.opsi || [])
              .map(
                (item, uIdx) => `
                <div class="flex items-center gap-2">
                  <span class="w-7 h-7 rounded-lg bg-slate-900 text-white text-xs font-bold flex items-center justify-center shrink-0">${uIdx + 1}</span>
                  <input type="text" value="${item || ""}" oninput="updateDraftUrutan(${idx}, ${uIdx}, this.value)" placeholder="Langkah / item urutan ke-${uIdx + 1}" class="flex-1 px-3 py-1.5 rounded-lg border text-xs bg-white" />
                  ${(s.opsi || []).length > 2 ? `<button onclick="removeDraftUrutan(${idx}, ${uIdx})" class="px-2 py-1 rounded-lg bg-rose-50 text-rose-600 text-xs font-bold">✕</button>` : ""}
                </div>`
              )
              .join("")}
            <button onclick="addDraftUrutan(${idx})" class="text-xs text-emerald-700 font-semibold">+ Tambah Item Urutan</button>
          </div>`;
      } else {
        jawabanEditorHTML = `<p class="text-xs text-slate-500">Soal Isian/Esai akan dikoreksi manual di menu Rekap Nilai.</p>`;
      }

      return `
    <div class="p-4 rounded-xl border border-slate-200 bg-slate-50/40 space-y-3">
      <div class="flex flex-wrap justify-between items-center gap-2">
        <div class="flex items-center gap-2">
          <span class="font-bold text-slate-900">Soal #${idx + 1}</span>
          <select onchange="ubahTipeDraft(${idx}, this.value)" class="px-2.5 py-1 rounded-lg border text-xs font-semibold bg-white">
            <option value="PG" ${s.tipe === "PG" ? "selected" : ""}>PG (Pilihan Ganda)</option>
            <option value="PGK_MCMA" ${s.tipe === "PGK_MCMA" ? "selected" : ""}>PGK MCMA (Multi Jawaban)</option>
            <option value="MENJODOHKAN" ${s.tipe === "MENJODOHKAN" ? "selected" : ""}>MENJODOHKAN</option>
            <option value="MENGURUTKAN" ${s.tipe === "MENGURUTKAN" ? "selected" : ""}>MENGURUTKAN</option>
            <option value="ISIAN" ${s.tipe === "ISIAN" ? "selected" : ""}>ISIAN / Esai</option>
            <option value="LISTENING" ${s.tipe === "LISTENING" ? "selected" : ""}>LISTENING (Audio MP3)</option>
          </select>
        </div>
        <button onclick="removeDraftSoal(${idx})" class="text-xs text-rose-600 font-semibold hover:underline">Hapus</button>
      </div>
      <div class="bg-amber-50/60 border border-amber-200/80 rounded-xl p-2.5 space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label class="text-[11px] font-bold text-amber-900">📖 Teks Bacaan / Wacana Bersama (Opsional)</label>
          ${s.bacaan ? `<button onclick="terapkanBacaan(${idx})" class="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-200 hover:bg-amber-300 text-amber-950">📋 Terapkan ke Soal Berikutnya</button>` : ""}
        </div>
        <textarea oninput="updateDraft(${idx}, 'bacaan', this.value)" rows="2" placeholder="Isi jika soal ini memakai teks bacaan bersama..." class="w-full p-2 rounded-lg border border-amber-200 text-xs bg-white">${s.bacaan || ""}</textarea>
      </div>
      <textarea oninput="updateDraft(${idx}, 'teks', this.value)" rows="2" placeholder="Tulis pertanyaan soal..." class="w-full p-2.5 rounded-xl border text-sm bg-white">${s.teks}</textarea>
      <div class="flex flex-wrap items-center gap-2">
        ${(s._srcPageIdx !== undefined && lksPageImages[s._srcPageIdx]) || lksPageImages.length > 0 ? `<button onclick="openCropModal(${idx})" class="px-3 py-1.5 rounded-lg bg-amber-100 text-amber-800 text-xs font-semibold">✂️ Potong Gambar dari LKS/PDF</button>` : ""}
        ${
          s.tipe === "LISTENING"
            ? `<label class="cursor-pointer px-3 py-1.5 rounded-lg bg-slate-200 text-slate-800 text-xs font-semibold">🎵 Unggah Audio MP3 <input type="file" accept="audio/mp3,audio/mpeg" class="hidden" onchange="uploadMediaManual(event, ${idx})" /></label>`
            : `<label class="cursor-pointer px-3 py-1.5 rounded-lg bg-slate-200 text-slate-800 text-xs font-semibold">🖼️ Unggah Gambar Manual <input type="file" accept="image/*" class="hidden" onchange="uploadMediaManual(event, ${idx})" /></label>`
        }
        ${s.mediaUrl ? `<span class="text-xs text-emerald-700 font-semibold">✓ Media terpasang</span>` : ""}
      </div>
      ${s.mediaUrl && s.tipe !== "LISTENING" ? `<img src="${fixDriveUrl(s.mediaUrl)}" class="max-h-32 rounded-lg border" />` : ""}
      ${jawabanEditorHTML}
      <input type="text" value="${s.penjelasan || ""}" oninput="updateDraft(${idx}, 'penjelasan', this.value)" placeholder="Penjelasan / Pembahasan Jawaban (Opsional)" class="w-full px-3 py-2 rounded-lg border border-dashed text-xs bg-white" />
    </div>`;
    })
    .join("");
}

export function ubahTipeDraft(idx, tipe) {
  draftSoal[idx].tipe = tipe;
  if (tipe === "PG" || tipe === "LISTENING") {
    draftSoal[idx].opsi = ["", "", "", ""];
    draftSoal[idx].kunci = "A";
  } else if (tipe === "PGK_MCMA") {
    draftSoal[idx].opsi = ["", "", "", ""];
    draftSoal[idx].kunci = "A,B";
  } else if (tipe === "MENJODOHKAN") {
    draftSoal[idx].opsi = [
      { kiri: "", kanan: "" },
      { kiri: "", kanan: "" }
    ];
    draftSoal[idx].kunci = "";
  } else if (tipe === "MENGURUTKAN") {
    draftSoal[idx].opsi = ["", "", ""];
    draftSoal[idx].kunci = "";
  } else {
    draftSoal[idx].opsi = [];
    draftSoal[idx].kunci = "";
  }
  renderDraftSoal();
}

export async function terapkanBacaan(idx) {
  const bacaanSumber = draftSoal[idx].bacaan || "";
  if (!bacaanSumber.trim()) return showToast("Teks bacaan pada soal ini masih kosong.", "warn");
  const input = await askPrompt({
    title: "Salin Bacaan Bersama",
    label: `Salin bacaan Soal #${idx + 1} sampai soal nomor berapa? (Total soal: ${draftSoal.length})`,
    defaultValue: String(Math.min(idx + 3, draftSoal.length))
  });
  if (input === null) return;
  const sampai = Number(input);
  if (isNaN(sampai) || sampai <= idx + 1 || sampai > draftSoal.length) {
    return showToast("Nomor soal tujuan tidak valid.", "error");
  }
  for (let i = idx + 1; i < sampai; i++) draftSoal[i].bacaan = bacaanSumber;
  renderDraftSoal();
  showToast(`Bacaan diterapkan ke Soal #${idx + 1} s/d #${sampai}.`);
}

export async function uploadMediaManual(e, idx) {
  const file = e.target.files[0];
  if (!file) return;
  showLoading("Mengunggah media ke Google Drive...");
  try {
    if (file.type.startsWith("image/")) {
      const compressed = await compressImageFile(file, 1000, 0.82);
      const res = await callGAS("uploadMedia", { base64: compressed, mimeType: "image/jpeg", fileName: file.name });
      hideLoading();
      if (res.status === "success") {
        draftSoal[idx].mediaUrl = res.url;
        renderDraftSoal();
        showToast("Gambar berhasil diunggah!");
      } else {
        showToast(res.message, "error");
      }
    } else {
      const reader = new FileReader();
      reader.onload = async () => {
        const res = await callGAS("uploadMedia", { base64: reader.result, mimeType: file.type, fileName: file.name });
        hideLoading();
        if (res.status === "success") {
          draftSoal[idx].mediaUrl = res.url;
          renderDraftSoal();
          showToast("Audio berhasil diunggah!");
        } else {
          showToast(res.message, "error");
        }
      };
      reader.readAsDataURL(file);
    }
  } catch (err) {
    hideLoading();
    showToast("Gagal unggah media: " + err.message, "error");
  }
}

export async function openCropModal(idx) {
  activeCropIdx = idx;
  showLoading("Menyiapkan alat potong gambar...");
  try {
    await ensureCropperJs();
    hideLoading();
    const pIdx = draftSoal[idx]._srcPageIdx !== undefined ? draftSoal[idx]._srcPageIdx : lksPageImages.length - 1;
    const img = document.getElementById("cropImageTarget");
    img.src = lksPageImages[pIdx];
    document.getElementById("cropModal").classList.remove("hidden");
    if (cropperInstance) cropperInstance.destroy();
    cropperInstance = new window.Cropper(img, { viewMode: 1 });
  } catch (err) {
    hideLoading();
    showToast("Gagal memuat alat potong gambar.", "error");
  }
}

export function closeCropModal() {
  document.getElementById("cropModal").classList.add("hidden");
  if (cropperInstance) cropperInstance.destroy();
}

export async function saveCroppedImage() {
  const base64 = cropperInstance.getCroppedCanvas({ maxWidth: 900 }).toDataURL("image/jpeg", 0.85);
  closeCropModal();
  showLoading("Menyimpan potongan gambar ke Drive...");
  try {
    const res = await callGAS("uploadMedia", {
      base64,
      mimeType: "image/jpeg",
      fileName: "crop_" + Date.now() + ".jpg"
    });
    hideLoading();
    if (res.status === "success") {
      draftSoal[activeCropIdx].mediaUrl = res.url;
      renderDraftSoal();
      showToast("Gambar soal berhasil dipasang!");
    } else {
      showToast(res.message, "error");
    }
  } catch (err) {
    hideLoading();
    showToast("Gagal menyimpan gambar: " + err.message, "error");
  }
}

export function editUjian(idUjian) {
  const u = guruData.ujianList.find(x => x.ID_Ujian === idUjian);
  if (!u) return;
  editingUjianId = u.ID_Ujian;
  document.getElementById("buatKelas").value = String(u.Kelas);
  updateDropdownMapel("buatKelas", "buatMapel");
  document.getElementById("buatMapel").value = u.Mapel;
  document.getElementById("buatJenis").value = u.Jenis || "UJIAN";
  document.getElementById("buatJudul").value = u.Judul_Ujian;
  document.getElementById("buatDurasi").value = Number(u.Durasi || 0);
  document.getElementById("buatBerbagi").value = u.Status_Berbagi || "PRIBADI";
  document.getElementById("buatStatus").value = u.Status_Ujian || "AKTIF";
  document.getElementById("buatToken").value = u.Token || "";

  draftSoal = u.Soal_List.map(s => ({
    tipe: s.tipe || "PG",
    bacaan: s.bacaan || "",
    teks: s.teks || "",
    mediaUrl: s.mediaUrl || "",
    opsi: Array.isArray(s.opsi) ? s.opsi : [],
    kunci: s.kunci || "A",
    bobot: Number(s.bobot || 10),
    penjelasan: s.penjelasan || ""
  }));

  document.getElementById("editModeBanner").classList.remove("hidden");
  document.getElementById("btnSimpanUjian").innerText = "Simpan Perubahan Ujian";
  renderDraftSoal();
  switchGuruTab("BUAT");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

export function batalEditUjian() {
  editingUjianId = null;
  draftSoal = [];
  document.getElementById("buatJudul").value = "";
  document.getElementById("buatDurasi").value = 60;
  document.getElementById("buatToken").value = "";
  document.getElementById("buatJenis").value = "UJIAN";
  document.getElementById("editModeBanner").classList.add("hidden");
  document.getElementById("btnSimpanUjian").innerText = "Simpan ke Bank Soal";
  renderDraftSoal();
}

export async function simpanSemuaSoal() {
  const user = getCurrentUser();
  const kelas = document.getElementById("buatKelas").value;
  const mapel = document.getElementById("buatMapel").value;
  const jenis = document.getElementById("buatJenis").value;
  const judul = document.getElementById("buatJudul").value.trim();
  const durasi = Number(document.getElementById("buatDurasi").value || 0);
  const statusBerbagi = document.getElementById("buatBerbagi").value;
  const statusUjian = document.getElementById("buatStatus").value;
  const token = document.getElementById("buatToken").value.trim();

  if (!judul) return showToast("Judul ujian wajib diisi.", "error");
  if (draftSoal.length === 0) return showToast("Minimal harus ada 1 soal.", "error");
  for (let i = 0; i < draftSoal.length; i++) {
    const s = draftSoal[i];
    if (!s.teks.trim()) return showToast(`Pertanyaan Soal #${i + 1} masih kosong.`, "error");
    if (s.tipe === "PGK_MCMA" && !String(s.kunci || "").trim()) {
      return showToast(`Pilih minimal 1 kunci jawaban benar pada Soal #${i + 1} (PGK MCMA).`, "error");
    }
    if (s.tipe === "MENGURUTKAN") {
      const validItems = (s.opsi || []).filter(x => String(x).trim() !== "");
      if (validItems.length < 2) {
        return showToast(`Soal Mengurutkan #${i + 1} minimal harus memiliki 2 item.`, "error");
      }
    }
  }

  const cleanSoal = draftSoal.map(s => ({
    tipe: s.tipe || "PG",
    bacaan: s.bacaan || "",
    teks: s.teks || "",
    mediaUrl: s.mediaUrl || "",
    opsi:
      s.tipe === "MENGURUTKAN"
        ? (s.opsi || []).map(x => String(x).trim()).filter(Boolean)
        : s.opsi || [],
    kunci: String(s.kunci || "").trim(),
    bobot: Number(s.bobot || 10),
    penjelasan: s.penjelasan || ""
  }));

  const idUjian = editingUjianId || "UJ" + Date.now();
  showLoading(editingUjianId ? "Menyimpan perubahan ujian..." : "Menyimpan ke Bank Soal...");
  try {
    await fsSetDoc(
      "bank_soal",
      idUjian,
      {
        id_ujian: idUjian,
        kelas: String(kelas),
        mapel,
        judul_ujian: judul,
        pembuat_nip: String(user.nip),
        status_berbagi: statusBerbagi,
        status_ujian: statusUjian,
        token,
        jenis,
        durasi,
        soal_list: cleanSoal
      },
      false
    );
    hideLoading();
    showToast(editingUjianId ? "Perubahan ujian berhasil disimpan!" : cleanSoal.length + " soal berhasil disimpan ke Bank Soal!");
    batalEditUjian();
    await loadGuruDashboard("BANK");
  } catch (err) {
    hideLoading();
    showToast("Gagal menyimpan ujian: " + err.message, "error");
  }
}

function renderGuruBankSoal() {
  const box = document.getElementById("guruBankList");
  const summaryBox = document.getElementById("guruBankSummary");
  if (guruData.ujianList.length === 0) {
    summaryBox.innerHTML = "";
    box.innerHTML = `<p class="text-sm text-slate-500 col-span-full">Belum ada bank soal.</p>`;
    return;
  }

  const grouped = {};
  guruData.ujianList.forEach(u => {
    const m = String(u.Mapel || "Umum").trim() || "Umum";
    if (!grouped[m]) grouped[m] = [];
    grouped[m].push(u);
  });

  const mapelKeys = Object.keys(grouped).sort();
  summaryBox.innerHTML = mapelKeys
    .map(m => `<span class="px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">✓ ${m} (${grouped[m].length})</span>`)
    .join("");

  box.innerHTML = mapelKeys
    .map(mapel => {
      const items = grouped[mapel].sort((a, b) => Number(a.Kelas) - Number(b.Kelas));
      return `
        <div class="card-clean overflow-hidden flex flex-col">
          <div class="bg-slate-900 text-white px-4 py-3 flex items-center justify-between gap-2">
            <h4 class="font-bold text-sm flex items-center gap-2"><span>📚</span><span>${mapel}</span></h4>
            <span class="text-xs px-2.5 py-0.5 rounded-full bg-white/15 text-emerald-200 font-semibold shrink-0">${items.length} Paket</span>
          </div>
          <div class="p-3.5 space-y-3 flex-1 bg-slate-50/40">
            ${items
              .map(
                u => `
              <div class="p-3.5 rounded-xl bg-white border border-slate-200/80 space-y-2.5">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="text-[11px] font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-800">Kelas ${u.Kelas}</span>
                  <span class="text-[11px] font-bold px-2 py-0.5 rounded ${u.Jenis === "LATIHAN" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-700"}">${u.Jenis || "UJIAN"}</span>
                  <span class="text-[11px] font-bold px-2 py-0.5 rounded ${u.Status_Ujian === "AKTIF" ? "bg-emerald-700 text-white" : "bg-slate-200 text-slate-700"}">${u.Status_Ujian}</span>
                  ${!u.Is_Mine ? `<span class="text-[11px] bg-amber-100 text-amber-800 px-2 py-0.5 rounded">Dibagikan: ${u.Pembuat_NIP}</span>` : ""}
                </div>
                <div>
                  <h5 class="font-bold text-slate-900 text-sm">${u.Judul_Ujian}</h5>
                  <p class="text-xs text-slate-500 mt-0.5">${u.Soal_List.length} Soal • ${u.Durasi > 0 ? "⏱️ " + u.Durasi + " Menit" : "Tanpa Batas"}${u.Token ? " • Token: " + u.Token : ""}</p>
                </div>
                <div class="flex flex-wrap gap-1.5 pt-2 border-t border-slate-100">
                  ${
                    u.Is_Mine
                      ? `<button onclick="editUjian('${u.ID_Ujian}')" class="px-2.5 py-1.5 rounded-lg bg-amber-100 text-amber-900 text-xs font-semibold hover:bg-amber-200">✏️ Edit</button>
                         <button onclick="toggleUjian('${u.ID_Ujian}')" class="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold hover:bg-slate-50">${u.Status_Ujian === "AKTIF" ? "Jadikan Draft" : "Aktifkan"}</button>
                         <button onclick="hapusUjian('${u.ID_Ujian}')" class="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-semibold hover:bg-rose-100">Hapus</button>`
                      : `<button onclick="salinUjian('${u.ID_Ujian}')" class="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold">Salin ke Bank Saya</button>`
                  }
                </div>
              </div>`
              )
              .join("")}
          </div>
        </div>`;
    })
    .join("");
}

export async function toggleUjian(idUjian) {
  const u = guruData.ujianList.find(x => x.ID_Ujian === idUjian);
  if (!u) return;
  const next = u.Status_Ujian === "AKTIF" ? "DRAFT" : "AKTIF";
  showLoading("Mengubah status ujian...");
  try {
    await fsUpdateDoc("bank_soal", idUjian, { status_ujian: next });
    hideLoading();
    showToast("Status ujian diubah menjadi " + next);
    await loadGuruDashboard("BANK");
  } catch (err) {
    hideLoading();
    showToast("Gagal mengubah status: " + err.message, "error");
  }
}

export async function salinUjian(idUjian) {
  const user = getCurrentUser();
  showLoading("Menyalin bank soal...");
  try {
    const src = await fsGetDoc("bank_soal", idUjian);
    if (!src) {
      hideLoading();
      return showToast("Ujian tidak ditemukan.", "error");
    }
    const newId = "UJ" + Date.now();
    await fsSetDoc(
      "bank_soal",
      newId,
      {
        ...src,
        id_ujian: newId,
        judul_ujian: src.judul_ujian + " (Salinan)",
        pembuat_nip: String(user.nip),
        status_berbagi: "PRIBADI",
        status_ujian: "DRAFT",
        token: ""
      },
      false
    );
    hideLoading();
    showToast("Ujian berhasil disalin ke Bank Soal Anda (status: DRAFT).");
    await loadGuruDashboard("BANK");
  } catch (err) {
    hideLoading();
    showToast("Gagal menyalin ujian: " + err.message, "error");
  }
}

export function hapusUjian(idUjian) {
  askConfirm("Yakin ingin menghapus ujian ini secara permanen?", async () => {
    showLoading("Menghapus ujian...");
    try {
      await fsDeleteDoc("bank_soal", idUjian);
      hideLoading();
      showToast("Ujian berhasil dihapus.");
      await loadGuruDashboard("BANK");
    } catch (err) {
      hideLoading();
      showToast("Gagal menghapus ujian: " + err.message, "error");
    }
  });
}

export function openGuruMateriModal() {
  updateDropdownMapel("matKelas", "matMapel");
  document.getElementById("guruMateriModal").classList.remove("hidden");
}

export async function simpanMateriBaru() {
  const user = getCurrentUser();
  const kelas = document.getElementById("matKelas").value;
  const mapel = document.getElementById("matMapel").value;
  const urutan = Number(document.getElementById("matUrutan").value || 1);
  const tipe = document.getElementById("matTipe").value;
  const judul = document.getElementById("matJudul").value.trim();
  const isi = document.getElementById("matIsi").value.trim();
  const link = document.getElementById("matLink").value.trim();

  if (!kelas || !mapel || !judul) return showToast("Kelas, Mapel, dan Judul materi wajib diisi.", "error");

  showLoading("Menyimpan materi...");
  try {
    const id = "MAT" + Date.now();
    await fsSetDoc(
      "materi",
      id,
      {
        id_materi: id,
        kelas: String(kelas),
        mapel,
        urutan_bab: urutan,
        judul,
        tipe_konten: tipe,
        isi_teks: isi,
        link_media: link,
        pembuat_nip: String(user.nip)
      },
      false
    );
    document.getElementById("matJudul").value = "";
    document.getElementById("matIsi").value = "";
    document.getElementById("matLink").value = "";
    document.getElementById("guruMateriModal").classList.add("hidden");
    hideLoading();
    showToast("Materi berhasil disimpan.");
    await loadGuruDashboard("MATERI");
  } catch (err) {
    hideLoading();
    showToast("Gagal menyimpan materi: " + err.message, "error");
  }
}

export function renderGuruMateri() {
  if (!guruData) return;
  const kelasFilter = (document.getElementById("filterMatKelas")?.value || "").trim();
  const search = (document.getElementById("filterMatSearch")?.value || "").trim().toLowerCase();

  const filtered = guruData.materiList.filter(m => {
    const matchKelas = !kelasFilter || String(m.Kelas) === kelasFilter;
    const matchSearch =
      !search ||
      m.Judul.toLowerCase().includes(search) ||
      m.Mapel.toLowerCase().includes(search);
    return matchKelas && matchSearch;
  });

  document.getElementById("guruMateriList").innerHTML =
    filtered.length === 0
      ? `<p class="text-slate-400 text-center py-4">Tidak ada materi yang sesuai filter.</p>`
      : filtered
          .map(
            m => `
        <div class="p-3.5 rounded-xl border border-slate-200/90 bg-slate-50/40 flex flex-wrap justify-between items-center gap-2">
          <div>
            <div class="flex items-center gap-1.5 mb-0.5">
              <span class="text-[11px] font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">Kelas ${m.Kelas}</span>
              <span class="text-[11px] font-semibold text-slate-500">${m.Mapel} • Bab ${m.Urutan_Bab} (${m.Tipe_Konten})</span>
            </div>
            <p class="font-bold text-slate-900 text-sm">${m.Judul}</p>
          </div>
          <button onclick="hapusMateri('${m.ID_Materi}')" class="px-3 py-1.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-semibold hover:bg-rose-100">Hapus</button>
        </div>`
          )
          .join("");
}

export function hapusMateri(idMateri) {
  askConfirm("Hapus materi ini?", async () => {
    showLoading("Menghapus materi...");
    try {
      await fsDeleteDoc("materi", idMateri);
      hideLoading();
      showToast("Materi dihapus.");
      await loadGuruDashboard("MATERI");
    } catch (err) {
      hideLoading();
      showToast("Gagal menghapus materi: " + err.message, "error");
    }
  });
}

function renderGuruNilai() {
  document.getElementById("guruNilaiBody").innerHTML =
    guruData.nilaiList.length === 0
      ? `<tr><td colspan="7" class="p-4 text-center text-slate-400">Belum ada data nilai siswa.</td></tr>`
      : guruData.nilaiList
          .map(
            n => `
        <tr>
          <td class="p-3 font-semibold">${n.Nama}</td>
          <td class="p-3">${n.Kelas}</td>
          <td class="p-3">${n.Judul_Ujian}</td>
          <td class="p-3">${n.Skor_Otomatis}</td>
          <td class="p-3 font-bold text-emerald-700">${n.Skor_Akhir}</td>
          <td class="p-3 text-xs">${n.Status_Koreksi}${n.Izin_Ulang === "DIMINTA" ? `<span class="block mt-1 text-[11px] font-bold text-amber-700">Minta Izin Ulang</span>` : ""}${n.Izin_Ulang === "DISETUJUI" ? `<span class="block mt-1 text-[11px] font-bold text-emerald-700">✓ Diizinkan Ulang</span>` : ""}</td>
          <td class="p-3 flex flex-wrap gap-1.5">
            ${String(n.Status_Koreksi).includes("Menunggu") ? `<button onclick="bukaKoreksiModal('${n.Doc_ID}')" class="px-2.5 py-1 rounded-lg bg-amber-500 text-white text-xs font-semibold">Koreksi Esai</button>` : ""}
            ${n.Izin_Ulang === "DIMINTA" ? `<button onclick="setujuiUlang('${n.Doc_ID}')" class="px-2.5 py-1 rounded-lg bg-emerald-700 text-white text-xs font-semibold">✓ Izinkan Ulang</button>` : ""}
          </td>
        </tr>`
          )
          .join("");
}

export async function setujuiUlang(docId) {
  showLoading("Menyetujui izin ulang...");
  try {
    await fsUpdateDoc("nilai_ujian", docId, { izin_ulang: "DISETUJUI" });
    hideLoading();
    showToast("Izin mengulang ujian telah disetujui.");
    await loadGuruDashboard("NILAI");
  } catch (err) {
    hideLoading();
    showToast("Gagal menyetujui izin: " + err.message, "error");
  }
}

export function bukaKoreksiModal(docId) {
  const n = guruData.nilaiList.find(x => x.Doc_ID === docId);
  if (!n) return;
  activeKoreksiDocId = docId;
  document.getElementById("inputSkorEsai").value = n.Skor_Esai || "";
  document.getElementById("koreksiIsianBody").innerHTML = (n.Detail || [])
    .filter(d => d.tipe === "ISIAN")
    .map(
      d => `
      <div class="p-3 bg-slate-50 rounded-xl border">
        <p class="font-semibold text-xs text-slate-500">Soal #${d.no}: ${d.teks}</p>
        <p class="mt-1 text-slate-900"><b>Jawaban Siswa:</b> ${d.jawabanSiswa}</p>
      </div>`
    )
    .join("");
  document.getElementById("koreksiModal").classList.remove("hidden");
}

export async function simpanKoreksiEsai() {
  const n = guruData.nilaiList.find(x => x.Doc_ID === activeKoreksiDocId);
  if (!n) return;
  const skorEsai = Number(document.getElementById("inputSkorEsai").value || 0);
  const skorAuto = Number(n.Skor_Otomatis || 0);
  const skorAkhir = skorAuto > 0 ? Math.round((skorAuto + skorEsai) / 2) : skorEsai;

  showLoading("Menyimpan nilai esai...");
  try {
    await fsUpdateDoc("nilai_ujian", activeKoreksiDocId, {
      skor_esai: skorEsai,
      skor_akhir: skorAkhir,
      status_koreksi: "Selesai"
    });

    callGAS("syncNilaiSheet", {
      idRekap: n.ID_Rekap,
      waktu: n.Waktu,
      nisn: n.NISN,
      nama: n.Nama,
      kelas: n.Kelas,
      idUjian: n.ID_Ujian,
      judulUjian: n.Judul_Ujian,
      mapel: n.Mapel,
      skorOtomatis: skorAuto,
      skorEsai: skorEsai,
      skorAkhir: skorAkhir,
      statusKoreksi: "Selesai",
      izinUlang: n.Izin_Ulang,
      detail: n.Detail
    }).catch(() => {});

    document.getElementById("koreksiModal").classList.add("hidden");
    hideLoading();
    showToast("Nilai esai berhasil disimpan.");
    await loadGuruDashboard("NILAI");
  } catch (err) {
    hideLoading();
    showToast("Gagal menyimpan nilai: " + err.message, "error");
  }
}

function renderGuruChart(canvasId, instanceVarName) {
  if (!window.Chart || !guruData) return;
  const map = {};
  guruData.nilaiList.forEach(n => {
    if (!map[n.Mapel]) map[n.Mapel] = [];
    map[n.Mapel].push(Number(n.Skor_Akhir || 0));
  });
  const labels = Object.keys(map);
  const avgs = labels.map(l => Math.round(map[l].reduce((a, b) => a + b, 0) / map[l].length));
  const ctx = document.getElementById(canvasId).getContext("2d");
  if (window[instanceVarName]) window[instanceVarName].destroy();
  window[instanceVarName] = new window.Chart(ctx, {
    type: "bar",
    data: {
      labels: labels.length ? labels : ["Belum ada data"],
      datasets: [
        {
          label: "Rata-rata Nilai",
          data: avgs.length ? avgs : [0],
          backgroundColor: "#047857",
          borderRadius: 8
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: true, max: 100, grid: { color: "#f1f5f9" } },
        x: { grid: { display: false } }
      }
    }
  });
}

Object.assign(window, {
  switchGuruTab,
  loadGuruDashboard,
  updateDropdownMapel,
  openAIGeneratorModal,
  prosesGenerateSoalAI,
  handleScanLKS,
  tambahSoalManual,
  updateDraft,
  updateDraftOpsi,
  toggleDraftKunciMCMA,
  updateDraftPair,
  addDraftPair,
  updateDraftUrutan,
  addDraftUrutan,
  removeDraftUrutan,
  removeDraftSoal,
  ubahTipeDraft,
  terapkanBacaan,
  uploadMediaManual,
  openCropModal,
  closeCropModal,
  saveCroppedImage,
  editUjian,
  batalEditUjian,
  simpanSemuaSoal,
  toggleUjian,
  salinUjian,
  hapusUjian,
  openGuruMateriModal,
  simpanMateriBaru,
  renderGuruMateri,
  hapusMateri,
  setujuiUlang,
  bukaKoreksiModal,
  simpanKoreksiEsai
});
