import { fsListenQuery, fsUpdateDoc, fsGetDoc } from "./firebase.js";
import { callGAS } from "./api.js";
import { showToast, askConfirm, askPrompt } from "./ui.js";

let unsubGuruLive = null;
let unsubAdminLive = null;
let adminPingInterval = null;
let liveSessionsCache = [];
let adminLogHistory = [];
let isReadOnlyDisplay = false;
let isAudioAlertEnabled = false;
let knownTabAlertCount = {};

function playAlertBeep() {
  if (!isAudioAlertEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const actx = new AudioCtx();
    const osc = actx.createOscillator();
    const gain = actx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, actx.currentTime);
    gain.gain.setValueAtTime(0.08, actx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(actx.destination);
    osc.start();
    osc.stop(actx.currentTime + 0.35);
  } catch (_) {}
}

export function toggleLiveAudioAlert() {
  isAudioAlertEnabled = !isAudioAlertEnabled;
  const btn = document.getElementById("btnToggleAudioAlert");
  if (btn) {
    btn.innerText = isAudioAlertEnabled ? "🔊 Suara Peringatan: ON" : "🔇 Suara Peringatan: OFF";
    btn.className = isAudioAlertEnabled
      ? "px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold transition"
      : "px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 transition";
  }
  if (isAudioAlertEnabled) playAlertBeep();
  return isAudioAlertEnabled;
}

// State Animasi Ruang Kelas 2D (Guru)
let animFrameId = null;
let canvasEl = null;
let ctx = null;
let simTime = 0;
let deskHitboxes = [];
let selectedSessionId = null;

// State Animasi Ruang Server & IT 2D (Admin)
let adminAnimFrameId = null;
let adminCanvasEl = null;
let adminCtx = null;
let adminSimTime = 0;
let adminPackets = [];
let adminStats = {
  fsMs: 0,
  gasMs: 0,
  fsOk: true,
  gasOk: true,
  aktif: 0,
  curang: 0
};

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

const itOperatorWalker = {
  x: 380,
  y: 250,
  targetX: 280,
  targetY: 200,
  speed: 0.95,
  walkPhase: 0,
  label: "Operator IT"
};

let signalParticles = [];

