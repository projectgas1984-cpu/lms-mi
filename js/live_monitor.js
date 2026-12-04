import { fsListenQuery, fsUpdateDoc, fsGetDoc } from "./firebase.js";
import { callGAS } from "./api.js";
import { showToast, askConfirm, askPrompt } from "./ui.js";

let unsubGuruLive = null;
let unsubAdminLive = null;
let adminPingInterval = null;
let liveSessionsCache = [];
let adminLogHistory = [];

function getStatusVisual(s) {
  const now = Date.now();
  const lastBeat = s.last_heartbeat ? new Date(s.last_heartbeat).getTime() : 0;
  const isStale = lastBeat > 0 && now - lastBeat > 90000;

  if (s.status === "SELESAI") {
    return {
      key: "SELESAI",
      label: "Selesai",
      bg: "bg-amber-50 border-amber-400",
      screen: "#f59e0b",
      badge: "bg-amber-100 text-amber-800",
      pulse: ""
    };
  }
  if (s.status === "OFFLINE" || isStale) {
    return {
      key: "OFFLINE",
      label: "Terputus",
      bg: "bg-slate-100 border-slate-300 opacity-70",
      screen: "#94a3b8",
      badge: "bg-slate-200 text-slate-600",
      pulse: ""
    };
  }
  if (Number(s.pindah_tab_count || 0) > 0) {
    return {
      key: "CURANG",
      label: `Keluar Tab ${s.pindah_tab_count}x`,
      bg: "bg-rose-50 border-rose-500 ring-2 ring-rose-400/50",
      screen: "#ef4444",
      badge: "bg-rose-100 text-rose-700 font-bold",
      pulse: "animate-pulse"
    };
  }
  if (Number(s.ragu_count || 0) > 0) {
    return {
      key: "RAGU",
      label: `Ragu (${s.ragu_count})`,
      bg: "bg-amber-50/70 border-amber-300",
      screen: "#eab308",
      badge: "bg-amber-100 text-amber-800",
      pulse: ""
    };
  }
  return {
    key: "MENGERJAKAN",
    label: "Mengerjakan",
    bg: "bg-emerald-50/60 border-emerald-400",
    screen: "#10b981",
    badge: "bg-emerald-100 text-emerald-800",
    pulse: ""
  };
}

function renderMejaSiswaSVG(vis) {
  return `
  <svg viewBox="0 0 100 80" class="w-20 h-16 mx-auto drop-shadow-xs">
    <!-- Kepala & Badan Siswa -->
    <circle cx="50" cy="20" r="10" fill="${vis.key === "OFFLINE" ? "#cbd5e1" : "#fde68a"}" stroke="#334155" stroke-width="2"/>
    <path d="M35 42 C35 32, 65 32, 65 42 Z" fill="${vis.key === "SELESAI" ? "#047857" : "#0f172a"}"/>
    <!-- Meja Belajar -->
    <rect x="12" y="42" width="76" height="10" rx="3" fill="#b45309" stroke="#78350f" stroke-width="1.5"/>
    <rect x="18" y="52" width="6" height="22" fill="#78350f"/>
    <rect x="76" y="52" width="6" height="22" fill="#78350f"/>
    <!-- Monitor Komputer Mini -->
    <rect x="34" y="26" width="32" height="18" rx="2" fill="#1e293b" stroke="#0f172a" stroke-width="1.5"/>
    <rect x="37" y="29" width="26" height="12" rx="1" fill="${vis.screen}" class="${vis.pulse}"/>
    ${
      vis.key === "CURANG"
        ? `<text x="50" y="38" text-anchor="middle" font-size="9" fill="#ffffff" font-weight="bold">!</text>`
        : vis.key === "SELESAI"
        ? `<text x="50" y="38" text-anchor="middle" font-size="9" fill="#ffffff" font-weight="bold">✓</text>`
        : ""
    }
  </svg>`;
}

export function startGuruLiveMonitor() {
  const container = document.getElementById("guruLiveGrid");
  if (!container) return;

  if (unsubGuruLive) unsubGuruLive();
  unsubGuruLive = fsListenQuery(
    "sesi_ujian_live",
    [],
    rows => {
      liveSessionsCache = rows;
      renderGuruLiveClassroom();
    },
    err => {
      showToast("Gagal memuat live monitoring: " + err.message, "error");
    }
  );
}

