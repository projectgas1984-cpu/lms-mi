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

export function switchSiswaTab(tab) {
  const isB = tab === "BELAJAR";
  document.getElementById("siswaPanelBelajar").classList.toggle("hidden", !isB);
  document.getElementById("siswaPanelPeringkat").classList.toggle("hidden", isB);
  document.getElementById("sTabBelajar").className = isB
    ? "py-2.5 font-semibold border-b-2 border-emerald-700 text-emerald-800"
    : "py-2.5 font-semibold border-b-2 border-transparent text-slate-500";
  document.getElementById("sTabPeringkat").className = !isB
    ? "py-2.5 font-semibold border-b-2 border-emerald-700 text-emerald-800"
    : "py-2.5 font-semibold border-b-2 border-transparent text-slate-500";
  if (!isB) loadLeaderboard("siswaLeaderboardBody");
}

export async function loadSiswaDashboard() {
  const user = getCurrentUser();
  if (!user) return;

  document.getElementById("siswaAvatarHeader").innerHTML = renderAvatarHTML(user.foto, user.nama);
  document.getElementById("siswaNama").innerText = user.nama;
  document.getElementById("siswaKelas").innerText = "Kelas " + user.kelas + " MI";
  document.getElementById("siswaBintang").innerText = user.bintang || 0;
  showView("viewSiswa");

  const grid = document.getElementById("siswaMapelGrid");
  const uList = document.getElementById("siswaUjianList");
  if (!siswaData) {
    grid.innerHTML = renderSkeletonCards(3);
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

    document.getElementById("siswaAvatarHeader").innerHTML = renderAvatarHTML(foto, user.nama);
    document.getElementById("siswaBintang").innerText = bintang;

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

    const allMapel = Array.from(new Set([...mapelMaster, ...materiSorted.map(m => m.mapel)]));
    const isSmallKid = Number(user.kelas) <= 2;

    grid.innerHTML =
      allMapel.length === 0
        ? `<p class="text-sm text-slate-500">Belum ada mata pelajaran.</p>`
        : allMapel
            .map(mapel => {
              const mats = materiSorted.filter(m => m.mapel === mapel);
              const done = mats.filter(m => selesaiIds.includes(String(m.id_materi || m.id))).length;
              const pct = mats.length > 0 ? Math.round((done / mats.length) * 100) : 0;
              return `
          <div onclick="bukaDaftarMateri('${mapel.replace(/'/g, "\\'")}')" class="siswa-card cursor-pointer bg-white border border-emerald-100 rounded-2xl p-4 hover:border-emerald-500 hover:shadow-sm transition">
            <div class="flex justify-between items-center mb-2">
              <h4 class="font-bold text-slate-900 ${isSmallKid ? "text-lg" : "text-base"}">${mapel}</h4>
              <span class="text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">${pct}%</span>
            </div>
            <div class="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
              <div class="bg-emerald-600 h-full rounded-full transition-all duration-500" style="width:${pct}%"></div>
            </div>
            <p class="text-xs text-slate-500 mt-2">${done} dari ${mats.length} materi selesai</p>
          </div>`;
            })
            .join("");

    if (window.motionAnimate) {
      window.motionAnimate(".siswa-card", { opacity: [0, 1], y: [10, 0] }, { duration: 0.3 });
    }

    if (ujianList.length === 0) {
      uList.innerHTML = `<p class="text-sm text-slate-500 col-span-full">Belum ada ujian aktif untuk kelas ini.</p>`;
    } else {
      const groupedSiswa = {};
      ujianList.forEach(u => {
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
            <div class="bg-white border border-emerald-100 rounded-2xl overflow-hidden shadow-xs flex flex-col">
              <div class="bg-emerald-800 text-white px-4 py-3 flex items-center justify-between gap-2">
                <h4 class="font-bold text-sm sm:text-base flex items-center gap-2"><span>📘</span><span>${mapel}</span></h4>
                <span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white/15 text-emerald-50 shrink-0">${doneCount}/${items.length} Selesai</span>
              </div>
              <div class="p-3.5 space-y-3 flex-1">
                ${items
                  .map(u => {
                    const isLatihan = u.Jenis === "LATIHAN";
                    const izin = u.Hasil ? u.Hasil.Izin_Ulang : "";
                    let actionBtn = "";
                    if (!u.Sudah_Dikerjakan) {
                      actionBtn = `<button onclick="mulaiUjian('${u.ID_Ujian}', ${u.Butuh_Token})" class="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold">Kerjakan</button>`;
                    } else {
                      const skorBadge = `<div class="text-right"><span class="text-[10px] text-slate-500 block leading-none">Nilai</span><span class="font-extrabold text-base text-emerald-700">${u.Hasil.Skor_Akhir}</span></div>`;
                      const btnHasil = `<button onclick="lihatHasilUjian('${u.ID_Ujian}')" class="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-semibold">📊 Lihat Hasil</button>`;
                      if (isLatihan) {
                        actionBtn = `<div class="flex flex-wrap items-center justify-end gap-2">${skorBadge}${btnHasil}<button onclick="mulaiUjian('${u.ID_Ujian}', ${u.Butuh_Token})" class="px-3 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-semibold">🔄 Ulang</button></div>`;
                      } else if (izin === "DISETUJUI") {
                        actionBtn = `<div class="flex flex-wrap items-center justify-end gap-2">${skorBadge}${btnHasil}<button onclick="mulaiUjian('${u.ID_Ujian}', ${u.Butuh_Token})" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold">🔄 Ulang (Diizinkan)</button></div>`;
                      } else if (izin === "DIMINTA") {
                        actionBtn = `<div class="flex flex-wrap items-center justify-end gap-2">${skorBadge}${btnHasil}<span class="px-2.5 py-1 rounded-xl bg-slate-100 text-slate-500 text-[11px] font-semibold">⏳ Menunggu Izin</span></div>`;
                      } else {
                        actionBtn = `<div class="flex flex-wrap items-center justify-end gap-2">${skorBadge}${btnHasil}<button onclick="mintaIzinUlang('${u.ID_Ujian}')" class="px-3 py-1.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold">🙋 Minta Ulang</button></div>`;
                      }
                    }
                    return `
                    <div class="p-3 rounded-xl border ${u.Sudah_Dikerjakan ? "border-emerald-200 bg-emerald-50/30" : "border-slate-200 bg-slate-50/40"} flex flex-wrap items-center justify-between gap-3">
                      <div class="min-w-0">
                        <div class="flex items-center gap-1.5">
                          <span class="text-[10px] font-bold px-2 py-0.5 rounded ${isLatihan ? "bg-amber-100 text-amber-800" : "bg-slate-200 text-slate-700"}">${isLatihan ? "LATIHAN" : "UJIAN"}</span>
                          ${u.Sudah_Dikerjakan ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">✓ Selesai</span>` : ""}
                        </div>
                        <h5 class="font-bold text-slate-900 text-sm mt-1">${u.Judul_Ujian}</h5>
                        <p class="text-[11px] text-slate-500">${u.Jumlah_Soal} Soal ${u.Durasi > 0 ? "• ⏱️ " + u.Durasi + " Menit" : "• Tanpa Batas Waktu"} ${u.Butuh_Token ? "• Pakai Token" : ""}</p>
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
  } catch (err) {
    showToast("Gagal memuat ruang belajar: " + err.message, "error");
  }
}

export function mintaIzinUlang(idUjian) {
  const user = getCurrentUser();
  askConfirm("Kirim permintaan izin ke Guru untuk mengulang ujian ini?", async () => {
    showLoading("Mengirim permintaan izin...");
    try {
      await fsUpdateDoc("nilai_ujian", `${user.nisn}_${idUjian}`, { izin_ulang: "DIMINTA" });
      hideLoading();
      showToast("Permintaan izin ulang berhasil dikirim ke Guru.");
      await loadSiswaDashboard();
    } catch (err) {
      hideLoading();
      showToast("Gagal mengirim permintaan: " + err.message, "error");
    }
  });
}

export function bukaDaftarMateri(mapel) {
  if (!siswaData) return;
  const mats = siswaData.materi.filter(m => m.mapel === mapel);
  document.getElementById("materiBoxTitle").innerText = "Materi: " + mapel;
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
          <div onclick="bacaMateri('${idMat}')" class="cursor-pointer flex items-center justify-between p-3 rounded-xl border ${isDone ? "border-emerald-200 bg-emerald-50/40" : "border-slate-200 hover:bg-slate-50"}">
            <div class="flex items-center gap-3">
              <span class="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${isDone ? "bg-emerald-600 text-white" : "bg-slate-200 text-slate-600"}">${isDone ? "✓" : m.urutan_bab}</span>
              <div>
                <p class="font-semibold text-slate-800 text-sm">${m.judul}</p>
                <p class="text-xs text-slate-500">Tipe: ${m.tipe_konten}</p>
              </div>
            </div>
            <span class="text-xs font-semibold text-emerald-700">Buka →</span>
          </div>`;
          })
          .join("");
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
      mediaHtml = `<iframe class="w-full h-64 rounded-xl" src="https://www.youtube.com/embed/${ytId}" allowfullscreen></iframe>`;
    } else {
      mediaHtml = `<a href="${m.link_media}" target="_blank" class="inline-block px-4 py-2 rounded-lg bg-slate-100 text-sm font-semibold text-emerald-700 underline">Buka Lampiran PDF / Media</a>`;
    }
  }
  document.getElementById("bacaMedia").innerHTML = mediaHtml;

  const isDone = siswaData.selesaiIds.includes(idMat);
  const btn = document.getElementById("btnTandaiSelesai");
  btn.disabled = isDone;
  btn.innerText = isDone ? "✓ Materi Sudah Diselesaikan" : "✓ Tandai Sudah Selesai (+5 Bintang)";
  btn.className = isDone
    ? "px-6 py-3 rounded-xl bg-slate-200 text-slate-500 font-semibold text-sm cursor-not-allowed"
    : "px-6 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-sm";
  document.getElementById("siswaBacaBox").classList.remove("hidden");
}

export async function tandaiMateriSelesai() {
  const user = getCurrentUser();
  if (!user || !activeMateriId) return;
  if (siswaData && siswaData.selesaiIds.includes(activeMateriId)) {
    return showToast("Materi ini sudah pernah diselesaikan.");
  }

  // Optimistic UI Update
  const btn = document.getElementById("btnTandaiSelesai");
  btn.disabled = true;
  btn.innerText = "✓ Materi Sudah Diselesaikan";
  btn.className = "px-6 py-3 rounded-xl bg-slate-200 text-slate-500 font-semibold text-sm cursor-not-allowed";

  const oldStars = Number(document.getElementById("siswaBintang").innerText || 0);
  const newStars = oldStars + 5;
  if (window.anime) {
    window.anime({
      targets: { val: oldStars },
      val: newStars,
      round: 1,
      duration: 700,
      update: anim => (document.getElementById("siswaBintang").innerText = anim.animations[0].currentValue)
    });
  } else {
    document.getElementById("siswaBintang").innerText = newStars;
  }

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
    await loadSiswaDashboard();
    bukaDaftarMateri(activeMateriMapel);
  } catch (err) {
    showToast("Gagal menyimpan progres: " + err.message, "error");
  }
}

export async function loadLeaderboard(tbodyId) {
  const tbody = document.getElementById(tbodyId);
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
            <td class="p-3"><button onclick="bukaDetailLeaderboard('${item.nisn}')" class="px-3 py-1 rounded-lg bg-slate-900 text-white text-xs font-semibold">Detail</button></td>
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
  mintaIzinUlang,
  bukaDaftarMateri,
  bacaMateri,
  tandaiMateriSelesai,
  loadLeaderboard,
  bukaDetailLeaderboard
});
