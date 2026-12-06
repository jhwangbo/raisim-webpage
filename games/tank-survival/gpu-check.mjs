// Checks that the browser draws on a GPU before a tool downloads its simulator, and picks the graphics
// backend: WebGPU on a GPU, otherwise WebGL 2 on a GPU. A browser that uses no GPU hands both to a
// software renderer on the processor (Chrome's SwiftShader), where Rayrai's scenes take seconds per
// frame, or turns them off. Then the page stops and explains how to let the browser use the GPU.

const SOFTWARE_RENDERERS = /swiftshader|llvmpipe|lavapipe|softpipe|swrast|software (rasterizer|renderer)|basic render driver/i;
const GRAPHICS = Object.freeze({webgpu: 'WebGPU', webgl: 'WebGL 2'});

// The name a page shows for a backend requireGpuRendering() returned.
export function graphicsName(backend) {
  return GRAPHICS[backend];
}

// The backend the page's address asks for with graphics=webgpu or graphics=webgl, or undefined.
export function requestedGraphics(location = globalThis.location) {
  return new URLSearchParams(location?.search ?? '').get('graphics') ?? undefined;
}

// Chrome answers null while its GPU process is still starting, as for a page opened with the browser.
export async function findGpuAdapter(gpu, {seconds = 3, now = () => performance.now(),
                                           wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))} = {}) {
  for (const deadline = now() + seconds * 1000;;) {
    const adapter = await gpu.requestAdapter({powerPreference: 'high-performance'});
    if (adapter || now() >= deadline) return adapter;
    await wait(100);
  }
}

export function isSoftwareAdapter(adapter) {
  return adapter.info?.isFallbackAdapter === true;
}

function webglContext(document, kind, options) {
  try {
    return document.createElement('canvas').getContext(kind, options);
  } catch {
    return null;
  }
}