export function stopGuruLiveMonitor() {
  if (unsubGuruLive) {
    unsubGuruLive();
    unsubGuruLive = null;
  }
}

export function renderGuruLiveClassroom() {
  const container = document.getElementById("guruLiveGrid");
  const filterKelas = document.getElementById("liveFilterKelas")?.value || "";
  if (!container) return;

  const list = liveSessionsCache.filter(s => !filterKelas || String(s.kelas) === filterKelas);

  const countAktif = list.filter(s => s.status === "MENGERJAKAN").length;
  const countSelesai = list.filter(s => s.status === "SELESAI").length;
  const countCurang = list.filter(s => Number(s.pindah_tab_count || 0) > 0 && s.status !== "SELESAI").length;

  const statEl = document.getElementById("liveBoardStats");
  if (statEl) {
    statEl.innerHTML = `
      <span class="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-200 text-xs font-semibold">🟢 Aktif: ${countAktif}</span>
      <span class="px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-200 text-xs font-semibold">🏆 Selesai: ${countSelesai}</span>
      <span class="px-2.5 py-1 rounded-lg bg-rose-500/20 text-rose-200 text-xs font-semibold">⚠️ Pindah Tab: ${countCurang}</span>`;
  }

  if (list.length === 0) {
    container.innerHTML = `
      <div class="col-span-full py-12 text-center text-slate-400">
        <p class="text-3xl mb-2">🏫</p>
        <p class="text-sm font-medium">Belum ada siswa yang sedang mengerjakan ujian saat ini.</p>
      </div>`;
    return;
  }

  container.innerHTML = list
    .map(s => {
      const vis = getStatusVisual(s);
      return `
      <div onclick="bukaInspeksiSiswa('${s.id}')" class="cursor-pointer rounded-2xl border-2 p-3 text-center transition hover:shadow-md ${vis.bg}">
        ${renderMejaSiswaSVG(vis)}
        <p class="font-bold text-slate-900 text-xs truncate mt-1">${s.nama}</p>
        <p class="text-[10px] text-slate-500 truncate">Kls ${s.kelas} • Soal ${s.soal_aktif || 1}/${s.total_soal || 0}</p>
        <span class="inline-block mt-1.5 px-2 py-0.5 rounded-full text-[10px] ${vis.badge}">${vis.label}</span>
      </div>`;
    })
    .join("");
}

export function bukaInspeksiSiswa(docId) {
  const s = liveSessionsCache.find(x => x.id === docId);
  if (!s) return;
  const vis = getStatusVisual(s);

  document.getElementById("detailModalTitle").innerText = `Inspeksi Meja: ${s.nama}`;
  document.getElementById("detailModalBody").innerHTML = `
    <div class="space-y-3 text-sm">
      <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
        <p><b>NISN:</b> ${s.nisn} • <b>Kelas:</b> ${s.kelas}</p>
        <p><b>Ujian:</b> ${s.judul_ujian || s.id_ujian}</p>
        <p><b>Progres:</b> ${s.terjawab || 0} terjawab dari ${s.total_soal || 0} soal (Sedang di No. ${s.soal_aktif || 1})</p>
        <p><b>Status:</b> <span class="px-2 py-0.5 rounded text-xs font-bold ${vis.badge}">${vis.label}</span></p>
        <p><b>Pelanggaran Pindah Tab:</b> <span class="font-bold text-rose-600">${s.pindah_tab_count || 0} kali</span></p>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
        <button onclick="kirimPerintahSiswa('${s.id}', 'TEGUR')" class="py-2.5 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs">📢 Kirim Teguran</button>
        <button onclick="kirimPerintahSiswa('${s.id}', 'PAKSA_SELESAI')" class="py-2.5 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs">⛔ Paksa Selesai Ujian</button>
      </div>
    </div>`;
  document.getElementById("detailModal").classList.remove("hidden");
}

