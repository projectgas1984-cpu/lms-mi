import { fsListenQuery, fsUpdateDoc, fsGetDoc } from "./firebase.js";
import { callGAS } from "./api.js";
import { showToast, askConfirm, askPrompt } from "./ui.js";

let unsubGuruLive = null;
let unsubAdminLive = null;
let adminPingInterval = null;
let liveSessionsCache = [];
let adminLogHistory = [];

let animFrameId = null;
let canvasEl = null;
let ctx = null;
let simTime = 0;
let deskHitboxes = [];
let selectedSessionId = null;

const teacherWalker = {
  x: 220,
  y: 120,
  targetX: 480,
  targetY: 160,
  speed: 1.15,
  facing: 1,
  walkPhase: 0,
  alertText: ""
};

let signalParticles = [];

function getStatusVisual(s) {
  const now = Date.now();
  const lastBeat = s.last_heartbeat ? new Date(s.last_heartbeat).getTime() : 0;
  const isStale = lastBeat > 0 && now - lastBeat > 90000;

  if (s.status === "SELESAI") {
    return {
      key: "SELESAI",
      label: "Selesai",
      color: "#f59e0b",
      screen: "#fbbf24",
      badgeBg: "#fef3c7",
      badgeText: "#92400e",
      htmlBadge: "bg-amber-100 text-amber-800"
    };
  }
  if (s.status === "OFFLINE" || isStale) {
    return {
      key: "OFFLINE",
      label: "Terputus",
      color: "#94a3b8",
      screen: "#cbd5e1",
      badgeBg: "#e2e8f0",
      badgeText: "#475569",
      htmlBadge: "bg-slate-200 text-slate-600"
    };
  }
  if (Number(s.pindah_tab_count || 0) > 0) {
    return {
      key: "CURANG",
      label: `Keluar Tab ${s.pindah_tab_count}x`,
      color: "#ef4444",
      screen: "#f87171",
      badgeBg: "#fee2e2",
      badgeText: "#991b1b",
      htmlBadge: "bg-rose-100 text-rose-700 font-bold"
    };
  }
  if (Number(s.ragu_count || 0) > 0) {
    return {
      key: "RAGU",
      label: `Ragu (${s.ragu_count})`,
      color: "#eab308",
      screen: "#facc15",
      badgeBg: "#fef9c3",
      badgeText: "#854d0e",
      htmlBadge: "bg-amber-100 text-amber-800"
    };
  }
  return {
    key: "MENGERJAKAN",
    label: "Mengerjakan",
    color: "#10b981",
    screen: "#34d399",
    badgeBg: "#d1fae5",
    badgeText: "#065f46",
    htmlBadge: "bg-emerald-100 text-emerald-800"
  };
}

function toIso(originX, originY, col, row) {
  const tileW = 78;
  const tileH = 42;
  const x = originX + (col - row) * (tileW * 0.72);
  const y = originY + (col + row) * (tileH * 0.75);
  return { x, y };
}

function drawRoundedRect(context, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  context.beginPath();
  context.moveTo(x + radius, y);
  context.arcTo(x + w, y, x + w, y + h, radius);
  context.arcTo(x + w, y + h, x, y + h, radius);
  context.arcTo(x, y + h, x, y, radius);
  context.arcTo(x, y, x + w, y, radius);
  context.closePath();
}