// The unmasked renderer name of context ('' when it is masked), after releasing the context.
function releasedRenderer(context) {
  let name = '';
  try {
    const debug = context.getExtension('WEBGL_debug_renderer_info');
    if (debug) name = String(context.getParameter(debug.UNMASKED_RENDERER_WEBGL) ?? '');
    context.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {}
  return name;
}

// The renderer that draws WebGL, or '' when the page cannot create a WebGL context or the browser
// masks the renderer's name.
export function webglRenderer(document) {
  const context = webglContext(document, 'webgl2') ?? webglContext(document, 'webgl');
  return context ? releasedRenderer(context) : '';
}

// Whether WebGL 2 draws on a GPU, as {gpu, renderer}. Chrome refuses a context that asks to fail on a
// major performance caveat when it would draw on the processor; a renderer whose name is a software
// renderer is refused as well. A browser that masks the name of such a context's renderer draws on a
// GPU. renderer names what draws WebGL even when that is not a GPU, or is '' when unknown.
export function findWebGlGpu(document) {
  const context = webglContext(document, 'webgl2', {failIfMajorPerformanceCaveat: true});
  if (!context) return {gpu: false, renderer: webglRenderer(document)};
  const renderer = releasedRenderer(context);
  return {gpu: !SOFTWARE_RENDERERS.test(renderer), renderer};
}

// createRayraiGraphics' fallback for a page whose address named no backend: when WebGPU, which the GPU
// check found, cannot start its device, WebGL 2 draws if the browser draws it on a GPU. None when the
// address asked for a backend.
export function webglFallback(requested, document = globalThis.document) {
  return requested ? null : () => findWebGlGpu(document).gpu ? 'webgl' : null;
}

// What the visitor must change so that the browser draws on the GPU: {kind, title, reason, need,
// steps}. adapter is WebGPU's adapter (or null), webgl whether WebGL 2 draws on a GPU and renderer
// what draws WebGL; graphics is the backend the address asks for, if any. kind is 'acceleration' when
// the browser uses no GPU at all, 'flags' when the address asks for WebGPU and only WebGL draws on the
// GPU, 'address' when the address asks for WebGL 2 and only WebGPU draws on the GPU, and 'browser'
// outside Chrome and Edge, the browsers the steps are written for. Steps mark browser addresses and
// setting names between backticks.
export function gpuAdvice({adapter, renderer = '', webgl = false, userAgent = '', graphics}) {
  const webgpu = Boolean(adapter) && !isSoftwareAdapter(adapter);
  const need = graphics ? `The address asks for ${GRAPHICS[graphics]} on a GPU (graphics=${graphics})` :
      'The browser tools need WebGPU or WebGL 2 on a GPU';
  const withoutWebGpu = 'Or open the page without `graphics=webgpu` in its address: it then draws with WebGL 2 ' +
      'on your GPU.';
  const chrome = /(Chrome|Chromium|Edg)\//.test(userAgent);
  const edge = /\bEdg\//.test(userAgent);
  const browser = !chrome ? 'this browser' : edge ? 'Edge' : 'Chrome', scheme = edge ? 'edge' : 'chrome';
  const webglReason = SOFTWARE_RENDERERS.test(renderer) ? `WebGL runs on the processor: ${browser} is not using a GPU.` :
      `WebGL 2 does not run on a GPU: ${browser} may not be using one.`;
  if (graphics === 'webgl' && webgpu) {
    return {kind: 'address', title: `${chrome ? browser : 'This browser'} draws WebGL 2 without your GPU`, need,
      reason: `${webglReason} WebGPU runs on your GPU.`,
      steps: ['Open the page without `graphics=webgl` in its address: it then draws with WebGPU.']};
  }
  if (!chrome) {
    return {kind: 'browser', title: 'This browser is drawing without your GPU', need,
      reason: 'The browser tools run in Chrome and Edge.',
      steps: ['Open the page in a recent Chrome or Edge, with graphics acceleration turned on.',
        ...(graphics === 'webgpu' && webgl ? [withoutWebGpu] : [])]};
  }
  const linux = /Linux/.test(userAgent) && !/Android|CrOS/.test(userAgent);
  const flag = (name, title) => `\`${scheme}://flags/#${name}\` (${title})`;
  const vulkan = `enable ${flag('enable-unsafe-webgpu', 'Unsafe WebGPU Support')} and ${flag('enable-vulkan', 'Vulkan')}, ` +
      `and set ${flag('use-angle', 'Choose ANGLE graphics backend')} to Vulkan.`;
  const diagnosis = `\`${scheme}://gpu\` lists what ${browser} found under Graphics Feature Status.`;
  if (graphics === 'webgpu' && webgl) {
    return {kind: 'flags', need,
      title: adapter ? `${browser} draws WebGPU without your GPU` : `WebGPU is turned off in ${browser}`,
      reason: `Your GPU draws WebGL${renderer ? ` (${renderer})` : ''}, but ${adapter ?
          'WebGPU runs on a software renderer on the processor' : 'WebGPU is turned off'}.`,
      steps: [...(linux ? [`In ${browser}, ${vulkan}`, `Relaunch ${browser}.`] :
          [`Update ${browser} and the graphics driver, and relaunch ${browser}.`,
            `If WebGPU still does not use the GPU, enable ${flag('enable-unsafe-webgpu', 'Unsafe WebGPU Support')} ` +
            `and relaunch ${browser}.`, diagnosis]), withoutWebGpu]};
  }
  return {kind: 'acceleration', title: `${browser} is drawing without your GPU`, need,
    reason: (adapter ? 'WebGPU runs on a software renderer on the processor, and ' :
        `${browser} offers no WebGPU, and `) + webglReason,
    steps: [`Turn on \`Use graphics acceleration when available\` in \`${scheme}://settings/system\`.`,
      `Install or update the graphics driver, and relaunch ${browser}. Remote desktop sessions and virtual ` +
          'machines often have no GPU: open the page on a computer with one.',
      ...(linux ? [`Optional, for faster drawing with WebGPU instead of WebGL 2: ${vulkan}`] : []), diagnosis]};
}

function marked(document, text) {
  return text.split('`').map((part, index) => {
    if (index % 2 === 0) return part;
    const code = document.createElement('code');
    code.textContent = part;
    return code;
  });
}

// Shows advice in a dialog, which its Close button removes.
export function showGpuAdvice(advice, document = globalThis.document) {
  const dialog = document.createElement('dialog');
  dialog.className = 'gpu-check';
  dialog.dataset.advice = advice.kind;
  const heading = document.createElement('h2');
  heading.textContent = advice.title;
  const reason = document.createElement('p');
  reason.textContent = advice.reason;
  const lead = document.createElement('p');
  lead.className = 'lead';
  lead.textContent = `${advice.need}. To fix this:`;
  const steps = document.createElement('ol');
  for (const step of advice.steps) {
    const item = document.createElement('li');
    item.append(...marked(document, step));
    steps.append(item);
  }
  const actions = document.createElement('div');
  actions.className = 'actions';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  close.addEventListener('click', () => dialog.close());
  actions.append(close);
  dialog.append(heading, reason, lead, steps, actions);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

// Returns the backend to draw with: 'webgpu' when the browser offers WebGPU on a GPU, otherwise
// 'webgl' when WebGL 2 draws on a GPU. graphics ('webgpu' or 'webgl', usually requestedGraphics())
// allows only that backend. Without a backend on a GPU it shows how to let the browser use the GPU
// and throws: the browser tools do not run on a software renderer.
export async function requireGpuRendering(platform = globalThis, {graphics} = {}) {
  if (graphics !== undefined && !Object.hasOwn(GRAPHICS, graphics))
    throw Error(`graphics=${graphics} names no graphics backend: use graphics=webgpu or graphics=webgl.`);
  const findAdapter = () => platform.navigator.gpu ? findGpuAdapter(platform.navigator.gpu) : null;
  let adapter = graphics === 'webgl' ? null : await findAdapter();
  if (adapter && !isSoftwareAdapter(adapter)) return 'webgpu';
  const webgl = findWebGlGpu(platform.document);
  if (webgl.gpu && graphics !== 'webgpu') return 'webgl';
  if (graphics === 'webgl') adapter = await findAdapter();
  const advice = gpuAdvice({adapter, renderer: webgl.renderer, webgl: webgl.gpu,
                            userAgent: platform.navigator.userAgent, graphics});
  showGpuAdvice(advice, platform.document);
  throw Error(`${advice.title}. ${advice.need}: follow the steps shown, then reload the page.`);
}
