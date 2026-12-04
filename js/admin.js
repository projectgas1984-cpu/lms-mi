import { fsGetDoc, fsSetDoc, fsUpdateDoc, fsDeleteDoc, fsGetAll, fsBatchSet } from "./firebase.js";
import { callGAS } from "./api.js";
import {
  showLoading,
  hideLoading,
  showToast,
  askConfirm,
  askPrompt,
  showView,
  renderAvatarHTML,
  previewLabelFoto,
  compressImageFile
} from "./ui.js";

let adminCacheData = null;
let adminEditCtx = null;
let activeAdminTab = "BERANDA";

const ADMIN_TAB_TITLES = {
  BERANDA: "Ringkasan Sistem",
  SISWA: "Direktori Peserta Didik",
  GURU: "Direktori Guru & Operator",
  MAPEL: "Master Mata Pelajaran",
  MAINT: "Pengaturan & Sinkronisasi"
};

export function switchAdminTab(tab) {
  activeAdminTab = tab;
  ["BERANDA", "SISWA", "GURU", "MAPEL", "MAINT","LIVE"].forEach(t => {
    const cap = t.charAt(0) + t.slice(1).toLowerCase();
    const panel = document.getElementById("adminPanel" + cap);
    if (panel) panel.classList.toggle("hidden", t !== tab);

    const sideBtn = document.getElementById("aSide" + cap);
    if (sideBtn) {
      sideBtn.className =
        t === tab
          ? "w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold bg-slate-900 text-white shadow-xs transition"
          : "w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition";
    }

    const botBtn = document.getElementById("aBot" + cap);
    if (botBtn) {
      botBtn.className =
        t === tab
          ? "flex-1 flex flex-col items-center justify-center py-1.5 text-slate-900 font-bold"
          : "flex-1 flex flex-col items-center justify-center py-1.5 text-slate-400 hover:text-slate-600 font-medium";
    }
  });

  const titleEl = document.getElementById("adminPageTitle");
  if (titleEl) titleEl.innerText = ADMIN_TAB_TITLES[tab] || "Panel Admin";
  if (tab === "LIVE" && window.startAdminLiveMonitor) window.startAdminLiveMonitor();
  else if (window.stopAdminLiveMonitor) window.stopAdminLiveMonitor();
}

