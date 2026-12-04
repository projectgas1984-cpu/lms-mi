import { fsGetAll } from "./firebase.js";
import { showLoading, hideLoading, showToast } from "./ui.js";

let cachedNilaiList = [];

async function fetchNilaiForExport() {
  if (cachedNilaiList.length > 0) return cachedNilaiList;
  const rows = await fsGetAll("nilai_ujian");
  cachedNilaiList = rows || [];
  return cachedNilaiList;
}

export async function refreshExportCache() {
  showLoading("Memuat data nilai terbaru...");
  try {
    cachedNilaiList = (await fsGetAll("nilai_ujian")) || [];
    populateExportUjianOptions();
    hideLoading();
    showToast(`Data nilai diperbarui (${cachedNilaiList.length} entri).`);
  } catch (err) {
    hideLoading();
    showToast("Gagal memuat data nilai: " + err.message, "error");
  }
}

export async function populateExportUjianOptions() {
  const selectEl = document.getElementById("exportFilterUjian");
  if (!selectEl) return;
  try {
    const rows = await fetchNilaiForExport();
    const mapUjian = new Map();
    rows.forEach(r => {
      if (r.id_ujian) {
        mapUjian.set(r.id_ujian, `${r.mapel || "Mapel"} — ${r.judul_ujian || r.id_ujian}`);
      }
    });
    const current = selectEl.value;
    selectEl.innerHTML = `<option value="">Semua Ujian / Latihan</option>`;
    mapUjian.forEach((label, id) => {
      selectEl.innerHTML += `<option value="${id}">${label}</option>`;
    });
    if (current) selectEl.value = current;
  } catch (_) {}
}

function getFilteredNilaiRows(rows) {
  const idUjian = document.getElementById("exportFilterUjian")?.value || "";
  const kelas = document.getElementById("exportFilterKelas")?.value || "";
  return rows.filter(r => {
    const okUjian = !idUjian || String(r.id_ujian) === idUjian;
    const okKelas = !kelas || String(r.kelas) === kelas;
    return okUjian && okKelas;
  });
}

