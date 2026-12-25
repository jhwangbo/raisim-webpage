// Classic worker so the Python runtime can load its Emscripten bootstrap with importScripts.
const runtime = (async () => {
  const {motorPython} = await import('./motor-python.mjs');
  const py = await motorPython();
  let mesher;
  async function kernel() {
    if (!mesher) {
      mesher = await import('./fem-mesher-worker.mjs');
      self.onmessage = null;
    }
    return mesher;
  }
  py.registerJsModule('motor_worker', {
    send(packet) {
      const bytes = packet.toJs();
      self.postMessage({bytes}, [bytes.buffer]);
    },
    async mesh(surface, edge) {
      const data = await (await kernel()).meshRfs(new TextEncoder().encode(surface), edge);
      return new TextDecoder().decode(data);
    },
  });
  const solve = py.runPython('from motor_workbench.browser import solve\nsolve');
  let loaded = '';
  return async ({request, source}) => {
    if (source && source.path !== loaded) {
      const {files, folder, path} = source;
      if (loaded) {
        const old = loaded.split('/').slice(0, 3).join('/');
        for (const f of py.FS.readdir(old)) if (f !== '.' && f !== '..') py.FS.unlink(old + '/' + f);
        py.FS.rmdir(old);
        loaded = '';
      }
      py.FS.mkdirTree(folder);
      for (const file of files) py.FS.writeFile(folder + '/' + file.name, new Uint8Array(await file.arrayBuffer()));
      if (folder !== path) {
        const {readCadSurface, encodeCadSurface} = await kernel();
        const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
        const parts = await readCadSurface(py.FS.readFile(path), ext, .001, .00001, true);
        const vertices = parts.reduce((n, part) => n + part.vertices.length / 3, 0);
        const faces = parts.reduce((n, part) => n + part.faces.length / 3, 0);
        if (parts.length > 512 || vertices > 1_000_000 || faces > 1_000_000)
          throw Error('Export only the active parts. Use at most 512 solids and one million surface triangles.');
        py.FS.writeFile(path.slice(0, -ext.length) + '.rfs', encodeCadSurface(parts));
      }
      loaded = path;
    }
    await solve(request);
  };
})();
self.addEventListener('message', async ({data}) => {
  try { await (await runtime)(data); }
  catch (error) { self.postMessage({error: error.message || String(error)}); }
});