export async function loadAdminDashboard(targetTab = "BERANDA") {
  showLoading("Memuat pusat kendali admin...");
  try {
    const [siswaDocs, guruDocs, mapelDocs, sysDoc] = await Promise.all([
      fsGetAll("users_siswa"),
      fsGetAll("users_guru"),
      fsGetAll("master_mapel"),
      fsGetDoc("pengaturan_sistem", "status")
    ]);
    hideLoading();

    const siswa = siswaDocs.map(s => ({
      NISN: String(s.nisn || s.id),
      Nama: s.nama || "",
      Kelas: String(s.kelas || ""),
      PIN: String(s.pin || ""),
      Total_Bintang: Number(s.total_bintang || 0),
      Status: String(s.status || "AKTIF").toUpperCase(),
      Foto_URL: s.foto_url || ""
    }));

    const guru = guruDocs.map(g => ({
      NIP_Username: String(g.nip || g.id),
      Nama_Guru: g.nama || "",
      Password_Hash: String(g.password || ""),
      Mapel_Ampu: g.mapel_ampu || "Umum",
      Role: String(g.role || "GURU").toUpperCase(),
      Status: String(g.status || "AKTIF").toUpperCase()
    }));

    const mapel = mapelDocs.map(m => ({
      ID_Mapel: String(m.id_mapel || m.id),
      Kelas: String(m.kelas || ""),
      Nama_Mapel: m.nama_mapel || ""
    }));

    const system = {
      maintenance: sysDoc ? Boolean(sysDoc.maintenance_mode) : false,
      pesan: sysDoc && sysDoc.maintenance_pesan ? sysDoc.maintenance_pesan : "Sistem sedang dalam pemeliharaan berkala."
    };

    adminCacheData = { siswa, guru, mapel, system };
    showView("viewAdmin");

    document.getElementById("kpiAdmSiswa").innerText = siswa.length;
    document.getElementById("kpiAdmSiswaLock").innerText =
      siswa.filter(s => s.Status === "TERKUNCI").length + " akun terkunci";
    document.getElementById("kpiAdmGuru").innerText = guru.length;
    document.getElementById("kpiAdmMapel").innerText = mapel.length;

    const isMaint = system.maintenance;
    const maintEl = document.getElementById("kpiAdmMaint");
    const badgeEl = document.getElementById("admHeroStatusBadge");
    maintEl.innerText = isMaint ? "AKTIF" : "NONAKTIF";
    maintEl.className = "text-2xl font-extrabold mt-2 " + (isMaint ? "text-rose-600" : "text-emerald-700");
    badgeEl.innerText = isMaint ? "● MODE MAINTENANCE" : "● SISTEM ONLINE";
    badgeEl.className = isMaint
      ? "px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-400/30"
      : "px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30";

    if (window.Chart) {
      const kelasCounts = [1, 2, 3, 4, 5, 6].map(k => siswa.filter(s => String(s.Kelas) === String(k)).length);
      const ctxAdm = document.getElementById("adminKelasChart").getContext("2d");
      if (window.adminKelasChartInstance) window.adminKelasChartInstance.destroy();
      window.adminKelasChartInstance = new window.Chart(ctxAdm, {
        type: "bar",
        data: {
          labels: ["Kelas 1", "Kelas 2", "Kelas 3", "Kelas 4", "Kelas 5", "Kelas 6"],
          datasets: [{ label: "Jumlah Siswa", data: kelasCounts, backgroundColor: "#0f172a", borderRadius: 8 }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            y: { beginAtZero: true, ticks: { stepSize: 1 }, grid: { color: "#f1f5f9" } },
            x: { grid: { display: false } }
          }
        }
      });
    }

    renderAdminSiswaTable();
    renderAdminGuruTable();

    document.getElementById("admMapelList").innerHTML = [1, 2, 3, 4, 5, 6]
      .map(k => {
        const items = mapel.filter(m => String(m.Kelas) === String(k));
        return `
        <div class="card-clean overflow-hidden flex flex-col">
          <div class="bg-slate-900 text-white px-4 py-3 flex items-center justify-between">
            <h4 class="font-bold text-sm">Kelas ${k}</h4>
            <span class="text-xs px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-semibold">${items.length} Mapel</span>
          </div>
          <div class="p-3 space-y-2 flex-1">
            ${
              items.length === 0
                ? `<p class="text-xs text-slate-400 italic py-2 text-center">Belum ada mata pelajaran</p>`
                : items
                    .map(
                      m => `
                <div class="p-2 rounded-xl bg-slate-50 border border-slate-100 flex justify-between items-center gap-2">
                  <span class="font-medium text-slate-800 text-xs sm:text-sm">${m.Nama_Mapel}</span>
                  <div class="flex gap-2 shrink-0">
                    <button onclick="bukaEditMapel('${m.ID_Mapel}')" class="text-xs text-emerald-700 font-semibold hover:underline">Edit</button>
                    <button onclick="adminHapusMapel('${m.ID_Mapel}')" class="text-xs text-rose-600 font-semibold hover:underline">Hapus</button>
                  </div>
                </div>`
                    )
                    .join("")
            }
          </div>
        </div>`;
      })
      .join("");

    document.getElementById("admMaintToggle").checked = system.maintenance;
    document.getElementById("admMaintPesan").value = system.pesan;
    switchAdminTab(targetTab);
  } catch (err) {
    hideLoading();
    showToast("Gagal memuat data admin: " + err.message, "error");
  }
}

