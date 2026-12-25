import {LoadProgress, confirmDownload, resolveSiteLinks, savedFilesButton} from './tool-ui.mjs';
import {exampleResources, fetchOk, parseManifest, savedFiles, writeModuleFile} from './viewer-examples.mjs';
import {limitPixelRatio, mouseFromTouch} from './touch-input.mjs';
import {ensureBrowserIsolation, loadWasmBundle, openProgramStore, requireBrowserGraphics} from './wasm-cache.mjs';
import {installFemWorkbench} from './fem-workbench.mjs';
import {graphicsName, requestedGraphics, requireGpuRendering, webglFallback} from './gpu-check.mjs';
import {printedLine, runMain} from './wasm-main.mjs';

// Runs one of raisim2Lib's rayrai examples, named by ?example=, from its unchanged source. The
// example draws on this page's canvas through WebGPU or WebGL 2 and runs on the page's main thread,
// yielding once a frame.
const byId = id => document.getElementById(id);
const canvas = byId('canvas');
const status = byId('status');
const progress = new LoadProgress(byId('loading'));
limitPixelRatio();
mouseFromTouch(canvas);

function fail(error) {
  console.error(error);
  progress.done();
  status.hidden = false;
  status.classList.add('error');
  status.textContent = (typeof error?.message === 'string' && error.message) || String(error || 'The example stopped.');
  document.body.dataset.state = 'error';
}

async function boot() {
  await ensureBrowserIsolation();
  requireBrowserGraphics();
  progress.stage('Checking the GPU');
  const requestedBackend = requestedGraphics();
  let graphics = await requireGpuRendering(globalThis, {graphics: requestedBackend});
  document.body.dataset.graphics = graphics;
  progress.done();
  const name = new URLSearchParams(location.search).get('example');
  const motor = name === 'motor_workbench';
  const listed = await (await fetchOk(new URL('./rayrai-examples.tsv', import.meta.url), 'the example list')).text();
  const example = parseManifest(listed).find(entry => entry.name === name);
  if (!example) throw Error(name ? `There is no browser example named ${name}.` : 'Name an example with ?example=.');
  document.title = `RaiSim · ${example.title}`;
  canvas.setAttribute('aria-label', `${example.title}, drawn with Rayrai`);
  let refreshSaved = () => {};
  const resources = exampleResources(import.meta.url, request => confirmDownload({...request, title: example.title}),
                                     {store: motor ? null : undefined, onSaved: () => refreshSaved()});
  let programs = Promise.resolve(null);
  refreshSaved = savedFilesButton(byId('forget-assets'), savedFiles(resources, () => programs), byId('cache-status'));
  refreshSaved();
  // Asks for the example's assets now and downloads them while the simulator loads.
  if (!motor) resources.prefetch(name);
  progress.stage('Checking the simulator version');
  const bundle = await loadWasmBundle(import.meta.url, globalThis, 'raisim-rayrai-examples', event => progress.update(event));
  const files = motor ? [] : await resources(name, progress);
  progress.stage(`Starting ${example.title}`);
  programs = openProgramStore(import.meta.url, 'raisim-rayrai-examples', bundle.version, globalThis,
                              {onSaved: () => refreshSaved()});
  programs.then(() => refreshSaved());
  const {createRayraiGraphics} = await import(bundle.graphicsUrl.href);
  const {default: create} = await import(bundle.moduleUrl.href);
  // The footer names the backend that draws, which an example's main() may create after the page starts.
  let storageShown = false;
  const showStorage = () => {
    if (!storageShown) return;
    byId('cache-status').textContent = (bundle.storage === 'reused' ? 'Using the simulator saved in this browser.' :
        bundle.storage === 'saved' ? 'Simulator saved in this browser for your next visit.' :
        'Simulator downloaded. Browser storage is unavailable.') + ` Drawing with ${graphicsName(graphics)}.`;
  };
  // The last line the example printed, which says why it stopped when it stops with an error.
  let lastLine = '';
  const keepLine = text => { lastLine = printedLine(text) || lastLine; };
  const module = await create({
    canvas,
    thisProgram: `/examples/${name}`,
    mainScriptUrlOrBlob: bundle.moduleUrl.href,
    wasmBinary: bundle.wasmBinary,
    createRayraiGraphics: async (element, memory) => {
      // WebGPU found by the GPU check may still fail to start; an address that names no backend then draws with WebGL 2 on a GPU.
      const gpu = await createRayraiGraphics(element, memory, {backend: graphics, fallback: webglFallback(requestedBackend)});
      graphics = document.body.dataset.graphics = gpu.kind;
      showStorage();
      gpu.savedPrograms = await programs;
      gpu.onError = fail;
      if (motor) globalThis.raisimMotor.onGraphics(gpu);
      return gpu;
    },
    print: text => { keepLine(text); console.log(text); },
    printErr: text => { keepLine(text); console.error(text); },
    onAbort: () => fail(new Error('The example could not continue. Reload the page to restart.')),
    locateFile: file => new URL(file, import.meta.url).href,
  });
  for (const {path, bytes} of files) writeModuleFile(module, module._rayrai_example_write_file, path, bytes);
  if (motor) {
    progress.stage('Loading the motor solver and solving the first design');
    const {installMotorWorkbench} = await import('./motor.mjs');
    await installMotorWorkbench(module, canvas);
  }
  if (name === 'rayrai_fem_workbench') installFemWorkbench(module, canvas);
  progress.done();
  storageShown = true;
  showStorage();
  document.body.dataset.state = 'running';
  canvas.focus();
  let code;
  try {
    code = await runMain(module, `/examples/${name}`, [name]);
  } catch (error) {
    if (!(error instanceof WebAssembly.Exception)) throw error;
    const [type, message] = module.getExceptionMessage(error);
    if (motor)
      throw Error(`Motor Workbench stopped (${graphicsName(graphics)}, ${type}). ${message || ''}`.trim());
    throw Error(`The example stopped: ${message || type}`);
  }
  if (code) throw Error(`The example stopped with code ${code}${lastLine ? `: ${lastLine}` : '.'}`);
  document.body.dataset.state = 'closed';
}

resolveSiteLinks(import.meta.url);
boot().catch(fail);
