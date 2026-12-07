// Almacenamiento local (IndexedDB): proyectos, fotos y nubes resultado. Nada sale del dispositivo.
self.DB = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('nubemovil', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('projects', { keyPath: 'id', autoIncrement: true });
      const ph = d.createObjectStore('photos', { keyPath: 'id', autoIncrement: true });
      ph.createIndex('project', 'projectId');
      d.createObjectStore('results', { keyPath: 'projectId' });
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (store, mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), s = t.objectStore(store); let out;
      Promise.resolve(fn(s)).then(v => { out = v; });
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  };
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  return {
    put: (store, v) => tx(store, 'readwrite', s => req(s.put(v))),
    get: (store, k) => tx(store, 'readonly', s => req(s.get(k))),
    del: (store, k) => tx(store, 'readwrite', s => req(s.delete(k))),
    all: (store) => tx(store, 'readonly', s => req(s.getAll())),
    photos: (pid) => tx('photos', 'readonly', s => req(s.index('project').getAll(pid))).then(a => a.sort((x, y) => x.idx - y.idx)),
    async deleteProject(pid) {
      const ph = await this.photos(pid);
      await tx('photos', 'readwrite', s => Promise.all(ph.map(p => req(s.delete(p.id)))));
      await this.del('results', pid); await this.del('projects', pid);
    },
  };
})();