function drawIsometricRoom(context, width, height) {
  const bgGrad = context.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, "#f8fafc");
  bgGrad.addColorStop(1, "#ecfdf5");
  context.fillStyle = bgGrad;
  context.fillRect(0, 0, width, height);

  const cx = width * 0.5;
  const topY = 74;

  const spanX = Math.min(width * 0.42, 340);
  const spanY = 148;

  context.beginPath();
  context.moveTo(cx, topY);
  context.lineTo(cx + spanX, topY + spanY);
  context.lineTo(cx, topY + spanY * 2);
  context.lineTo(cx - spanX, topY + spanY);
  context.closePath();
  context.fillStyle = "#fffbeb";
  context.fill();
  context.lineWidth = 3;
  context.strokeStyle = "#cbd5e1";
  context.stroke();

  const wallH = 38;
  context.beginPath();
  context.moveTo(cx - spanX, topY + spanY);
  context.lineTo(cx, topY + spanY * 2);
  context.lineTo(cx, topY + spanY * 2 + wallH);
  context.lineTo(cx - spanX, topY + spanY + wallH);
  context.closePath();
  context.fillStyle = "#e2e8f0";
  context.fill();

  context.beginPath();
  context.moveTo(cx, topY + spanY * 2);
  context.lineTo(cx + spanX, topY + spanY);
  context.lineTo(cx + spanX, topY + spanY + wallH);
  context.lineTo(cx, topY + spanY * 2 + wallH);
  context.closePath();
  context.fillStyle = "#cbd5e1";
  context.fill();

  context.save();
  context.translate(cx - spanX * 0.52, topY + spanY * 0.36);
  context.transform(0.86, -0.45, 0, 1, 0, 0);
  drawRoundedRect(context, -56, -24, 112, 30, 6);
  context.fillStyle = "#064e3b";
  context.fill();
  context.lineWidth = 2;
  context.strokeStyle = "#d97706";
  context.stroke();
  context.fillStyle = "#fef3c7";
  context.font = "bold 9px sans-serif";
  context.textAlign = "center";
  context.fillText("LIVE CBT MADRASAH", 0, -6);
  context.restore();
}

function drawStudentDeskCharacter(context, session, pos, idx) {
  const vis = getStatusVisual(session);
  const bob = vis.key === "MENGERJAKAN" ? Math.sin(simTime * 0.08 + idx) * 1.8 : 0;
  const alertBounce = vis.key === "CURANG" ? Math.abs(Math.sin(simTime * 0.14 + idx)) * 4 : 0;

  context.save();
  context.translate(pos.x, pos.y);

  context.beginPath();
  context.ellipse(0, 14, 24, 11, 0, 0, Math.PI * 2);
  context.fillStyle = "rgba(15, 23, 42, 0.10)";
  context.fill();

  if (selectedSessionId === session.id) {
    context.beginPath();
    context.ellipse(0, 14, 29, 14, 0, 0, Math.PI * 2);
    context.strokeStyle = "#0f172a";
    context.lineWidth = 2;
    context.setLineDash([4, 3]);
    context.stroke();
    context.setLineDash([]);
  }

  context.beginPath();
  context.moveTo(0, -4);
  context.lineTo(24, 8);
  context.lineTo(0, 20);
  context.lineTo(-24, 8);
  context.closePath();
  context.fillStyle = "#d97706";
  context.fill();
  context.strokeStyle = "#92400e";
  context.lineWidth = 1.2;
  context.stroke();

  const charY = -12 + bob;
  context.fillStyle = vis.key === "OFFLINE" ? "#94a3b8" : "#1e293b";
  drawRoundedRect(context, -8, charY + 6, 16, 12, 5);
  context.fill();

  context.beginPath();
  context.arc(0, charY, 8.5, 0, Math.PI * 2);
  context.fillStyle = vis.key === "OFFLINE" ? "#cbd5e1" : "#fde68a";
  context.fill();
  context.strokeStyle = "#334155";
  context.lineWidth = 1.5;
  context.stroke();

  drawRoundedRect(context, -9, -11 + bob, 18, 12, 2.5);
  context.fillStyle = "#0f172a";
  context.fill();

  drawRoundedRect(context, -7, -9 + bob, 14, 8, 1.5);
  context.fillStyle = vis.screen;
  context.fill();

  const badgeY = charY - 22 - alertBounce;
  const labelText = `${session.nama.split(" ")[0]} • ${vis.label}`;
  context.font = "bold 9.5px sans-serif";
  const textW = Math.max(54, context.measureText(labelText).width + 12);

  drawRoundedRect(context, -textW / 2, badgeY - 8, textW, 16, 8);
  context.fillStyle = vis.badgeBg;
  context.fill();
  context.lineWidth = 1.2;
  context.strokeStyle = vis.color;
  context.stroke();

  context.fillStyle = vis.badgeText;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(labelText, 0, badgeY + 0.5);

  context.restore();
}