export function renderAdminSiswaTable() {
  if (!adminCacheData) return;
  const search = (document.getElementById("admSearchSiswa")?.value || "").trim().toLowerCase();
  const kelasFilter = (document.getElementById("admFilterKelasSiswa")?.value || "").trim();

  const filtered = adminCacheData.siswa.filter(s => {
    const matchKelas = !kelasFilter || String(s.Kelas) === kelasFilter;
    const matchSearch =
      !search ||
      s.Nama.toLowerCase().includes(search) ||
      String(s.NISN).toLowerCase().includes(search);
    return matchKelas && matchSearch;
  });

  document.getElementById("admSiswaBody").innerHTML =
    filtered.length === 0
      ? `<tr><td colspan="6" class="p-5 text-center text-slate-400">Tidak ada siswa yang sesuai pencarian.</td></tr>`
      : filtered
          .map(
            s => `
      <tr>
        <td class="p-3"><div class="w-9 h-9 rounded-full bg-emerald-100 text-emerald-800 overflow-hidden flex items-center justify-center font-bold text-xs">${renderAvatarHTML(s.Foto_URL, s.Nama)}</div></td>
        <td class="p-3">${s.NISN}</td>
        <td class="p-3 font-semibold">${s.Nama}</td>
        <td class="p-3">Kelas ${s.Kelas}</td>
        <td class="p-3"><span class="text-xs font-bold px-2 py-0.5 rounded ${s.Status === "AKTIF" ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}">${s.Status}</span></td>
        <td class="p-3 flex flex-wrap gap-1.5">
          <button onclick="bukaEditSiswa('${s.NISN}')" class="px-2.5 py-1 rounded bg-emerald-50 text-emerald-800 text-xs font-semibold">✏️ Edit</button>
          <button onclick="adminResetPin('${s.NISN}')" class="px-2.5 py-1 rounded bg-slate-100 text-xs font-semibold">Reset PIN</button>
          <button onclick="adminToggleSiswa('${s.NISN}')" class="px-2.5 py-1 rounded bg-amber-100 text-xs font-semibold">Kunci/Buka</button>
        </td>
      </tr>`
          )
          .join("");
}

export function renderAdminGuruTable() {
  if (!adminCacheData) return;
  const search = (document.getElementById("admSearchGuru")?.value || "").trim().toLowerCase();

  const filtered = adminCacheData.guru.filter(
    g =>
      !search ||
      g.Nama_Guru.toLowerCase().includes(search) ||
      String(g.NIP_Username).toLowerCase().includes(search)
  );

  document.getElementById("admGuruBody").innerHTML =
    filtered.length === 0
      ? `<tr><td colspan="5" class="p-5 text-center text-slate-400">Tidak ada akun guru yang sesuai pencarian.</td></tr>`
      : filtered
          .map(
            g => `
      <tr>
        <td class="p-3">${g.NIP_Username}</td>
        <td class="p-3 font-semibold">${g.Nama_Guru}</td>
        <td class="p-3">${g.Role}</td>
        <td class="p-3"><span class="text-xs font-bold px-2 py-0.5 rounded ${g.Status === "AKTIF" ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}">${g.Status}</span></td>
        <td class="p-3 flex flex-wrap gap-1.5">
          <button onclick="bukaEditGuru('${g.NIP_Username}')" class="px-2.5 py-1 rounded bg-emerald-50 text-emerald-800 text-xs font-semibold">✏️ Edit</button>
          <button onclick="adminResetPass('${g.NIP_Username}')" class="px-2.5 py-1 rounded bg-slate-100 text-xs font-semibold">Reset Pass</button>
          <button onclick="adminToggleGuru('${g.NIP_Username}')" class="px-2.5 py-1 rounded bg-amber-100 text-xs font-semibold">Kunci/Buka</button>
        </td>
      </tr>`
          )
          .join("");
}

export function bukaEditSiswa(nisn) {
  const s = adminCacheData.siswa.find(x => String(x.NISN) === String(nisn));
  if (!s) return;
  adminEditCtx = { type: "SISWA", id: nisn, existingFoto: s.Foto_URL || "" };
  document.getElementById("admEditTitle").innerText = "Edit Data Siswa (NISN: " + nisn + ")";
  document.getElementById("admEditFields").innerHTML = `
    <div class="flex items-center gap-3 pb-2">
      <div class="w-12 h-12 rounded-full bg-emerald-100 text-emerald-800 overflow-hidden flex items-center justify-center font-bold">${renderAvatarHTML(s.Foto_URL, s.Nama)}</div>
      <label class="cursor-pointer px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-50">
        <span id="edFotoLbl">📷 Ganti Foto Siswa</span>
        <input id="edFotoFile" type="file" accept="image/*" class="hidden" onchange="previewLabelFoto(this, 'edFotoLbl')" />
      </label>
    </div>
    <div><label class="text-xs font-semibold">Nama Lengkap</label><input id="edNama" value="${s.Nama}" class="w-full px-3 py-2 rounded-xl border mt-1" /></div>
    <div><label class="text-xs font-semibold">Kelas</label><select id="edKelas" class="w-full px-3 py-2 rounded-xl border mt-1">${[1, 2, 3, 4, 5, 6].map(k => `<option value="${k}" ${String(s.Kelas) === String(k) ? "selected" : ""}>Kelas ${k}</option>`).join("")}</select></div>
    <div><label class="text-xs font-semibold">PIN</label><input id="edPin" value="${s.PIN}" class="w-full px-3 py-2 rounded-xl border mt-1" /></div>`;
  document.getElementById("adminEditModal").classList.remove("hidden");
}

