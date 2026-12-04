import { fsGetDoc, fsSetDoc, fsUpdateDoc, fsGetAll, fsQuery } from "./firebase.js";
import {
  showLoading,
  hideLoading,
  showToast,
  askConfirm,
  showView,
  renderSkeletonCards,
  formatTextRTL,
  renderAvatarHTML
} from "./ui.js";
import { getCurrentUser, setCurrentUser } from "./auth.js";

let siswaData = null;
let activeMateriId = null;
let activeMateriMapel = null;
let leaderboardCache = [];
let activeUjianFilter = "SEMUA";

const SISWA_TAB_TITLES = {
  BERANDA: "Beranda Belajar",
  MATERI: "Katalog & Ruang Materi",
  UJIAN: "Ujian & Latihan Soal",
  PERINGKAT: "Papan Peringkat Siswa"
};

export function switchSiswaTab(tab) {
  ["BERANDA", "MATERI", "UJIAN", "PERINGKAT"].forEach(t => {
    const cap = t.charAt(0) + t.slice(1).toLowerCase();
    const panel = document.getElementById("siswaPanel" + cap);
    if (panel) panel.classList.toggle("hidden", t !== tab);

    const sideBtn = document.getElementById("sSide" + cap);
    if (sideBtn) {
      sideBtn.className =
        t === tab
          ? "w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold bg-emerald-700 text-white shadow-xs transition"
          : "w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-slate-600 hover:bg-emerald-50 hover:text-emerald-800 transition";
    }

    const botBtn = document.getElementById("sBot" + cap);
    if (botBtn) {
      botBtn.className =
        t === tab
          ? "flex-1 flex flex-col items-center justify-center py-1.5 text-emerald-700 font-bold"
          : "flex-1 flex flex-col items-center justify-center py-1.5 text-slate-400 hover:text-slate-600 font-medium";
    }
  });

  const titleEl = document.getElementById("siswaPageTitle");
  if (titleEl) titleEl.innerText = SISWA_TAB_TITLES[tab] || "Ruang Belajar";

  if (tab === "PERINGKAT") loadLeaderboard("siswaLeaderboardBody", "siswaPodiumBox");
  if (tab === "MATERI") tutupFocusMateri(false);
}

