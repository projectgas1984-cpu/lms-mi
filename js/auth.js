import { STORAGE_USER_KEY } from "./config.js";
import { fsGetDoc } from "./firebase.js";
import { callGAS } from "./api.js";
import { showLoading, hideLoading, showToast, showView } from "./ui.js";

let currentUser = null;

export function getCurrentUser() {
  return currentUser;
}

export function setCurrentUser(user) {
  currentUser = user;
  if (user) {
    localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(STORAGE_USER_KEY);
  }
}

export async function getSystemStatus() {
  try {
    const docData = await fsGetDoc("pengaturan_sistem", "status");
    if (docData) {
      return {
        maintenance: Boolean(docData.maintenance_mode),
        pesan: docData.maintenance_pesan || "Sistem sedang dalam pemeliharaan berkala."
      };
    }
  } catch (e) {}
  return { maintenance: false, pesan: "Sistem sedang dalam pemeliharaan." };
}

export function switchLoginTab(tab) {
  const isS = tab === "SISWA";
  document.getElementById("formLoginSiswa").classList.toggle("hidden", !isS);
  document.getElementById("formLoginGuru").classList.toggle("hidden", isS);
  document.getElementById("tabBtnSiswa").className = isS
    ? "py-2 text-sm font-semibold rounded-lg bg-white text-emerald-700 shadow-xs"
    : "py-2 text-sm font-semibold rounded-lg text-slate-500";
  document.getElementById("tabBtnGuru").className = !isS
    ? "py-2 text-sm font-semibold rounded-lg bg-white text-slate-900 shadow-xs"
    : "py-2 text-sm font-semibold rounded-lg text-slate-500";
}

export function openAdminBypass() {
  showView("viewLogin");
  switchLoginTab("GURU");
}

export async function handleLoginSiswa(e) {
  e.preventDefault();
  const nisn = document.getElementById("loginNisn").value.trim();
  const pin = document.getElementById("loginPin").value.trim();
  if (!nisn || !pin) return showToast("NISN dan PIN wajib diisi.", "error");

  showLoading("Memeriksa akun siswa...");
  try {
    const sys = await getSystemStatus();
    if (sys.maintenance) {
      hideLoading();
      document.getElementById("maintenanceMsg").innerText = sys.pesan;
      return showView("viewMaintenance");
    }

    const user = await fsGetDoc("users_siswa", nisn);
    if (!user) {
      hideLoading();
      return showToast("NISN tidak ditemukan.", "error");
    }
    if (String(user.status || "").toUpperCase() === "TERKUNCI") {
      hideLoading();
      return showToast("Akun terkunci. Hubungi Admin Madrasah.", "error");
    }
    if (String(user.pin || "").trim() !== pin) {
      hideLoading();
      return showToast("PIN salah. Jika lupa, hubungi Admin Madrasah.", "error");
    }

    setCurrentUser({
      role: "SISWA",
      nisn: String(user.nisn),
      nama: user.nama,
      kelas: String(user.kelas),
      bintang: Number(user.total_bintang || 0),
      foto: user.foto_url || ""
    });
    hideLoading();
    await window.loadSiswaDashboard();
  } catch (err) {
    hideLoading();
    showToast("Gagal terhubung ke server: " + err.message, "error");
  }
}

export async function handleLoginGuru(e) {
  e.preventDefault();
  const username = document.getElementById("loginUser").value.trim();
  const password = document.getElementById("loginPass").value.trim();
  if (!username || !password) return showToast("Username dan Password wajib diisi.", "error");

  showLoading("Memeriksa akun...");
  try {
    const sys = await getSystemStatus();
    let user = await fsGetDoc("users_guru", username);

    // Fallback ke Google Sheets jika database Firestore belum dimigrasi saat login pertama
    if (!user) {
      const gasRes = await callGAS("loginGuru", { username, password }).catch(() => null);
      if (gasRes && gasRes.status === "success") {
        setCurrentUser(gasRes.user);
        hideLoading();
        if (gasRes.user.role === "ADMIN") return await window.loadAdminDashboard();
        return await window.loadGuruDashboard();
      }
      if (gasRes && gasRes.status === "maintenance") {
        hideLoading();
        document.getElementById("maintenanceMsg").innerText = gasRes.message;
        return showView("viewMaintenance");
      }
      hideLoading();
      return showToast(gasRes ? gasRes.message : "Username tidak terdaftar.", "error");
    }

    if (String(user.status || "").toUpperCase() === "TERKUNCI") {
      hideLoading();
      return showToast("Akun terkunci. Hubungi Admin Madrasah.", "error");
    }
    if (String(user.password || "").trim() !== password) {
      hideLoading();
      return showToast("Password salah.", "error");
    }

    const role = String(user.role || "GURU").toUpperCase();
    if (sys.maintenance && role !== "ADMIN") {
      hideLoading();
      document.getElementById("maintenanceMsg").innerText = sys.pesan;
      return showView("viewMaintenance");
    }

    setCurrentUser({
      role,
      nip: String(user.nip),
      nama: user.nama,
      mapel: user.mapel_ampu || "Umum"
    });
    hideLoading();

    if (role === "ADMIN") await window.loadAdminDashboard();
    else await window.loadGuruDashboard();
  } catch (err) {
    hideLoading();
    showToast("Gagal terhubung ke server: " + err.message, "error");
  }
}

export function logout() {
  if (window.stopCBTTimer) window.stopCBTTimer();
  setCurrentUser(null);
  showView("viewLogin");
}

export async function initAuthSession() {
  const saved = localStorage.getItem(STORAGE_USER_KEY);
  if (saved) {
    try {
      currentUser = JSON.parse(saved);
      document.getElementById("viewLogin").classList.add("hidden");
      if (currentUser.role === "ADMIN") {
        await window.loadAdminDashboard();
        return;
      }
      const sys = await getSystemStatus();
      if (sys.maintenance) {
        document.getElementById("maintenanceMsg").innerText = sys.pesan;
        showView("viewMaintenance");
        return;
      }
      if (currentUser.role === "GURU") {
        await window.loadGuruDashboard();
        return;
      }
      if (currentUser.role === "SISWA") {
        await window.loadSiswaDashboard();
        return;
      }
    } catch (e) {
      showToast("Gagal memulihkan sesi. Silakan masuk kembali.", "warn");
      showView("viewLogin");
    }
  } else {
    const sys = await getSystemStatus();
    if (sys.maintenance) {
      document.getElementById("maintenanceMsg").innerText = sys.pesan;
      showView("viewMaintenance");
    }
  }
}

Object.assign(window, {
  switchLoginTab,
  openAdminBypass,
  handleLoginSiswa,
  handleLoginGuru,
  logout
});