export function bukaEditGuru(nip) {
  const g = adminCacheData.guru.find(x => String(x.NIP_Username) === String(nip));
  if (!g) return;
  adminEditCtx = { type: "GURU", id: nip };
  document.getElementById("admEditTitle").innerText = "Edit Data Guru (" + nip + ")";
  document.getElementById("admEditFields").innerHTML = `
    <div><label class="text-xs font-semibold">Nama Guru</label><input id="edNamaGuru" value="${g.Nama_Guru}" class="w-full px-3 py-2 rounded-xl border mt-1" /></div>
    <div><label class="text-xs font-semibold">Mapel Ampu</label><input id="edMapelGuru" value="${g.Mapel_Ampu || ""}" class="w-full px-3 py-2 rounded-xl border mt-1" /></div>
    <div><label class="text-xs font-semibold">Role</label><select id="edRoleGuru" class="w-full px-3 py-2 rounded-xl border mt-1"><option value="GURU" ${g.Role === "GURU" ? "selected" : ""}>GURU</option><option value="ADMIN" ${g.Role === "ADMIN" ? "selected" : ""}>ADMIN</option></select></div>`;
  document.getElementById("adminEditModal").classList.remove("hidden");
}

export function bukaEditMapel(idMapel) {
  const m = adminCacheData.mapel.find(x => String(x.ID_Mapel) === String(idMapel));
  if (!m) return;
  adminEditCtx = { type: "MAPEL", id: idMapel };
  document.getElementById("admEditTitle").innerText = "Edit Mata Pelajaran";
  document.getElementById("admEditFields").innerHTML = `
    <div><label class="text-xs font-semibold">Kelas</label><select id="edMapelKelas" class="w-full px-3 py-2 rounded-xl border mt-1">${[1, 2, 3, 4, 5, 6].map(k => `<option value="${k}" ${String(m.Kelas) === String(k) ? "selected" : ""}>Kelas ${k}</option>`).join("")}</select></div>
    <div><label class="text-xs font-semibold">Nama Mata Pelajaran</label><input id="edMapelNama" value="${m.Nama_Mapel}" class="w-full px-3 py-2 rounded-xl border mt-1" /></div>`;
  document.getElementById("adminEditModal").classList.remove("hidden");
}