export async function loadSiswaDashboard(targetTab = "BERANDA") {
  const user = getCurrentUser();
  if (!user) return;
  if (window.resumeActiveCBT && (await window.resumeActiveCBT())) {
    return;
  }
  const avatarHtml = renderAvatarHTML(user.foto, user.nama);
  document.getElementById("siswaAvatarHeader").innerHTML = avatarHtml;
  document.getElementById("siswaNama").innerText = user.nama;
  document.getElementById("siswaKelas").innerText = "Kelas " + user.kelas + " MI";
  document.getElementById("siswaBintang").innerText = user.bintang || 0;

  document.getElementById("siswaAvatarHero").innerHTML = avatarHtml;
  document.getElementById("siswaNamaHero").innerText = "Assalamu'alaikum, " + user.nama;
  document.getElementById("siswaKelasHero").innerText = "Peserta Didik Kelas " + user.kelas + " Madrasah Ibtidaiyah";
  document.getElementById("siswaBintangHero").innerText = user.bintang || 0;

  showView("viewSiswa");

  const berandaMapel = document.getElementById("siswaBerandaMapelGrid");
  const katalogMapel = document.getElementById("siswaMateriMapelList");
  const uList = document.getElementById("siswaUjianList");

  if (!siswaData) {
    berandaMapel.innerHTML = renderSkeletonCards(3);
    katalogMapel.innerHTML = renderSkeletonCards(3);
    uList.innerHTML = renderSkeletonCards(2);
  }

  try {
    const kelasStr = String(user.kelas);
    const nisnStr = String(user.nisn);

    const [userDoc, mapelDocs, materiDocs, progresDocs, ujianDocs, nilaiDocs] = await Promise.all([
      fsGetDoc("users_siswa", nisnStr),
      fsQuery("master_mapel", [["kelas", "==", kelasStr]]),
      fsQuery("materi", [["kelas", "==", kelasStr]]),
      fsQuery("progres_materi", [["nisn", "==", nisnStr]]),
      fsQuery("bank_soal", [
        ["kelas", "==", kelasStr],
        ["status_ujian", "==", "AKTIF"]
      ]),
      fsQuery("nilai_ujian", [["nisn", "==", nisnStr]])
    ]);

    const bintang = userDoc ? Number(userDoc.total_bintang || 0) : user.bintang || 0;
    const foto = userDoc && userDoc.foto_url ? String(userDoc.foto_url) : user.foto || "";
    setCurrentUser({ ...user, bintang, foto });

    const updatedAvatar = renderAvatarHTML(foto, user.nama);
    document.getElementById("siswaAvatarHeader").innerHTML = updatedAvatar;
    document.getElementById("siswaBintang").innerText = bintang;
    document.getElementById("siswaAvatarHero").innerHTML = updatedAvatar;
    document.getElementById("siswaBintangHero").innerText = bintang;

    const mapelMaster = mapelDocs.map(m => m.nama_mapel);
    const materiSorted = [...materiDocs].sort((a, b) => Number(a.urutan_bab || 0) - Number(b.urutan_bab || 0));
    const selesaiIds = progresDocs.map(p => String(p.id_materi));

    const nilaiMap = {};
    nilaiDocs.forEach(n => {
      nilaiMap[n.id_ujian] = {
        Skor_Akhir: Number(n.skor_akhir || 0),
        Status_Koreksi: n.status_koreksi || "Selesai",
        Izin_Ulang: String(n.izin_ulang || "").toUpperCase()
      };
    });

    const ujianList = ujianDocs.map(u => ({
      ID_Ujian: u.id_ujian || u.id,
      Mapel: u.mapel,
      Judul_Ujian: u.judul_ujian,
      Jenis: String(u.jenis || "UJIAN").toUpperCase(),
      Durasi: Number(u.durasi || 0),
      Butuh_Token: Boolean(String(u.token || "").trim()),
      Jumlah_Soal: Array.isArray(u.soal_list) ? u.soal_list.length : 0,
      Sudah_Dikerjakan: Boolean(nilaiMap[u.id_ujian || u.id]),
      Hasil: nilaiMap[u.id_ujian || u.id] || null
    }));

    siswaData = {
      bintang,
      foto,
      mapelMaster,
      materi: materiSorted,
      selesaiIds,
      ujianList
    };

    const totalMateri = materiSorted.length;
    const totalDone = materiSorted.filter(m => selesaiIds.includes(String(m.id_materi || m.id))).length;
    const overallPct = totalMateri > 0 ? Math.round((totalDone / totalMateri) * 100) : 0;
    document.getElementById("siswaProgressText").innerText = `${totalDone} dari ${totalMateri} materi selesai (${overallPct}%)`;
    document.getElementById("siswaProgressBar").style.width = `${overallPct}%`;

    renderPriorityUjian(ujianList);
    renderMapelGrids(user, mapelMaster, materiSorted, selesaiIds);
    renderSiswaUjianList();
    switchSiswaTab(targetTab);
  } catch (err) {
    showToast("Gagal memuat ruang belajar: " + err.message, "error");
  }
}

