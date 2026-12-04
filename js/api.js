import { GAS_URL } from "./config.js";

// Khusus pemanggilan Google Apps Script (AI Scan, Generator AI, Upload Drive, Migrasi, Sync Sheets)
export async function callGAS(action, payload = {}, retries = 2) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(GAS_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action, ...payload })
      });
      return await res.json();
    } catch (err) {
      if (i === retries - 1) throw err;
      await new Promise(r => setTimeout(r, 1000 + Math.random() * 800));
    }
  }
}