function updateAndDrawTeacherWalker(context, width, height, sessions) {
  const alertSession = sessions.find(s => Number(s.pindah_tab_count || 0) > 0 && s.status !== "SELESAI");

  if (alertSession && alertSession._pos) {
    teacherWalker.targetX = alertSession._pos.x + 28;
    teacherWalker.targetY = alertSession._pos.y - 12;
    teacherWalker.alertText = `Pengawas → ${alertSession.nama.split(" ")[0]}`;
  } else {
    teacherWalker.alertText = "Pengawas Kelas";
    const dxTarget = teacherWalker.targetX - teacherWalker.x;
    const dyTarget = teacherWalker.targetY - teacherWalker.y;
    if (Math.hypot(dxTarget, dyTarget) < 10) {
      const centerX = width * 0.5;
      const laneY = height * 0.42 + (Math.random() - 0.5) * 45;
      teacherWalker.targetX = centerX + (Math.random() > 0.5 ? 110 : -110);
      teacherWalker.targetY = laneY;
    }
  }

  const dx = teacherWalker.targetX - teacherWalker.x;
  const dy = teacherWalker.targetY - teacherWalker.y;
  const dist = Math.hypot(dx, dy);

  if (dist > 1) {
    teacherWalker.x += (dx / dist) * teacherWalker.speed;
    teacherWalker.y += (dy / dist) * teacherWalker.speed;
    teacherWalker.walkPhase += 0.22;
    if (Math.abs(dx) > 0.4) teacherWalker.facing = dx >= 0 ? 1 : -1;
  } else {
    teacherWalker.walkPhase = 0;
  }

  const stride = Math.sin(teacherWalker.walkPhase) * 3.5;

  context.save();
  context.translate(teacherWalker.x, teacherWalker.y);

  context.beginPath();
  context.ellipse(0, 14, 12, 5.5, 0, 0, Math.PI * 2);
  context.fillStyle = "rgba(15, 23, 42, 0.16)";
  context.fill();

  context.strokeStyle = "#0f172a";
  context.lineWidth = 2.6;
  context.beginPath();
  context.moveTo(-3, 4);
  context.lineTo(-3 - stride, 13);
  context.moveTo(3, 4);
  context.lineTo(3 + stride, 13);
  context.stroke();

  drawRoundedRect(context, -7, -8, 14, 13, 4);
  context.fillStyle = "#047857";
  context.fill();

  context.beginPath();
  context.arc(0, -14, 7.5, 0, Math.PI * 2);
  context.fillStyle = "#fde68a";
  context.fill();
  context.strokeStyle = "#064e3b";
  context.lineWidth = 1.4;
  context.stroke();

  context.font = "bold 9.5px sans-serif";
  const w = context.measureText(teacherWalker.alertText).width + 12;
  drawRoundedRect(context, -w / 2, -34, w, 15, 7);
  context.fillStyle = alertSession ? "#fee2e2" : "#064e3b";
  context.fill();
  context.fillStyle = alertSession ? "#991b1b" : "#ffffff";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(teacherWalker.alertText, 0, -26.5);

  context.restore();
}

function updateAndDrawSignals(context, width, topY, sessions) {
  if (sessions.length > 0 && signalParticles.length < Math.min(12, sessions.length * 2) && Math.random() < 0.08) {
    const target = sessions[Math.floor(Math.random() * sessions.length)];
    if (target._pos) {
      signalParticles.push({
        startX: target._pos.x,
        startY: target._pos.y - 10,
        endX: width * 0.5,
        endY: topY + 24,
        t: 0,
        speed: 0.02 + Math.random() * 0.015,
        color: getStatusVisual(target).color
      });
    }
  }

  signalParticles = signalParticles.filter(p => p.t < 1);
  signalParticles.forEach(p => {
    p.t += p.speed;
    const x = p.startX + (p.endX - p.startX) * p.t;
    const y = p.startY + (p.endY - p.startY) * p.t - Math.sin(p.t * Math.PI) * 14;

    context.beginPath();
    context.arc(x, y, 3.2, 0, Math.PI * 2);
    context.fillStyle = p.color;
    context.fill();
  });
}

