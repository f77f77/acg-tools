const DATABASE = 'champions-ally-team';
const STORE = 'teams';
const CURRENT_TEAM = 'current';

interface TeamRecord {
  value: string;
  revision: number;
}

let connection: Promise<IDBDatabase | null> | undefined;
let hasOpenedDatabase = false;

function openDatabase(): Promise<IDBDatabase | null> {
  if (connection) return connection;

  const opening = new Promise<IDBDatabase | null>((resolve, reject) => {
    const openFailed = (error: unknown) => {
      // Keep edits queued if the database was previously available. A write to
      // localStorage alone could be lost when the database comes back.
      if (hasOpenedDatabase) reject(error);
      else resolve(null);
    };
    if (typeof indexedDB === 'undefined') {
      openFailed(new Error('IndexedDB is unavailable'));
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DATABASE, 1);
    } catch (error) {
      openFailed(error);
      return;
    }
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onerror = () => openFailed(request.error ?? new Error('Could not open the ally team database'));
    request.onsuccess = () => {
      const db = request.result;
      hasOpenedDatabase = true;
      db.onclose = forgetConnection;
      db.onversionchange = () => {
        db.close();
        forgetConnection();
      };
      resolve(db);
    };
  });
  function forgetConnection() {
    if (connection === opening) connection = undefined;
  }
  connection = opening;
  void opening.catch(forgetConnection);
  return opening;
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