function renderPriorityUjian(ujianList) {
  const box = document.getElementById("siswaPriorityUjian");
  const pending = ujianList.filter(u => !u.Sudah_Dikerjakan).slice(0, 2);
  if (pending.length === 0) {
    box.innerHTML = `
      <div class="card-clean p-5 flex items-center gap-4 bg-emerald-50/50 border-emerald-200/80">
        <div class="w-11 h-11 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center text-xl shrink-0">✓</div>
        <div>
          <h4 class="font-bold text-slate-900 text-sm">Semua Ujian Aktif Sudah Dikerjakan</h4>
          <p class="text-xs text-slate-600 mt-0.5">Kamu bisa mengulang latihan mandiri atau membaca ulang materi di tab Materi.</p>
        </div>
      </div>`;
    return;
  }

  box.innerHTML = pending
    .map(u => {
      const isLatihan = u.Jenis === "LATIHAN";
      return `
      <div class="card-clean p-4 sm:p-5 flex flex-col justify-between gap-4 border-l-4 ${isLatihan ? "border-l-amber-500" : "border-l-emerald-700"}">
        <div>
          <div class="flex items-center justify-between gap-2 mb-2">
            <span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full ${isLatihan ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}">${isLatihan ? "LATIHAN MANDIRI" : "UJIAN RESMI"}</span>
            <span class="text-xs font-semibold text-slate-500">${u.Mapel}</span>
          </div>
          <h4 class="font-bold text-slate-900 text-base leading-snug">${u.Judul_Ujian}</h4>
          <p class="text-xs text-slate-500 mt-1">${u.Jumlah_Soal} Soal • ${u.Durasi > 0 ? "⏱️ " + u.Durasi + " Menit" : "Tanpa Batas Waktu"}${u.Butuh_Token ? " • Pakai Token" : ""}</p>
        </div>
        <button onclick="mulaiUjian('${u.ID_Ujian}', ${u.Butuh_Token})" class="w-full py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold transition">Kerjakan Sekarang →</button>
      </div>`;
    })
    .join("");
}