function getFilteredSessions() {
  const filterKelas = document.getElementById("liveFilterKelas")?.value || "";
  return liveSessionsCache.filter(s => {
    const matchKelas = !filterKelas || String(s.kelas) === filterKelas;
    const isStillInRoom = s.status !== "SELESAI";
    return matchKelas && isStillInRoom;
  });
}

function getAllClassFilteredSessions() {
  const filterKelas = document.getElementById("liveFilterKelas")?.value || "";
  return liveSessionsCache.filter(s => !filterKelas || String(s.kelas) === filterKelas);
}

function renderClassroomLoop() {
  if (!canvasEl || !ctx) return;

  const rect = canvasEl.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const targetW = Math.max(320, Math.floor(rect.width || 760));
  const targetH = Math.max(360, Math.floor(rect.height || 420));

  if (canvasEl.width !== targetW * dpr || canvasEl.height !== targetH * dpr) {
    canvasEl.width = targetW * dpr;
    canvasEl.height = targetH * dpr;
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  simTime += 1;

  drawIsometricRoom(ctx, targetW, targetH);

  const list = getFilteredSessions();
  const cols = list.length <= 4 ? 2 : list.length <= 9 ? 3 : 4;
  const originX = targetW * 0.5;
  const originY = 145;

  deskHitboxes = [];

  if (list.length === 0) {
    ctx.fillStyle = "#64748b";
    ctx.font = "bold 13px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Tidak ada siswa aktif di ruang kelas saat ini", targetW * 0.5, targetH * 0.52);
  } else {
    const positioned = list.map((s, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const pos = toIso(originX, originY, col, row);
      const item = { ...s, _pos: pos };
      deskHitboxes.push({
        id: s.id,
        x: pos.x,
        y: pos.y + 4,
        radius: 30
      });
      return item;
    });

    positioned.sort((a, b) => a._pos.y - b._pos.y);
    positioned.forEach((s, idx) => drawStudentDeskCharacter(ctx, s, s._pos, idx));
    updateAndDrawSignals(ctx, targetW, 74, positioned);
    updateAndDrawTeacherWalker(ctx, targetW, targetH, positioned);
  }

  ctx.restore();
  animFrameId = requestAnimationFrame(renderClassroomLoop);
}

function handleCanvasClick(ev) {
  if (!canvasEl) return;
  const rect = canvasEl.getBoundingClientRect();
  const clickX = ev.clientX - rect.left;
  const clickY = ev.clientY - rect.top;

  const hit = deskHitboxes.find(b => Math.hypot(clickX - b.x, clickY - b.y) <= b.radius);
  if (hit) {
    selectedSessionId = hit.id;
    bukaInspeksiSiswa(hit.id);
  }
}

export function startGuruLiveMonitor() {
  canvasEl = document.getElementById("guruLiveCanvas");
  if (canvasEl) {
    ctx = canvasEl.getContext("2d");
    canvasEl.onclick = handleCanvasClick;
    if (!animFrameId) {
      animFrameId = requestAnimationFrame(renderClassroomLoop);
    }
  }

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
  if (animFrameId) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }
}