export async function simpanEditAdmin() {
  showLoading("Menyimpan perubahan...");
  try {
    if (adminEditCtx.type === "SISWA") {
      const nama = document.getElementById("edNama").value.trim();
      const kelas = document.getElementById("edKelas").value;
      const pin = document.getElementById("edPin").value.trim();
      if (!nama || !kelas || !pin) {
        hideLoading();
        return showToast("Nama, Kelas, dan PIN wajib diisi.", "error");
      }
      let fotoUrl = adminEditCtx.existingFoto;
      const fileEl = document.getElementById("edFotoFile");
      if (fileEl && fileEl.files[0]) {
        const up = await callGAS("uploadMedia", {
          base64: await compressImageFile(fileEl.files[0], 400, 0.8),
          mimeType: "image/jpeg",
          fileName: "siswa_" + adminEditCtx.id + ".jpg"
        });
        if (up.status === "success") fotoUrl = up.url;
        else showToast(up.message, "error");
      }
      await fsUpdateDoc("users_siswa", adminEditCtx.id, { nama, kelas: String(kelas), pin, foto_url: fotoUrl });
    } else if (adminEditCtx.type === "GURU") {
      const nama = document.getElementById("edNamaGuru").value.trim();
      if (!nama) {
        hideLoading();
        return showToast("Nama guru wajib diisi.", "error");
      }
      await fsUpdateDoc("users_guru", adminEditCtx.id, {
        nama,
        mapel_ampu: document.getElementById("edMapelGuru").value.trim() || "Umum",
        role: document.getElementById("edRoleGuru").value.toUpperCase()
      });
    } else if (adminEditCtx.type === "MAPEL") {
      const kelas = document.getElementById("edMapelKelas").value;
      const namaMapel = document.getElementById("edMapelNama").value.trim();
      if (!kelas || !namaMapel) {
        hideLoading();
        return showToast("Kelas dan Nama Mapel wajib diisi.", "error");
      }
      await fsUpdateDoc("master_mapel", adminEditCtx.id, { kelas: String(kelas), nama_mapel: namaMapel });
    }

    hideLoading();
    document.getElementById("adminEditModal").classList.add("hidden");
    showToast("Perubahan berhasil disimpan.");
    await loadAdminDashboard(adminEditCtx.type);
  } catch (err) {
    hideLoading();
    showToast("Gagal menyimpan perubahan: " + err.message, "error");
  }
}

export async function adminTambahSiswa() {
  const nisn = document.getElementById("admNisn").value.trim();
  const nama = document.getElementById("admNamaSiswa").value.trim();
  const kelas = document.getElementById("admKelasSiswa").value;
  const pin = document.getElementById("admPinSiswa").value.trim();
  if (!nisn || !nama || !kelas || !pin) return showToast("Semua kolom siswa wajib diisi.", "error");

  showLoading("Menyimpan siswa...");
  try {
    const existing = await fsGetDoc("users_siswa", nisn);
    if (existing) {
      hideLoading();
      return showToast("NISN sudah terdaftar, gunakan nomor lain.", "error");
    }

    let fotoUrl = "";
    const fileEl = document.getElementById("admFotoSiswa");
    if (fileEl && fileEl.files[0]) {
      const up = await callGAS("uploadMedia", {
        base64: await compressImageFile(fileEl.files[0], 400, 0.8),
        mimeType: "image/jpeg",
        fileName: "siswa_" + Date.now() + ".jpg"
      });
      if (up.status === "success") fotoUrl = up.url;
    }

    await fsSetDoc(
      "users_siswa",
      nisn,
      {
        nisn,
        nama,
        kelas: String(kelas),
        pin,
        total_bintang: 0,
        status: "AKTIF",
        foto_url: fotoUrl
      },
      false
    );

    document.getElementById("admNisn").value = "";
    document.getElementById("admNamaSiswa").value = "";
    document.getElementById("admFotoSiswa").value = "";
    document.getElementById("admFotoLabel").innerText = "📷 Foto (Opsional)";
    document.getElementById("admAddSiswaModal").classList.add("hidden");
    hideLoading();
    showToast("Siswa berhasil ditambahkan.");
    await loadAdminDashboard("SISWA");
  } catch (err) {
    hideLoading();
    showToast("Gagal menambah siswa: " + err.message, "error");
  }
}

export async function adminResetPin(nisn) {
  const pinBaru = await askPrompt({
    title: "Reset PIN Siswa",
    label: "Masukkan PIN baru untuk NISN " + nisn + ":",
    defaultValue: "1234"
  });
  if (!pinBaru) return;
  showLoading("Mereset PIN...");
  try {
    await fsUpdateDoc("users_siswa", nisn, { pin: pinBaru.trim(), status: "AKTIF" });
    hideLoading();
    showToast("PIN berhasil direset dan akun diaktifkan.");
    await loadAdminDashboard("SISWA");
  } catch (err) {
    hideLoading();
    showToast("Gagal reset PIN: " + err.message, "error");
  }
}

export async function adminToggleSiswa(nisn) {
  const s = adminCacheData.siswa.find(x => String(x.NISN) === String(nisn));
  if (!s) return;
  const next = s.Status === "AKTIF" ? "TERKUNCI" : "AKTIF";
  await fsUpdateDoc("users_siswa", nisn, { status: next });
  showToast("Status siswa diubah menjadi " + next);
  await loadAdminDashboard("SISWA");
}