export async function kirimPerintahSiswa(docId, tipe) {
  if (tipe === "TEGUR") {
    const pesan = await askPrompt({
      title: "Kirim Teguran ke Layar Siswa",
      label: "Pesan peringatan:",
      defaultValue: "Harap fokus mengerjakan ujian dan jangan membuka tab lain!"
    });
    if (!pesan) return;
    await fsUpdateDoc("sesi_ujian_live", docId, {
      perintah: "TEGUR",
      pesan_perintah: pesan,
      perintah_id: "CMD_" + Date.now()
    });
    document.getElementById("detailModal").classList.add("hidden");
    showToast("Teguran dikirim ke layar siswa.");
  } else if (tipe === "PAKSA_SELESAI") {
    askConfirm("Yakin ingin memaksa ujian siswa ini selesai dan mengirim jawabannya sekarang?", async () => {
      await fsUpdateDoc("sesi_ujian_live", docId, {
        perintah: "PAKSA_SELESAI",
        perintah_id: "CMD_" + Date.now()
      });
      document.getElementById("detailModal").classList.add("hidden");
      showToast("Perintah paksa selesai dikirim.");
    });
  }
}

/* ================= RUANG SERVER & JARINGAN IT 2D (ADMIN) ================= */

export function startAdminLiveMonitor() {
  if (unsubAdminLive) unsubAdminLive();
  unsubAdminLive = fsListenQuery("sesi_ujian_live", [], rows => {
    const aktif = rows.filter(r => r.status === "MENGERJAKAN").length;
    const curang = rows.filter(r => Number(r.pindah_tab_count || 0) > 0).length;

    const cAktif = document.getElementById("itCountAktif");
    const cCurang = document.getElementById("itCountCurang");
    if (cAktif) cAktif.innerText = aktif;
    if (cCurang) cCurang.innerText = curang;

    const timeStr = new Date().toLocaleTimeString("id-ID");
    adminLogHistory.unshift(`[${timeStr}] Sinkronisasi sesi live: ${aktif} peserta aktif, ${curang} peringatan tab.`);
    adminLogHistory = adminLogHistory.slice(0, 8);
    const logEl = document.getElementById("itLiveLogTicker");
    if (logEl) {
      logEl.innerHTML = adminLogHistory.map(l => `<p class="truncate text-emerald-300 font-mono text-[11px]">${l}</p>`).join("");
    }
  });

  tesPingJaringanIT();
  if (adminPingInterval) clearInterval(adminPingInterval);
  adminPingInterval = setInterval(tesPingJaringanIT, 15000);
}

export function stopAdminLiveMonitor() {
  if (unsubAdminLive) {
    unsubAdminLive();
    unsubAdminLive = null;
  }
  if (adminPingInterval) {
    clearInterval(adminPingInterval);
    adminPingInterval = null;
  }
}

export async function tesPingJaringanIT() {
  const fsEl = document.getElementById("itPingFirestore");
  const gasEl = document.getElementById("itPingGAS");
  if (!fsEl || !gasEl) return;

  const t0 = performance.now();
  try {
    await fsGetDoc("pengaturan_sistem", "status");
    const ms = Math.round(performance.now() - t0);
    fsEl.innerText = `${ms} ms`;
    fsEl.className = ms < 350 ? "text-xl font-extrabold text-emerald-400" : "text-xl font-extrabold text-amber-400";
  } catch {
    fsEl.innerText = "ERR";
    fsEl.className = "text-xl font-extrabold text-rose-400";
  }

  const t1 = performance.now();
  try {
    await callGAS("ping");
    const msGas = Math.round(performance.now() - t1);
    gasEl.innerText = `${msGas} ms`;
    gasEl.className = msGas < 1500 ? "text-xl font-extrabold text-emerald-400" : "text-xl font-extrabold text-amber-400";
  } catch {
    gasEl.innerText = "STANDBY";
    gasEl.className = "text-xl font-extrabold text-amber-400";
  }
}

Object.assign(window, {
  startGuruLiveMonitor,
  stopGuruLiveMonitor,
  renderGuruLiveClassroom,
  bukaInspeksiSiswa,
  kirimPerintahSiswa,
  startAdminLiveMonitor,
  stopAdminLiveMonitor,
  tesPingJaringanIT
});
