import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { FIREBASE_CONFIG } from "./config.js";

const app = initializeApp(FIREBASE_CONFIG);
export const db = getFirestore(app);

export async function fsGetDoc(colName, docId) {
  const snap = await getDoc(doc(db, colName, String(docId)));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function fsSetDoc(colName, docId, data, merge = true) {
  await setDoc(doc(db, colName, String(docId)), data, { merge });
}

export async function fsUpdateDoc(colName, docId, data) {
  await updateDoc(doc(db, colName, String(docId)), data);
}

export async function fsDeleteDoc(colName, docId) {
  await deleteDoc(doc(db, colName, String(docId)));
}

export async function fsGetAll(colName) {
  const snap = await getDocs(collection(db, colName));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function fsQuery(colName, conditions = []) {
  const constraints = conditions.map(([field, op, val]) => where(field, op, val));
  const q = query(collection(db, colName), ...constraints);
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// Menulis banyak dokumen sekaligus (dipakai saat migrasi & preset mapel)
export async function fsBatchSet(items) {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < items.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    const slice = items.slice(i, i + CHUNK_SIZE);
    slice.forEach(item => {
      const ref = doc(db, item.col, String(item.id));
      batch.set(ref, item.data, { merge: true });
    });
    await batch.commit();
  }
}