export async function adminTambahGuru() {
  const nip = document.getElementById("admNip").value.trim();
  const nama = document.getElementById("admNamaGuru").value.trim();
  const password = document.getElementById("admPassGuru").value.trim();
  const role = document.getElementById("admRoleGuru").value;
  if (!nip || !nama || !password) return showToast("Username, Nama, dan Password wajib diisi.", "error");

  showLoading("Menyimpan guru...");
  try {
    const existing = await fsGetDoc("users_guru", nip);
    if (existing) {
      hideLoading();
      return showToast("Username sudah terdaftar.", "error");
    }
    await fsSetDoc(
      "users_guru",
      nip,
      {
        nip,
        nama,
        password,
        mapel_ampu: "Umum",
        role: role.toUpperCase(),
        status: "AKTIF"
      },
      false
    );
    document.getElementById("admNip").value = "";
    document.getElementById("admNamaGuru").value = "";
    document.getElementById("admAddGuruModal").classList.add("hidden");
    hideLoading();
    showToast("Akun guru berhasil ditambahkan.");
    await loadAdminDashboard("GURU");
  } catch (err) {
    hideLoading();
    showToast("Gagal menambah guru: " + err.message, "error");
  }
}

export async function adminResetPass(nip) {
  const passBaru = await askPrompt({
    title: "Reset Password Guru",
    label: "Masukkan Password baru untuk " + nip + ":",
    defaultValue: "guru123"
  });
  if (!passBaru) return;
  showLoading("Mereset password...");
  try {
    await fsUpdateDoc("users_guru", nip, { password: passBaru.trim(), status: "AKTIF" });
    hideLoading();
    showToast("Password guru direset dan akun diaktifkan.");
    await loadAdminDashboard("GURU");
  } catch (err) {
    hideLoading();
    showToast("Gagal reset password: " + err.message, "error");
  }
}

export async function adminToggleGuru(nip) {
  const g = adminCacheData.guru.find(x => String(x.NIP_Username) === String(nip));
  if (!g) return;
  const next = g.Status === "AKTIF" ? "TERKUNCI" : "AKTIF";
  await fsUpdateDoc("users_guru", nip, { status: next });
  showToast("Status guru diubah menjadi " + next);
  await loadAdminDashboard("GURU");
}

export async function adminTambahMapel() {
  const kelas = document.getElementById("admMapelKelas").value;
  const namaMapel = document.getElementById("admMapelNama").value.trim();
  if (!kelas || !namaMapel) return showToast("Kelas dan Nama Mapel wajib diisi.", "error");

  const dup = (adminCacheData.mapel || []).find(
    m => String(m.Kelas) === String(kelas) && m.Nama_Mapel.toLowerCase() === namaMapel.toLowerCase()
  );
  if (dup) return showToast("Mata pelajaran sudah ada di kelas tersebut.", "error");

  const id = "M" + Date.now();
  await fsSetDoc("master_mapel", id, { id_mapel: id, kelas: String(kelas), nama_mapel: namaMapel }, false);
  document.getElementById("admMapelNama").value = "";
  showToast("Mata pelajaran ditambahkan.");
  await loadAdminDashboard("MAPEL");
}

export function adminHapusMapel(idMapel) {
  askConfirm("Hapus mata pelajaran ini?", async () => {
    await fsDeleteDoc("master_mapel", idMapel);
    showToast("Mata pelajaran dihapus.");
    await loadAdminDashboard("MAPEL");
  });
}