export function renderGuruLiveClassroom() {
  const allClassList = getAllClassFilteredSessions();
  const activeList = getFilteredSessions();

  const countAktif = activeList.filter(s => s.status === "MENGERJAKAN").length;
  const countSelesai = allClassList.filter(s => s.status === "SELESAI").length;
  const countCurang = activeList.filter(s => Number(s.pindah_tab_count || 0) > 0).length;

  const statEl = document.getElementById("liveBoardStats");
  if (statEl) {
    statEl.innerHTML = `
      <span class="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-200 text-xs font-semibold">🟢 Aktif: ${countAktif}</span>
      <span class="px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-200 text-xs font-semibold">🏆 Selesai: ${countSelesai}</span>
      <span class="px-2.5 py-1 rounded-lg bg-rose-500/20 text-rose-200 text-xs font-semibold">⚠️ Pindah Tab: ${countCurang}</span>`;
  }

  const rosterEl = document.getElementById("guruLiveRoster");
  if (!rosterEl) return;

  if (activeList.length === 0) {
    rosterEl.innerHTML = `<p class="text-xs text-slate-400 col-span-full py-3 text-center">Tidak ada siswa yang sedang mengerjakan ujian saat ini.</p>`;
    return;
  }

  rosterEl.innerHTML = activeList
    .map(s => {
      const vis = getStatusVisual(s);
      return `
      <button onclick="bukaInspeksiSiswa('${s.id}')" class="text-left p-3 rounded-xl border border-slate-200 bg-white hover:border-emerald-500 transition flex items-center justify-between gap-2">
        <div class="min-w-0">
          <p class="font-bold text-slate-900 text-xs truncate">${s.nama}</p>
          <p class="text-[11px] text-slate-500 truncate">Kls ${s.kelas} • Soal ${s.soal_aktif || 1}/${s.total_soal || 0}</p>
        </div>
        <span class="px-2 py-0.5 rounded-full text-[10px] shrink-0 ${vis.htmlBadge}">${vis.label}</span>
      </button>`;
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
        <p><b>Status:</b> <span class="px-2 py-0.5 rounded text-xs font-bold ${vis.htmlBadge}">${vis.label}</span></p>
        <p><b>Pelanggaran Pindah Tab:</b> <span class="font-bold text-rose-600">${s.pindah_tab_count || 0} kali</span></p>
      </div>
      <div>
        <label for="inputPeringatanSiswa" class="block text-xs font-semibold text-slate-700 mb-1">Pesan Peringatan untuk Siswa</label>
        <input id="inputPeringatanSiswa" type="text" value="Harap fokus mengerjakan ujian dan jangan membuka tab lain!" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
        <button onclick="kirimPerintahSiswa('${s.id}', 'TEGUR')" class="py-2.5 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs">📢 Kirim Teguran</button>
        <button onclick="kirimPerintahSiswa('${s.id}', 'PAKSA_SELESAI')" class="py-2.5 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs">⛔ Paksa Selesai Ujian</button>
      </div>
    </div>`;
  document.getElementById("detailModal").classList.remove("hidden");
}

export async function kirimPerintahSiswa(docId, tipe) {
  if (tipe === "TEGUR") {
    const inputEl = document.getElementById("inputPeringatanSiswa");
    let pesan = inputEl ? inputEl.value.trim() : "";
    if (!pesan) {
      pesan = (await askPrompt({
        title: "Kirim Teguran ke Layar Siswa",
        label: "Pesan peringatan:",
        defaultValue: "Harap fokus mengerjakan ujian dan jangan membuka tab lain!"
      })) || "";
    }
    if (!pesan.trim()) return showToast("Pesan peringatan tidak boleh kosong.", "warn");

    await fsUpdateDoc("sesi_ujian_live", docId, {
      perintah: "TEGUR",
      pesan_perintah: pesan.trim(),
      perintah_id: "CMD_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6)
    });
    document.getElementById("detailModal").classList.add("hidden");
    showToast("Teguran terkirim ke perangkat siswa.");
  } else if (tipe === "PAKSA_SELESAI") {
    askConfirm("Yakin ingin memaksa ujian siswa ini selesai dan mengirim jawabannya sekarang?", async () => {
      await fsUpdateDoc("sesi_ujian_live", docId, {
        perintah: "PAKSA_SELESAI",
        perintah_id: "CMD_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6)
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
    const curang = rows.filter(r => Number(r.pindah_tab_count || 0) > 0 && r.status !== "SELESAI").length;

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