function renderMapelGrids(user, mapelMaster, materiSorted, selesaiIds) {
  const allMapel = Array.from(new Set([...mapelMaster, ...materiSorted.map(m => m.mapel)]));
  const isSmallKid = Number(user.kelas) <= 2;

  const html =
    allMapel.length === 0
      ? `<p class="text-sm text-slate-500 col-span-full">Belum ada mata pelajaran.</p>`
      : allMapel
          .map(mapel => {
            const mats = materiSorted.filter(m => m.mapel === mapel);
            const done = mats.filter(m => selesaiIds.includes(String(m.id_materi || m.id))).length;
            const pct = mats.length > 0 ? Math.round((done / mats.length) * 100) : 0;
            const safeMapel = mapel.replace(/'/g, "\\'");
            return `
        <div onclick="bukaDaftarMateri('${safeMapel}', true)" class="siswa-card cursor-pointer card-clean p-4 hover:border-emerald-500 hover:shadow-sm transition flex flex-col justify-between gap-3">
          <div class="flex justify-between items-start gap-2">
            <div class="flex items-center gap-2.5">
              <div class="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center font-bold text-sm shrink-0">📘</div>
              <h4 class="font-bold text-slate-900 ${isSmallKid ? "text-base" : "text-sm"} leading-snug">${mapel}</h4>
            </div>
            <span class="text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full shrink-0">${pct}%</span>
          </div>
          <div>
            <div class="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div class="bg-emerald-600 h-full rounded-full transition-all duration-500" style="width:${pct}%"></div>
            </div>
            <p class="text-[11px] text-slate-500 mt-1.5">${done} dari ${mats.length} materi selesai</p>
          </div>
        </div>`;
          })
          .join("");

  document.getElementById("siswaBerandaMapelGrid").innerHTML = html;
  document.getElementById("siswaMateriMapelList").innerHTML = html;

  if (window.motionAnimate) {
    window.motionAnimate(".siswa-card", { opacity: [0, 1], y: [8, 0] }, { duration: 0.25 });
  }
}

export function filterUjianSiswa(mode) {
  activeUjianFilter = mode;
  ["SEMUA", "BELUM", "SELESAI"].forEach(m => {
    const cap = m.charAt(0) + m.slice(1).toLowerCase();
    const btn = document.getElementById("sUjianFilter" + cap);
    if (btn) {
      btn.className =
        m === mode
          ? "px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-emerald-700 text-white"
          : "px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-600 hover:bg-slate-50";
    }
  });
  renderSiswaUjianList();
}

function renderSiswaUjianList() {
  if (!siswaData) return;
  const uList = document.getElementById("siswaUjianList");
  let list = siswaData.ujianList || [];

  if (activeUjianFilter === "BELUM") list = list.filter(u => !u.Sudah_Dikerjakan);
  else if (activeUjianFilter === "SELESAI") list = list.filter(u => u.Sudah_Dikerjakan);

  if (list.length === 0) {
    uList.innerHTML = `<div class="card-clean p-6 text-center text-sm text-slate-500 col-span-full">Tidak ada ujian pada kategori ini.</div>`;
    return;
  }

  const groupedSiswa = {};
  list.forEach(u => {
    const rawMapel = String(u.Mapel || "Umum").trim() || "Umum";
    const normKey = rawMapel.toLowerCase();
    if (!groupedSiswa[normKey]) groupedSiswa[normKey] = { label: rawMapel, items: [] };
    groupedSiswa[normKey].items.push(u);
  });

  const mapelKeys = Object.keys(groupedSiswa).sort((a, b) =>
    groupedSiswa[a].label.localeCompare(groupedSiswa[b].label)
  );

  uList.innerHTML = mapelKeys
    .map(key => {
      const mapel = groupedSiswa[key].label;
      const items = groupedSiswa[key].items;
      const doneCount = items.filter(x => x.Sudah_Dikerjakan).length;
      return `
        <div class="card-clean overflow-hidden flex flex-col">
          <div class="bg-slate-900 text-white px-4 py-3 flex items-center justify-between gap-2">
            <h4 class="font-bold text-sm flex items-center gap-2"><span>📘</span><span>${mapel}</span></h4>
            <span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white/15 text-emerald-200 shrink-0">${doneCount}/${items.length} Selesai</span>
          </div>
          <div class="p-3.5 space-y-3 flex-1">
            ${items
              .map(u => {
                const isLatihan = u.Jenis === "LATIHAN";
                const izin = u.Hasil ? u.Hasil.Izin_Ulang : "";
                let actionBtn = "";
                if (!u.Sudah_Dikerjakan) {
                  actionBtn = `<button onclick="mulaiUjian('${u.ID_Ujian}', ${u.Butuh_Token})" class="px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold">Kerjakan</button>`;
                } else {
                  const skorBadge = `<div class="text-right"><span class="text-[10px] text-slate-500 block leading-none">Nilai</span><span class="font-extrabold text-base text-emerald-700">${u.Hasil.Skor_Akhir}</span></div>`;
                  const btnHasil = `<button onclick="lihatHasilUjian('${u.ID_Ujian}')" class="px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-semibold">📊 Hasil</button>`;
                  if (isLatihan) {
                    actionBtn = `<div class="flex flex-wrap items-center justify-end gap-2">${skorBadge}${btnHasil}<button onclick="mulaiUjian('${u.ID_Ujian}', ${u.Butuh_Token})" class="px-3 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-semibold">🔄 Ulang</button></div>`;
                  } else if (izin === "DISETUJUI") {
                    actionBtn = `<div class="flex flex-wrap items-center justify-end gap-2">${skorBadge}${btnHasil}<button onclick="mulaiUjian('${u.ID_Ujian}', ${u.Butuh_Token})" class="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold">🔄 Ulang</button></div>`;
                  } else if (izin === "DIMINTA") {
                    actionBtn = `<div class="flex flex-wrap items-center justify-end gap-2">${skorBadge}${btnHasil}<span class="px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-500 text-[11px] font-semibold">⏳ Menunggu Izin</span></div>`;
                  } else {
                    actionBtn = `<div class="flex flex-wrap items-center justify-end gap-2">${skorBadge}${btnHasil}<button onclick="mintaIzinUlang('${u.ID_Ujian}')" class="px-3 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold">🙋 Minta Ulang</button></div>`;
                  }
                }
                return `
                <div class="p-3.5 rounded-xl border ${u.Sudah_Dikerjakan ? "border-emerald-200 bg-emerald-50/30" : "border-slate-200 bg-slate-50/50"} flex flex-wrap items-center justify-between gap-3">
                  <div class="min-w-0">
                    <div class="flex items-center gap-1.5">
                      <span class="text-[10px] font-bold px-2 py-0.5 rounded ${isLatihan ? "bg-amber-100 text-amber-800" : "bg-slate-200 text-slate-700"}">${isLatihan ? "LATIHAN" : "UJIAN"}</span>
                      ${u.Sudah_Dikerjakan ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">✓ Selesai</span>` : ""}
                    </div>
                    <h5 class="font-bold text-slate-900 text-sm mt-1">${u.Judul_Ujian}</h5>
                    <p class="text-[11px] text-slate-500">${u.Jumlah_Soal} Soal ${u.Durasi > 0 ? "• ⏱️ " + u.Durasi + " Menit" : "• Tanpa Batas Waktu"} ${u.Butuh_Token ? "• Token" : ""}</p>
                  </div>
                  ${actionBtn}
                </div>`;
              })
              .join("")}
          </div>
        </div>`;
    })
    .join("");
}

export function mintaIzinUlang(idUjian) {
  const user = getCurrentUser();
  askConfirm("Kirim permintaan izin ke Guru untuk mengulang ujian ini?", async () => {
    showLoading("Mengirim permintaan izin...");
    try {
      await fsUpdateDoc("nilai_ujian", `${user.nisn}_${idUjian}`, { izin_ulang: "DIMINTA" });
      hideLoading();
      showToast("Permintaan izin ulang berhasil dikirim ke Guru.");
      await loadSiswaDashboard("UJIAN");
    } catch (err) {
      hideLoading();
      showToast("Gagal mengirim permintaan: " + err.message, "error");
    }
  });
}

export function bukaDaftarMateri(mapel, moveTab = false) {
  if (!siswaData) return;
  if (moveTab) switchSiswaTab("MATERI");

  activeMateriMapel = mapel;
  const mats = siswaData.materi.filter(m => m.mapel === mapel);
  document.getElementById("materiBoxTitle").innerText = "Materi: " + mapel;
  document.getElementById("siswaMateriMapelList").classList.add("hidden");
  document.getElementById("siswaMateriBox").classList.remove("hidden");
  document.getElementById("siswaBacaBox").classList.add("hidden");

  document.getElementById("siswaMateriList").innerHTML =
    mats.length === 0
      ? `<p class="text-sm text-slate-500">Belum ada materi untuk mapel ini.</p>`
      : mats
          .map(m => {
            const idMat = String(m.id_materi || m.id);
            const isDone = siswaData.selesaiIds.includes(idMat);
            return `
          <div onclick="bacaMateri('${idMat}')" class="cursor-pointer flex items-center justify-between p-3.5 rounded-xl border ${isDone ? "border-emerald-200 bg-emerald-50/40" : "border-slate-200 hover:bg-slate-50"} transition">
            <div class="flex items-center gap-3">
              <span class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${isDone ? "bg-emerald-600 text-white" : "bg-slate-200 text-slate-700"}">${isDone ? "✓" : m.urutan_bab}</span>
              <div>
                <p class="font-semibold text-slate-900 text-sm">${m.judul}</p>
                <p class="text-xs text-slate-500">Tipe: ${m.tipe_konten}</p>
              </div>
            </div>
            <span class="text-xs font-semibold text-emerald-700 shrink-0">Baca →</span>
          </div>`;
          })
          .join("");
}

export function tutupFocusMateri(keepListOpen = false) {
  document.getElementById("siswaBacaBox").classList.add("hidden");
  if (keepListOpen && activeMateriMapel) {
    document.getElementById("siswaMateriBox").classList.remove("hidden");
    document.getElementById("siswaMateriMapelList").classList.add("hidden");
  } else {
    document.getElementById("siswaMateriBox").classList.add("hidden");
    document.getElementById("siswaMateriMapelList").classList.remove("hidden");
  }
}

export function bacaMateri(idMateri) {
  if (!siswaData) return;
  const m = siswaData.materi.find(x => String(x.id_materi || x.id) === String(idMateri));
  if (!m) return;
  const idMat = String(m.id_materi || m.id);
  activeMateriId = idMat;
  activeMateriMapel = m.mapel;
  document.getElementById("bacaMapel").innerText = m.mapel;
  document.getElementById("bacaJudul").innerText = m.judul;
  document.getElementById("bacaKonten").innerHTML = formatTextRTL(m.isi_teks);

  let mediaHtml = "";
  if (m.link_media) {
    if (m.tipe_konten === "VIDEO_YT") {
      const ytId = m.link_media.includes("v=")
        ? m.link_media.split("v=")[1].split("&")[0]
        : m.link_media.split("/").pop();
      mediaHtml = `<iframe class="w-full h-64 sm:h-80 rounded-xl" src="https://www.youtube.com/embed/${ytId}" allowfullscreen></iframe>`;
    } else {
      mediaHtml = `<a href="${m.link_media}" target="_blank" class="inline-block px-4 py-2.5 rounded-xl bg-slate-100 text-sm font-semibold text-emerald-700 underline">Buka Lampiran PDF / Media</a>`;
    }
  }
  document.getElementById("bacaMedia").innerHTML = mediaHtml;

  const isDone = siswaData.selesaiIds.includes(idMat);
  const btn = document.getElementById("btnTandaiSelesai");
  btn.disabled = isDone;
  btn.innerText = isDone ? "✓ Materi Sudah Diselesaikan" : "✓ Tandai Sudah Selesai (+5 Bintang)";
  btn.className = isDone
    ? "w-full sm:w-auto px-6 py-3 rounded-xl bg-slate-200 text-slate-500 font-semibold text-sm cursor-not-allowed"
    : "w-full sm:w-auto px-6 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-sm";

  // Focus Mode: sembunyikan daftar mapel & bab agar layar lega
  document.getElementById("siswaMateriMapelList").classList.add("hidden");
  document.getElementById("siswaMateriBox").classList.add("hidden");
  document.getElementById("siswaBacaBox").classList.remove("hidden");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

export async function tandaiMateriSelesai() {
  const user = getCurrentUser();
  if (!user || !activeMateriId) return;
  if (siswaData && siswaData.selesaiIds.includes(activeMateriId)) {
    return showToast("Materi ini sudah pernah diselesaikan.");
  }

  const btn = document.getElementById("btnTandaiSelesai");
  btn.disabled = true;
  btn.innerText = "✓ Materi Sudah Diselesaikan";
  btn.className = "w-full sm:w-auto px-6 py-3 rounded-xl bg-slate-200 text-slate-500 font-semibold text-sm cursor-not-allowed";

  const oldStars = Number(document.getElementById("siswaBintang").innerText || 0);
  const newStars = oldStars + 5;
  document.getElementById("siswaBintang").innerText = newStars;
  document.getElementById("siswaBintangHero").innerText = newStars;

  try {
    await Promise.all([
      fsSetDoc("progres_materi", `${user.nisn}_${activeMateriId}`, {
        nisn: String(user.nisn),
        id_materi: activeMateriId,
        mapel: activeMateriMapel || "",
        waktu_selesai: new Date().toISOString()
      }),
      fsUpdateDoc("users_siswa", String(user.nisn), { total_bintang: newStars })
    ]);
    showToast("+5 Bintang diraih!");
    await loadSiswaDashboard("MATERI");
    bukaDaftarMateri(activeMateriMapel, false);
  } catch (err) {
    showToast("Gagal menyimpan progres: " + err.message, "error");
  }
}

export async function loadLeaderboard(tbodyId, podiumId = null) {
  const tbody = document.getElementById(tbodyId);
  const podiumBox = podiumId ? document.getElementById(podiumId) : null;
  if (podiumBox) podiumBox.innerHTML = "";
  tbody.innerHTML = `<tr><td colspan="6" class="p-4 text-center text-slate-400 animate-pulse">Memuat peringkat siswa...</td></tr>`;

  try {
    const nilaiDocs = await fsGetAll("nilai_ujian");
    const map = {};
    nilaiDocs.forEach(n => {
      const key = String(n.nisn);
      if (!map[key]) {
        map[key] = {
          nisn: key,
          nama: n.nama,
          kelas: n.kelas,
          jumlahLatihan: 0,
          totalNilai: 0,
          riwayat: []
        };
      }
      map[key].jumlahLatihan += 1;
      map[key].totalNilai += Number(n.skor_akhir || 0);
      map[key].riwayat.push({
        mapel: n.mapel,
        judul: n.judul_ujian,
        waktu: n.waktu,
        status: n.status_koreksi,
        skor: Number(n.skor_akhir || 0)
      });
    });

    leaderboardCache = Object.values(map).sort((a, b) => b.totalNilai - a.totalNilai);

    if (podiumBox && leaderboardCache.length > 0) {
      const medals = ["🥇 Juara 1", "🥈 Juara 2", "🥉 Juara 3"];
      const borders = ["border-amber-400 bg-amber-50/50", "border-slate-300 bg-slate-50/70", "border-orange-300 bg-orange-50/40"];
      podiumBox.innerHTML = leaderboardCache
        .slice(0, 3)
        .map(
          (item, i) => `
          <div onclick="bukaDetailLeaderboard('${item.nisn}')" class="cursor-pointer card-clean p-4 border-2 ${borders[i]} flex items-center justify-between gap-3 hover:shadow-sm transition">
            <div>
              <span class="text-xs font-extrabold ${i === 0 ? "text-amber-700" : "text-slate-600"}">${medals[i]}</span>
              <p class="font-bold text-slate-900 text-sm mt-0.5">${item.nama}</p>
              <p class="text-xs text-slate-500">Kelas ${item.kelas} • ${item.jumlahLatihan}x latihan</p>
            </div>
            <div class="text-right">
              <span class="text-[10px] text-slate-500 block">Total</span>
              <span class="text-xl font-extrabold text-emerald-700">${item.totalNilai}</span>
            </div>
          </div>`
        )
        .join("");
    }

    tbody.innerHTML =
      leaderboardCache.length === 0
        ? `<tr><td colspan="6" class="p-4 text-center text-slate-500">Belum ada siswa yang menyelesaikan ujian/latihan.</td></tr>`
        : leaderboardCache
            .map(
              (item, idx) => `
          <tr>
            <td class="p-3 font-bold ${idx < 3 ? "text-amber-600" : "text-slate-600"}">#${idx + 1}</td>
            <td class="p-3 font-semibold text-slate-900">${item.nama}</td>
            <td class="p-3">Kelas ${item.kelas}</td>
            <td class="p-3">${item.jumlahLatihan}x</td>
            <td class="p-3 font-bold text-emerald-700">${item.totalNilai}</td>
            <td class="p-3"><button onclick="bukaDetailLeaderboard('${item.nisn}')" class="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold">Detail</button></td>
          </tr>`
            )
            .join("");
  } catch (err) {
    showToast("Gagal memuat peringkat: " + err.message, "error");
  }
}

export function bukaDetailLeaderboard(nisn) {
  const item = leaderboardCache.find(x => String(x.nisn) === String(nisn));
  if (!item) return;
  document.getElementById("detailModalTitle").innerText = "Riwayat Latihan: " + item.nama;
  document.getElementById("detailModalBody").innerHTML = item.riwayat
    .map(
      r => `
    <div class="p-3 rounded-xl border border-slate-200 flex justify-between items-center">
      <div>
        <span class="text-xs font-semibold text-emerald-700">${r.mapel}</span>
        <p class="font-bold text-slate-900">${r.judul}</p>
        <p class="text-xs text-slate-400">${r.waktu} • ${r.status}</p>
      </div>
      <span class="text-lg font-extrabold text-slate-900">${r.skor}</span>
    </div>`
    )
    .join("");
  document.getElementById("detailModal").classList.remove("hidden");
}

Object.assign(window, {
  switchSiswaTab,
  loadSiswaDashboard,
  filterUjianSiswa,
  mintaIzinUlang,
  bukaDaftarMateri,
  tutupFocusMateri,
  bacaMateri,
  tandaiMateriSelesai,
  loadLeaderboard,
  bukaDetailLeaderboard
});