export async function adminPresetMapel() {
  showLoading("Menambahkan mapel standar MI...");
  const mapelDasar = [
    "Al-Qur'an Hadis",
    "Akidah Akhlak",
    "Fikih",
    "Bahasa Arab",
    "Bahasa Indonesia",
    "Matematika",
    "Pendidikan Pancasila",
    "PJOK",
    "Seni Budaya",
    "Bahasa Inggris"
  ];
  const mapelAtas = ["SKI", "IPAS"];
  const existing = adminCacheData ? adminCacheData.mapel : [];
  const batchItems = [];

  for (let k = 1; k <= 6; k++) {
    const list = k >= 3 ? [...mapelDasar, ...mapelAtas] : mapelDasar;
    list.forEach(nama => {
      const dup = existing.find(
        m => String(m.Kelas) === String(k) && m.Nama_Mapel.toLowerCase() === nama.toLowerCase()
      );
      if (!dup) {
        const id = "M" + Date.now() + "_" + k + "_" + batchItems.length;
        batchItems.push({
          col: "master_mapel",
          id,
          data: { id_mapel: id, kelas: String(k), nama_mapel: nama }
        });
      }
    });
  }

  try {
    if (batchItems.length > 0) await fsBatchSet(batchItems);
    hideLoading();
    showToast(batchItems.length + " mata pelajaran standar MI (KMA 450/2024) ditambahkan.");
    await loadAdminDashboard("MAPEL");
  } catch (err) {
    hideLoading();
    showToast("Gagal menambahkan mapel: " + err.message, "error");
  }
}

export async function adminSimpanMaint() {
  showLoading("Menyimpan pengaturan...");
  try {
    await fsSetDoc(
      "pengaturan_sistem",
      "status",
      {
        maintenance_mode: document.getElementById("admMaintToggle").checked,
        maintenance_pesan: document.getElementById("admMaintPesan").value
      },
      true
    );
    hideLoading();
    showToast("Pengaturan maintenance disimpan.");
    await loadAdminDashboard("MAINT");
  } catch (err) {
    hideLoading();
    showToast("Gagal menyimpan pengaturan: " + err.message, "error");
  }
}

export function adminMigrasiDariSheets() {
  askConfirm(
    "Salin seluruh data (Siswa, Guru, Mapel, Materi, Bank Soal, dan Nilai) dari Google Sheets ke Firestore sekarang?",
    async () => {
      showLoading("Mengambil data dari Google Sheets (mohon tunggu)...");
      try {
        const res = await callGAS("exportAllForMigration");
        if (res.status !== "success") {
          hideLoading();
          return showToast(res.message || "Gagal mengekspor data Sheets.", "error");
        }

        const d = res.data;
        const batchItems = [];

        batchItems.push({
          col: "pengaturan_sistem",
          id: "status",
          data: d.pengaturan
        });

        (d.siswa || []).forEach(s => batchItems.push({ col: "users_siswa", id: s.nisn, data: s }));
        (d.guru || []).forEach(g => batchItems.push({ col: "users_guru", id: g.nip, data: g }));
        (d.mapel || []).forEach(m => batchItems.push({ col: "master_mapel", id: m.id_mapel, data: m }));
        (d.materi || []).forEach(m => batchItems.push({ col: "materi", id: m.id_materi, data: m }));
        (d.progres || []).forEach(p =>
          batchItems.push({ col: "progres_materi", id: `${p.nisn}_${p.id_materi}`, data: p })
        );
        (d.bank_soal || []).forEach(u => batchItems.push({ col: "bank_soal", id: u.id_ujian, data: u }));
        (d.nilai || []).forEach(n =>
          batchItems.push({ col: "nilai_ujian", id: `${n.nisn}_${n.id_ujian}`, data: n })
        );

        showLoading(`Menyimpan ${batchItems.length} dokumen ke Firestore...`);
        await fsBatchSet(batchItems);
        hideLoading();
        showToast(`Migrasi berhasil! ${batchItems.length} data tersimpan di Firestore.`);
        await loadAdminDashboard(activeAdminTab);
      } catch (err) {
        hideLoading();
        showToast("Gagal migrasi: " + err.message, "error");
      }
    }
  );
}

Object.assign(window, {
  switchAdminTab,
  loadAdminDashboard,
  renderAdminSiswaTable,
  renderAdminGuruTable,
  bukaEditSiswa,
  bukaEditGuru,
  bukaEditMapel,
  simpanEditAdmin,
  adminTambahSiswa,
  adminResetPin,
  adminToggleSiswa,
  adminTambahGuru,
  adminResetPass,
  adminToggleGuru,
  adminTambahMapel,
  adminHapusMapel,
  adminPresetMapel,
  adminSimpanMaint,
  adminMigrasiDariSheets,
  previewLabelFoto
});