function escapeCSV(val) {
  const str = String(val ?? "").replace(/"/g, '""');
  return `"${str}"`;
}

export async function exportRekapNilaiCSV() {
  showLoading("Menyiapkan file CSV...");
  try {
    const allRows = await fsGetAll("nilai_ujian");
    cachedNilaiList = allRows || [];
    const filtered = getFilteredNilaiRows(cachedNilaiList);
    hideLoading();

    if (filtered.length === 0) {
      return showToast("Tidak ada data nilai yang sesuai filter.", "warn");
    }

    filtered.sort((a, b) => {
      if (String(a.kelas) !== String(b.kelas)) return String(a.kelas).localeCompare(String(b.kelas));
      return String(a.nama || "").localeCompare(String(b.nama || ""));
    });

    const headers = [
      "No",
      "NISN",
      "Nama Siswa",
      "Kelas",
      "Mata Pelajaran",
      "Judul Ujian",
      "Skor Otomatis",
      "Skor Esai",
      "Nilai Akhir",
      "Status Koreksi",
      "Pelanggaran Pindah Tab",
      "Waktu Submit"
    ];

    const lines = [headers.map(escapeCSV).join(",")];
    filtered.forEach((r, idx) => {
      lines.push(
        [
          idx + 1,
          r.nisn || "",
          r.nama || "",
          r.kelas || "",
          r.mapel || "",
          r.judul_ujian || r.id_ujian || "",
          r.skor_otomatis ?? 0,
          r.skor_esai ?? 0,
          r.skor_akhir ?? 0,
          r.status_koreksi || "Selesai",
          r.pindah_tab_count ?? 0,
          r.waktu || ""
        ]
          .map(escapeCSV)
          .join(",")
      );
    });

    const bom = "\uFEFF";
    const blob = new Blob([bom + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const tgl = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `Rekap_Nilai_LMS_MI_${tgl}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showToast(`Berhasil mengunduh ${filtered.length} data nilai (.csv).`);
  } catch (err) {
    hideLoading();
    showToast("Gagal mengekspor CSV: " + err.message, "error");
  }
}

export async function cetakBeritaAcaraUjian() {
  showLoading("Menyiapkan Berita Acara...");
  try {
    const allRows = await fsGetAll("nilai_ujian");
    cachedNilaiList = allRows || [];
    const filtered = getFilteredNilaiRows(cachedNilaiList);
    hideLoading();

    if (filtered.length === 0) {
      return showToast("Tidak ada data ujian untuk dicetak.", "warn");
    }

    const scores = filtered.map(r => Number(r.skor_akhir || 0));
    const avg = (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1);
    const maxScore = Math.max(...scores);
    const minScore = Math.min(...scores);
    const totalTab = filtered.filter(r => Number(r.pindah_tab_count || 0) > 0).length;

    const filterUjianText =
      document.getElementById("exportFilterUjian")?.selectedOptions?.[0]?.text || "Semua Ujian";
    const filterKelasVal = document.getElementById("exportFilterKelas")?.value;
    const filterKelasText = filterKelasVal ? `Kelas ${filterKelasVal}` : "Semua Kelas (1–6)";
    const tanggalCetak = new Date().toLocaleDateString("id-ID", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric"
    });

    const rowsHtml = filtered
      .sort((a, b) => Number(b.skor_akhir || 0) - Number(a.skor_akhir || 0))
      .map(
        (r, i) => `
        <tr>
          <td style="text-align:center;">${i + 1}</td>
          <td>${r.nisn || "-"}</td>
          <td>${r.nama || "-"}</td>
          <td style="text-align:center;">${r.kelas || "-"}</td>
          <td>${r.mapel || "-"}</td>
          <td style="text-align:center;font-weight:bold;">${r.skor_akhir ?? 0}</td>
          <td style="text-align:center;">${r.pindah_tab_count || 0}x</td>
          <td>${r.status_koreksi || "Selesai"}</td>
        </tr>`
      )
      .join("");

    const win = window.open("", "_blank");
    if (!win) return showToast("Pop-up diblokir browser. Izinkan pop-up untuk mencetak.", "warn");

    win.document.write(`
      <!DOCTYPE html>
      <html lang="id">
      <head>
        <meta charset="UTF-8" />
        <title>Berita Acara & Rekap Nilai Ujian — LMS MI</title>
        <style>
          body { font-family: Arial, sans-serif; color: #0f172a; margin: 28px; font-size: 12px; }
          .header { text-align: center; border-bottom: 2px solid #064e3b; padding-bottom: 10px; margin-bottom: 16px; }
          .header h1 { margin: 0; font-size: 16px; text-transform: uppercase; color: #064e3b; }
          .header p { margin: 4px 0 0; font-size: 11px; color: #475569; }
          .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 20px; margin-bottom: 14px; background: #f8fafc; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 6px; }
          .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 16px; }
          .stat-box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px; text-align: center; }
          .stat-box b { display: block; font-size: 16px; margin-top: 2px; color: #064e3b; }
          table { width: 100%; border-collapse: collapse; margin-top: 8px; }
          th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
          th { background: #ecfdf5; color: #064e3b; font-size: 11px; }
          .sign { margin-top: 28px; display: flex; justify-content: flex-end; }
          .sign-box { width: 220px; text-align: center; }
          @media print { .no-print { display: none; } }
        </style>
      </head>
      <body>
        <div class="no-print" style="margin-bottom:12px;text-align:right;">
          <button onclick="window.print()" style="padding:8px 14px;background:#065f46;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">🖨️ Cetak / Simpan PDF</button>
        </div>
        <div class="header">
          <h1>Berita Acara & Rekapitulasi Hasil Evaluasi</h1>
          <p>LMS Madrasah Ibtidaiyah (MI) — Kurikulum Merdeka</p>
        </div>
        <div class="meta">
          <div><b>Paket Ujian:</b> ${filterUjianText}</div>
          <div><b>Tanggal Cetak:</b> ${tanggalCetak}</div>
          <div><b>Kelompok Kelas:</b> ${filterKelasText}</div>
          <div><b>Jumlah Peserta:</b> ${filtered.length} Siswa</div>
        </div>
        <div class="stats">
          <div class="stat-box"><span>Rata-Rata</span><b>${avg}</b></div>
          <div class="stat-box"><span>Nilai Tertinggi</span><b>${maxScore}</b></div>
          <div class="stat-box"><span>Nilai Terendah</span><b>${minScore}</b></div>
          <div class="stat-box"><span>Catatan Pindah Tab</span><b>${totalTab} Siswa</b></div>
        </div>
        <table>
          <thead>
            <tr>
              <th style="width:32px;text-align:center;">No</th>
              <th>NISN</th>
              <th>Nama Siswa</th>
              <th style="text-align:center;">Kls</th>
              <th>Mata Pelajaran</th>
              <th style="text-align:center;">Nilai</th>
              <th style="text-align:center;">Tab</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="sign">
          <div class="sign-box">
            <p>Mengetahui,<br/>Guru Mata Pelajaran / Pengawas</p>
            <br/><br/><br/>
            <p>__________________________</p>
          </div>
        </div>
      </body>
      </html>
    `);
    win.document.close();
  } catch (err) {
    hideLoading();
    showToast("Gagal membuat berita acara: " + err.message, "error");
  }
}

Object.assign(window, {
  refreshExportCache,
  populateExportUjianOptions,
  exportRekapNilaiCSV,
  cetakBeritaAcaraUjian
});
