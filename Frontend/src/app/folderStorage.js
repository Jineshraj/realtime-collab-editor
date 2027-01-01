// The handles and confirmed hashes live in this browser profile, outside the
// agent workspace. No credentials or solution contents belong in IndexedDB.
function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("bench-folders", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("rooms");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function access(operation) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("rooms", "readwrite");
      const request = operation(tx.objectStore("rooms"));
      tx.oncomplete = () => resolve(request?.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export const loadFolder = id => access(store => store.get(id));
export const saveFolder = (id, record) => access(store => store.put(record, id));
export const forgetFolder = id => access(store => store.delete(id));
export const expireFolders = () => access(store => {
  const cursor = store.openCursor();
  cursor.onsuccess = () => {
    const row = cursor.result;
    if (!row) return;
    if (row.value.expiresAt <= Date.now()) row.delete();
    row.continue();
  };
});
