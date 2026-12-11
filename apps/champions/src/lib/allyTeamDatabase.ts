const DATABASE = 'champions-ally-team';
const STORE = 'teams';
const CURRENT_TEAM = 'current';

interface TeamRecord {
  value: string;
  revision: number;
}

let connection: Promise<IDBDatabase | null> | undefined;

function openDatabase(): Promise<IDBDatabase | null> {
  connection ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DATABASE, 1);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onerror = () => resolve(null);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      resolve(db);
    };
  });
  return connection;
}

// An update reads and replaces the current team within one read-write transaction.
// undefined means this browser could not open the database. null means no saved team.
export async function accessAllyTeamRecord(
  update?: (current: TeamRecord | null) => string,
): Promise<TeamRecord | null | undefined> {
  const db = await openDatabase();
  if (!db) return undefined;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, update ? 'readwrite' : 'readonly');
    const store = transaction.objectStore(STORE);
    const request = store.get(CURRENT_TEAM);
    let current: TeamRecord | null = null;
    transaction.oncomplete = () => resolve(current);
    transaction.onabort = () => reject(transaction.error ?? new Error('Could not save the ally team'));
    request.onsuccess = () => {
      current = request.result ?? null;
      if (!update) return;
      try {
        const value = update(current);
        if (value === current?.value) return;
        current = { value, revision: (current?.revision ?? 0) + 1 };
        store.put(current, CURRENT_TEAM);
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    };
  });
}