function hasUnackedTabSwitch(s) {
  const totalTab = Number(s.pindah_tab_count || 0);
  const ackedTab = Number(s.pindah_tab_ack || 0);
  return totalTab > ackedTab;
}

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
  if (hasUnackedTabSwitch(s)) {
    const tegurKe = Number(s.teguran_count || 0);
    return {
      key: "CURANG",
      label: `Keluar Tab ${s.pindah_tab_count}x${tegurKe > 0 ? ` (P${tegurKe}/3)` : ""}`,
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
  const tegurKe = Number(s.teguran_count || 0);
  return {
    key: "MENGERJAKAN",
    label: tegurKe > 0 ? `Mengerjakan (P${tegurKe}/3)` : "Mengerjakan",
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

/* ================= RUANG KELAS 2D (GURU) ================= */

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
  const alertSession = sessions.find(s => hasUnackedTabSwitch(s) && s.status !== "SELESAI");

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
      deskHitboxes.push({ id: s.id, x: pos.x, y: pos.y + 4, radius: 30 });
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
  if (!canvasEl || isReadOnlyDisplay) return;
  const rect = canvasEl.getBoundingClientRect();
  const clickX = ev.clientX - rect.left;
  const clickY = ev.clientY - rect.top;

  const hit = deskHitboxes.find(b => Math.hypot(clickX - b.x, clickY - b.y) <= b.radius);
  if (hit) {
    selectedSessionId = hit.id;
    bukaInspeksiSiswa(hit.id);
  }
}

export function startGuruLiveMonitor(readOnly = false) {
  isReadOnlyDisplay = Boolean(readOnly);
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
      // --- TAMBAHAN PENGECEKAN PINDAH TAB ---
      rows.forEach(r => {
        const prev = knownTabAlertCount[r.id] || 0;
        const curr = Number(r.pindah_tab_count || 0);
        if (curr > prev && r.status !== "SELESAI") {
          playAlertBeep();
        }
        knownTabAlertCount[r.id] = curr;
      });
      // --------------------------------------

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
  const countCurang = activeList.filter(s => hasUnackedTabSwitch(s)).length;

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
      const clickAttr = isReadOnlyDisplay ? "" : `onclick="bukaInspeksiSiswa('${s.id}')"`;
      return `
      <button ${clickAttr} class="text-left p-3 rounded-xl border border-slate-200 bg-white ${isReadOnlyDisplay ? "cursor-default" : "hover:border-emerald-500"} transition flex items-center justify-between gap-2">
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
  if (isReadOnlyDisplay) return;
  const s = liveSessionsCache.find(x => x.id === docId);
  if (!s) return;
  const vis = getStatusVisual(s);
  const titleEl = document.getElementById("detailModalTitle");
  const bodyEl = document.getElementById("detailModalBody");
  const modalEl = document.getElementById("detailModal");
  if (!titleEl || !bodyEl || !modalEl) return;

  const teguranKe = Number(s.teguran_count || 0);
  const nextTeguran = teguranKe + 1;
  const isFinalWarning = nextTeguran >= 3;

  titleEl.innerText = `Inspeksi Meja: ${s.nama}`;
  bodyEl.innerHTML = `
    <div class="space-y-3 text-sm">
      <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
        <p><b>NISN:</b> ${s.nisn} • <b>Kelas:</b> ${s.kelas}</p>
        <p><b>Ujian:</b> ${s.judul_ujian || s.id_ujian}</p>
        <p><b>Progres:</b> ${s.terjawab || 0} terjawab dari ${s.total_soal || 0} soal (Sedang di No. ${s.soal_aktif || 1})</p>
        <p><b>Status:</b> <span class="px-2 py-0.5 rounded text-xs font-bold ${vis.htmlBadge}">${vis.label}</span></p>
        <p><b>Pelanggaran Pindah Tab:</b> <span class="font-bold text-rose-600">${s.pindah_tab_count || 0} kali</span></p>
        <p><b>Peringatan Diberikan:</b> <span class="font-bold ${teguranKe >= 2 ? "text-rose-600" : "text-amber-700"}">${teguranKe} / 3 kali</span></p>
      </div>
      <div>
        <label for="inputPeringatanSiswa" class="block text-xs font-semibold text-slate-700 mb-1">Pesan Peringatan untuk Siswa</label>
        <input id="inputPeringatanSiswa" type="text" value="Harap fokus mengerjakan ujian dan jangan membuka tab lain!" class="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
        ${
          isFinalWarning
            ? `<p class="text-[11px] font-bold text-rose-600 mt-1">⚠️ Ini adalah peringatan ke-3. Jika dikirim, siswa akan otomatis dipaksa menyelesaikan ujian.</p>`
            : `<p class="text-[11px] text-slate-500 mt-1">Setelah teguran ke-${nextTeguran} dikirim, status siswa kembali menjadi Mengerjakan.</p>`
        }
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
        <button onclick="kirimPerintahSiswa('${s.id}', 'TEGUR')" class="py-2.5 px-3 rounded-xl ${isFinalWarning ? "bg-rose-600 hover:bg-rose-700 text-white" : "bg-amber-500 hover:bg-amber-600 text-slate-950"} font-bold text-xs">
          ${isFinalWarning ? "⛔ Peringatan ke-3 (Paksa Selesai)" : `📢 Kirim Teguran (${nextTeguran}/3)`}
        </button>
        <button onclick="kirimPerintahSiswa('${s.id}', 'PAKSA_SELESAI')" class="py-2.5 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs">⛔ Paksa Selesai Sekarang</button>
      </div>
    </div>`;
  modalEl.classList.remove("hidden");
}

export async function kirimPerintahSiswa(docId, tipe) {
  const s = liveSessionsCache.find(x => x.id === docId);
  const modalEl = document.getElementById("detailModal");

  if (tipe === "TEGUR") {
    const inputEl = document.getElementById("inputPeringatanSiswa");
    let pesan = inputEl ? inputEl.value.trim() : "";
    if (!pesan) {
      pesan =
        (await askPrompt({
          title: "Kirim Teguran ke Layar Siswa",
          label: "Pesan peringatan:",
          defaultValue: "Harap fokus mengerjakan ujian dan jangan membuka tab lain!"
        })) || "";
    }
    if (!pesan.trim()) return showToast("Pesan peringatan tidak boleh kosong.", "warn");

    const nextCount = Number(s?.teguran_count || 0) + 1;
    const totalTabSaatIni = Number(s?.pindah_tab_count || 0);
    const cmdId = "CMD_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);

    if (nextCount >= 3) {
      await fsUpdateDoc("sesi_ujian_live", docId, {
        teguran_count: nextCount,
        pindah_tab_ack: totalTabSaatIni,
        perintah: "PAKSA_SELESAI",
        pesan_perintah: `Peringatan ke-3 tercapai: ${pesan.trim()}`,
        perintah_id: cmdId
      });
      if (modalEl) modalEl.classList.add("hidden");
      showToast("Batas 3x peringatan tercapai! Siswa otomatis dipaksa menyelesaikan ujian.", "warn");
      return;
    }

    await fsUpdateDoc("sesi_ujian_live", docId, {
      status: "MENGERJAKAN",
      teguran_count: nextCount,
      pindah_tab_ack: totalTabSaatIni,
      perintah: "TEGUR",
      pesan_perintah: `[Peringatan ${nextCount}/3] ${pesan.trim()}`,
      perintah_id: cmdId
    });
    if (modalEl) modalEl.classList.add("hidden");
    showToast(`Teguran ${nextCount}/3 dikirim. Status siswa kembali Mengerjakan.`);
  } else if (tipe === "PAKSA_SELESAI") {
    askConfirm("Yakin ingin memaksa ujian siswa ini selesai dan mengirim jawabannya sekarang?", async () => {
      await fsUpdateDoc("sesi_ujian_live", docId, {
        perintah: "PAKSA_SELESAI",
        perintah_id: "CMD_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6)
      });
      if (modalEl) modalEl.classList.add("hidden");
      showToast("Perintah paksa selesai dikirim.");
    });
  }
}

/* ================= RUANG SERVER & JARINGAN IT 2D ISOMETRIK (ADMIN) ================= */

function drawServerRack(context, x, y, label, isOnline, tickOffset) {
  context.save();
  context.translate(x, y);

  context.beginPath();
  context.ellipse(0, 16, 28, 12, 0, 0, Math.PI * 2);
  context.fillStyle = "rgba(2, 6, 23, 0.45)";
  context.fill();

  drawRoundedRect(context, -22, -46, 44, 60, 5);
  context.fillStyle = "#1e293b";
  context.fill();
  context.lineWidth = 2;
  context.strokeStyle = isOnline ? "#10b981" : "#ef4444";
  context.stroke();

  for (let i = 0; i < 4; i++) {
    const sy = -38 + i * 12;
    drawRoundedRect(context, -16, sy, 32, 8, 2);
    context.fillStyle = "#0f172a";
    context.fill();

    const blink = Math.sin(adminSimTime * 0.14 + tickOffset + i * 1.4) > 0;
    context.beginPath();
    context.arc(-10, sy + 4, 2, 0, Math.PI * 2);
    context.fillStyle = !isOnline ? "#ef4444" : blink ? "#34d399" : "#065f46";
    context.fill();

    context.beginPath();
    context.arc(-3, sy + 4, 2, 0, Math.PI * 2);
    context.fillStyle = adminStats.aktif > 0 && blink ? "#fbbf24" : "#334155";
    context.fill();
  }

  context.font = "bold 9.5px sans-serif";
  const tw = context.measureText(label).width + 12;
  drawRoundedRect(context, -tw / 2, -64, tw, 15, 7);
  context.fillStyle = isOnline ? "#064e3b" : "#7f1d1d";
  context.fill();
  context.fillStyle = "#ffffff";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(label, 0, -56.5);

  context.restore();
}

function drawWifiRouterNode(context, x, y) {
  context.save();
  context.translate(x, y);

  for (let w = 0; w < 3; w++) {
    const phase = (adminSimTime * 0.03 + w * 0.33) % 1;
    const radius = 10 + phase * 28;
    const alpha = (1 - phase) * 0.75;
    context.beginPath();
    context.arc(0, -18, radius, Math.PI * 1.2, Math.PI * 1.8);
    context.strokeStyle = `rgba(52, 211, 153, ${alpha})`;
    context.lineWidth = 2.4;
    context.stroke();
  }

  context.strokeStyle = "#cbd5e1";
  context.lineWidth = 2.5;
  context.beginPath();
  context.moveTo(-8, -4);
  context.lineTo(-10, -18);
  context.moveTo(8, -4);
  context.lineTo(10, -18);
  context.stroke();

  drawRoundedRect(context, -18, -6, 36, 14, 4);
  context.fillStyle = "#0f172a";
  context.fill();
  context.strokeStyle = "#38bdf8";
  context.lineWidth = 1.5;
  context.stroke();

  const pulse = Math.sin(adminSimTime * 0.2) > 0;
  context.beginPath();
  context.arc(-8, 1, 2.2, 0, Math.PI * 2);
  context.fillStyle = pulse ? "#38bdf8" : "#0284c7";
  context.fill();
  context.beginPath();
  context.arc(0, 1, 2.2, 0, Math.PI * 2);
  context.fillStyle = "#34d399";
  context.fill();

  context.font = "bold 9px sans-serif";
  context.fillStyle = "#bae6fd";
  context.textAlign = "center";
  context.fillText("ROUTER WiFi", 0, 20);

  context.restore();
}

function drawOperatorDeskAndCharacter(context, x, y) {
  context.save();
  context.translate(x, y);

  context.beginPath();
  context.moveTo(0, -8);
  context.lineTo(36, 10);
  context.lineTo(0, 28);
  context.lineTo(-36, 10);
  context.closePath();
  context.fillStyle = "#334155";
  context.fill();
  context.strokeStyle = "#64748b";
  context.lineWidth = 1.5;
  context.stroke();

  drawRoundedRect(context, -22, -20, 20, 14, 2);
  context.fillStyle = "#0f172a";
  context.fill();
  drawRoundedRect(context, -20, -18, 16, 10, 1);
  context.fillStyle = "#10b981";
  context.fill();

  drawRoundedRect(context, 2, -20, 20, 14, 2);
  context.fillStyle = "#0f172a";
  context.fill();
  drawRoundedRect(context, 4, -18, 16, 10, 1);
  context.fillStyle = adminStats.curang > 0 ? "#ef4444" : "#38bdf8";
  context.fill();

  context.restore();

  const dx = itOperatorWalker.targetX - itOperatorWalker.x;
  const dy = itOperatorWalker.targetY - itOperatorWalker.y;
  const dist = Math.hypot(dx, dy);

  if (dist > 2) {
    itOperatorWalker.x += (dx / dist) * itOperatorWalker.speed;
    itOperatorWalker.y += (dy / dist) * itOperatorWalker.speed;
    itOperatorWalker.walkPhase += 0.2;
  } else {
    itOperatorWalker.walkPhase = 0;
    if (Math.random() < 0.02) {
      const spots = [
        { x: x - 44, y: y + 12, label: "Monitor Jaringan" },
        { x: x - 140, y: y - 30, label: "Cek Server Firestore" },
        { x: x + 135, y: y - 35, label: "Cek Server GAS" }
      ];
      const next = spots[Math.floor(Math.random() * spots.length)];
      itOperatorWalker.targetX = next.x;
      itOperatorWalker.targetY = next.y;
      itOperatorWalker.label = next.label;
    }
  }

  const stride = Math.sin(itOperatorWalker.walkPhase) * 3;
  context.save();
  context.translate(itOperatorWalker.x, itOperatorWalker.y);

  context.beginPath();
  context.ellipse(0, 14, 11, 5, 0, 0, Math.PI * 2);
  context.fillStyle = "rgba(2, 6, 23, 0.45)";
  context.fill();

  context.strokeStyle = "#cbd5e1";
  context.lineWidth = 2.5;
  context.beginPath();
  context.moveTo(-3, 4);
  context.lineTo(-3 - stride, 13);
  context.moveTo(3, 4);
  context.lineTo(3 + stride, 13);
  context.stroke();

  drawRoundedRect(context, -7, -8, 14, 13, 4);
  context.fillStyle = "#0284c7";
  context.fill();

  context.beginPath();
  context.arc(0, -14, 7.5, 0, Math.PI * 2);
  context.fillStyle = "#fde68a";
  context.fill();
  context.strokeStyle = "#0f172a";
  context.lineWidth = 1.4;
  context.stroke();

  context.font = "bold 9px sans-serif";
  const lw = context.measureText(itOperatorWalker.label).width + 12;
  drawRoundedRect(context, -lw / 2, -33, lw, 14, 7);
  context.fillStyle = "#0f172a";
  context.fill();
  context.strokeStyle = "#38bdf8";
  context.lineWidth = 1;
  context.stroke();
  context.fillStyle = "#e0f2fe";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(itOperatorWalker.label, 0, -26);

  context.restore();
}

function drawNetworkCablesAndPackets(context, nodes) {
  const links = [
    { from: nodes.firestore, to: nodes.router, color: adminStats.fsOk ? "#10b981" : "#ef4444" },
    { from: nodes.gas, to: nodes.router, color: adminStats.gasOk ? "#f59e0b" : "#ef4444" },
    { from: nodes.router, to: nodes.desk, color: "#38bdf8" }
  ];

  links.forEach(l => {
    context.beginPath();
    context.moveTo(l.from.x, l.from.y);
    context.lineTo(l.to.x, l.to.y);
    context.strokeStyle = "rgba(148, 163, 184, 0.35)";
    context.lineWidth = 3;
    context.stroke();

    context.beginPath();
    context.setLineDash([5, 5]);
    context.lineDashOffset = -adminSimTime * 0.6;
    context.moveTo(l.from.x, l.from.y);
    context.lineTo(l.to.x, l.to.y);
    context.strokeStyle = l.color;
    context.lineWidth = 1.5;
    context.stroke();
    context.setLineDash([]);
  });

  if (adminPackets.length < 10 && Math.random() < 0.12) {
    const link = links[Math.floor(Math.random() * links.length)];
    const reverse = Math.random() > 0.5;
    adminPackets.push({
      ax: reverse ? link.to.x : link.from.x,
      ay: reverse ? link.to.y : link.from.y,
      bx: reverse ? link.from.x : link.to.x,
      by: reverse ? link.from.y : link.to.y,
      t: 0,
      speed: 0.025 + Math.random() * 0.02,
      color: link.color
    });
  }

  adminPackets = adminPackets.filter(p => p.t < 1);
  adminPackets.forEach(p => {
    p.t += p.speed;
    const px = p.ax + (p.bx - p.ax) * p.t;
    const py = p.ay + (p.by - p.ay) * p.t;

    context.beginPath();
    context.arc(px, py, 3.6, 0, Math.PI * 2);
    context.fillStyle = p.color;
    context.fill();
  });
}

function renderAdminITLoop() {
  if (!adminCanvasEl || !adminCtx) return;

  const rect = adminCanvasEl.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(320, Math.floor(rect.width || 760));
  const h = Math.max(340, Math.floor(rect.height || 380));

  if (adminCanvasEl.width !== w * dpr || adminCanvasEl.height !== h * dpr) {
    adminCanvasEl.width = w * dpr;
    adminCanvasEl.height = h * dpr;
  }

  adminCtx.save();
  adminCtx.scale(dpr, dpr);
  adminSimTime += 1;

  const grad = adminCtx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, "#020617");
  grad.addColorStop(1, "#0f172a");
  adminCtx.fillStyle = grad;
  adminCtx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const topY = 54;
  const spanX = Math.min(w * 0.43, 340);
  const spanY = 138;

  adminCtx.beginPath();
  adminCtx.moveTo(cx, topY);
  adminCtx.lineTo(cx + spanX, topY + spanY);
  adminCtx.lineTo(cx, topY + spanY * 2);
  adminCtx.lineTo(cx - spanX, topY + spanY);
  adminCtx.closePath();
  adminCtx.fillStyle = "#111827";
  adminCtx.fill();
  adminCtx.strokeStyle = "#1e293b";
  adminCtx.lineWidth = 2.5;
  adminCtx.stroke();

  const nodes = {
    firestore: { x: cx - spanX * 0.42, y: topY + spanY * 0.85 },
    gas: { x: cx + spanX * 0.42, y: topY + spanY * 0.85 },
    router: { x: cx, y: topY + spanY * 0.52 },
    desk: { x: cx, y: topY + spanY * 1.48 }
  };

  drawNetworkCablesAndPackets(adminCtx, nodes);
  drawServerRack(
    adminCtx,
    nodes.firestore.x,
    nodes.firestore.y,
    `FIRESTORE (${adminStats.fsMs || "--"}ms)`,
    adminStats.fsOk,
    0
  );
  drawServerRack(
    adminCtx,
    nodes.gas.x,
    nodes.gas.y,
    `APPS SCRIPT (${adminStats.gasMs || "--"}ms)`,
    adminStats.gasOk,
    2.5
  );
  drawWifiRouterNode(adminCtx, nodes.router.x, nodes.router.y);
  drawOperatorDeskAndCharacter(adminCtx, nodes.desk.x, nodes.desk.y);

  adminCtx.restore();
  adminAnimFrameId = requestAnimationFrame(renderAdminITLoop);
}

export function startAdminLiveMonitor() {
  adminCanvasEl = document.getElementById("adminLiveCanvas");
  if (adminCanvasEl) {
    adminCtx = adminCanvasEl.getContext("2d");
    adminCanvasEl.onclick = () => tesPingJaringanIT();
    if (!adminAnimFrameId) {
      adminAnimFrameId = requestAnimationFrame(renderAdminITLoop);
    }
  }

  if (unsubAdminLive) unsubAdminLive();
  unsubAdminLive = fsListenQuery("sesi_ujian_live", [], rows => {
    const aktif = rows.filter(r => r.status === "MENGERJAKAN").length;
    const curang = rows.filter(r => hasUnackedTabSwitch(r) && r.status !== "SELESAI").length;
    adminStats.aktif = aktif;
    adminStats.curang = curang;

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
  if (adminAnimFrameId) {
    cancelAnimationFrame(adminAnimFrameId);
    adminAnimFrameId = null;
  }
}

export function startPublicMonitor() {
  startGuruLiveMonitor(true);
  startAdminLiveMonitor();
}

export async function tesPingJaringanIT() {
  const fsEl = document.getElementById("itPingFirestore");
  const gasEl = document.getElementById("itPingGAS");
  if (!fsEl || !gasEl) return;

  const t0 = performance.now();
  try {
    await fsGetDoc("pengaturan_sistem", "status");
    const ms = Math.round(performance.now() - t0);
    adminStats.fsMs = ms;
    adminStats.fsOk = true;
    fsEl.innerText = `${ms} ms`;
    fsEl.className = ms < 350 ? "text-xl font-extrabold text-emerald-400" : "text-xl font-extrabold text-amber-400";
  } catch {
    adminStats.fsMs = 0;
    adminStats.fsOk = false;
    fsEl.innerText = "ERR";
    fsEl.className = "text-xl font-extrabold text-rose-400";
  }

  const t1 = performance.now();
  try {
    await callGAS("ping");
    const msGas = Math.round(performance.now() - t1);
    adminStats.gasMs = msGas;
    adminStats.gasOk = true;
    gasEl.innerText = `${msGas} ms`;
    gasEl.className = msGas < 1500 ? "text-xl font-extrabold text-emerald-400" : "text-xl font-extrabold text-amber-400";
  } catch {
    adminStats.gasMs = 0;
    adminStats.gasOk = false;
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
  startPublicMonitor,
  tesPingJaringanIT,
  toggleLiveAudioAlert
});
