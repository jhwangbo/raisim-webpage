import {motorPython} from './motor-python.mjs';
import {fetchOk, writeModuleFile} from './viewer-examples.mjs';

function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function droppedFiles(directory) {
  const files = [];
  async function read(dir, depth) {
    const reader = dir.createReader();
    for (;;) {
      const entries = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!entries.length) break;
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isDirectory && depth < 3) await read(entry, depth + 1);
        if (entry.isFile) {
          const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
          files.push([file, entry.fullPath.slice(1)]);
          if (files.length > 10000) throw Error('Select a smaller folder containing one motor drawing.');
        }
      }
    }
  }
  await read(directory, 0);
  return files;
}

export async function installMotorWorkbench(module, canvas) {
  document.body.classList.add('motor-workbench');
  const py = await motorPython();
  for (const font of ['roboto/Roboto-Medium.ttf', 'uicons/uicons-regular-rounded-fem.ttf']) {
    const response = await fetchOk(new URL(font.split('/')[1], import.meta.url), 'the workbench font');
    writeModuleFile(module, module._rayrai_example_write_file, '/examples/rsc/fonts/' + font,
                    new Uint8Array(await response.arrayBuffer()));
  }
  const bridge = py.runPython('from motor_workbench.browser import Bindings\nBindings()');
  const session = bridge.session;
  const sources = new Map();
  let worker, sequence = 0;
  function stop() {
    worker?.terminate();
    worker = null;
  }
  function fail(error) {
    stop();
    session.process = undefined;
    session.message = error.message || String(error);
    console.error(error);
  }
  function submit(request) {
    const [project, , , path] = JSON.parse(request);
    const source = sources.get(path || project.cad?.path);
    if (!worker) {
      const solver = new Worker(new URL('./motor-worker.js', import.meta.url));
      worker = solver;
      solver.onmessage = ({data}) => {
        if (worker !== solver) return;
        if (data.error) return fail(Error(data.error));
        try { session.deliver(data.bytes); } catch (error) { fail(error); }
      };
      solver.onerror = event => { if (worker === solver) fail(event); };
      solver.onmessageerror = () => { if (worker === solver) fail(Error('Could not read the motor solution.')); };
    }
    worker.postMessage({request, source});
  }
  py.registerJsModule('motor_ui', {
    stop, submit,
    download: (name, bytes) => download(name, new Blob([bytes.toJs()])),
  });

  let screenshot;
  function onGraphics(gpu) {
    const present = gpu.present.bind(gpu);
    gpu.present = (...args) => {
      const result = present(...args);
      if (screenshot) {
        const name = screenshot;
        screenshot = undefined;
        canvas.toBlob(blob => blob ? download(name, blob) : report(Error('Screenshot failed.')));
      }
      return result;
    };
  }

  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.hidden = true;
  input.accept = '.json,.stp,.step,.igs,.iges,.stl';
  input.setAttribute('aria-label', 'Open motor project or CAD file');
  const folderInput = document.createElement('input');
  folderInput.type = 'file';
  folderInput.hidden = true;
  folderInput.webkitdirectory = true;
  folderInput.id = 'motor-folder';
  folderInput.setAttribute('aria-label', 'Open motor folder');
  document.body.append(input, folderInput);
  const dialog = document.createElement('dialog');
  dialog.className = 'confirm-download';
  dialog.innerHTML = '<h2>Reconnect project geometry</h2><p>Choose the original source. Its contents will be checked against the saved project.</p><button>Assembly</button> <button>Drawing folder</button> <button>Cancel</button>';
  document.body.append(dialog);
  let pending = '';
  function choose(folder) {
    const picker = folder ? folderInput : input;
    picker.value = '';
    picker.click();
  }
  const [assembly, drawing, cancel] = dialog.querySelectorAll('button');
  assembly.onclick = () => { dialog.close(); choose(false); };
  drawing.onclick = () => { dialog.close(); choose(true); };
  cancel.onclick = () => { pending = ''; dialog.close(); };
  dialog.oncancel = () => { pending = ''; };
  input.oncancel = folderInput.oncancel = () => { pending = ''; };
  async function importFiles(list, directory = false, paths = null) {
    if (session.process || session.preview) throw Error('Finish the current solve or import first.');
    const reconnect = pending;
    pending = '';
    let files = Array.from(list);
    let folderName;
    if (directory) {
      const names = paths || files.map(f => f.webkitRelativePath || f.name);
      const root = names[0]?.split('/')[0];
      const relative = names.map(name => name.split('/').slice(1).join('/') || name);
      const selection = JSON.parse(bridge.folder_files(JSON.stringify(relative)));
      if (selection.error) throw Error(selection.error);
      files = selection.indices.map(i => files[i]);
      if ('name' in selection)
        folderName = selection.name || (names[0]?.includes('/') ? root : 'Motor drawing');
    }
    const project = !directory && files.find(f => /\.json$/i.test(f.name));
    if (project && project.size > 1024 * 1024) throw Error('Choose a motor project JSON smaller than 1 MB.');
    const json = project ? await project.text() : reconnect;
    const data = json && JSON.parse(json);
    const solids = folderName ? files : files.filter(f => /\.(stp|step|igs|iges|stl)$/i.test(f.name));
    if (data?.cad && !solids.length) {
      pending = json;
      dialog.showModal();
      return;
    }
    let path = '';
    if (!data || data.cad) {
      if (!solids.length || solids.some(f => /[/\\\x00]/.test(f.name)))
        throw Error('Choose a STEP or IGES assembly, Motor-CAD STL folder or motor project.');
      const stl = !!folderName || solids.every(f => /\.stl$/i.test(f.name));
      if ((!stl && solids.length !== 1) || new Set(solids.map(f => f.name)).size !== solids.length)
        throw Error('Choose one assembly or one set of drawing files.');
      if (solids.reduce((sum, f) => sum + f.size, 0) > 128 * 1024 * 1024)
        throw Error('Select at most 128 MB of geometry.');
      const name = folderName || (stl ? 'Motor drawing' : 'assembly');
      const folder = '/imports/' + (++sequence) + '-' + name.replace(/[^a-zA-Z0-9_. -]/g, '_');
      path = stl ? folder : folder + '/' + solids[0].name;
      const active = session.project;
      const current = active.get('cad');
      const previous = current?.get('path');
      current?.destroy();
      active.destroy();
      for (const key of sources.keys()) if (key !== previous) sources.delete(key);
      sources.set(path, {path, folder, files: solids});
    }
    session.open_input(path, json);
  }
  const report = error => { session.message = error.message || String(error); };
  input.onchange = () => importFiles(input.files).catch(report);
  folderInput.onchange = () => importFiles(folderInput.files, true).catch(report);
  canvas.addEventListener('dragover', event => event.preventDefault());
  canvas.addEventListener('drop', event => {
    event.preventDefault();
    const entries = Array.from(event.dataTransfer.items, item => item.webkitGetAsEntry?.()).filter(Boolean);
    if (entries.some(item => item.isDirectory)) {
      if (entries.length !== 1) return report(Error('Drop a single motor folder.'));
      droppedFiles(entries[0]).then(rows => importFiles(rows.map(r => r[0]), true, rows.map(r => r[1]))).catch(report);
    } else importFiles(event.dataTransfer.files).catch(report);
  });
  globalThis.raisimMotor = {
    state: () => JSON.parse(bridge.status()),
    reference: bridge.reference, release: bridge.release, invoke: bridge.invoke, scalar: bridge.scalar,
    string: bridge.string, array: bridge.array, open: choose, importFiles,
    onGraphics, screenshot: name => { screenshot = name; },
  };
  window.addEventListener('pagehide', event => { if (!event.persisted) stop(); });
  const notices = document.createElement('a');
  notices.href = './motor-notices.txt';
  notices.textContent = 'Motor notices';
  document.querySelector('footer').append(notices);
}
