// Checks that the browser draws WebGPU on a GPU before a tool downloads its simulator. A browser that
// uses no GPU hands WebGPU a software renderer on the processor (Chrome's SwiftShader), where
// Rayrai's scenes take seconds per frame, or turns WebGPU off. Either way the page stops and explains
// how to let the browser use the GPU.

const SOFTWARE_RENDERERS = /swiftshader|llvmpipe|lavapipe|softpipe|swrast|software rasterizer|basic render driver/i;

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

// The renderer that draws WebGL, which Chrome puts on the GPU in more setups than WebGPU, or '' when
// the page cannot create a WebGL context or the browser masks the renderer's name.
export function webglRenderer(document) {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) return '';
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const name = debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) ?? '') : '';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch {
    return '';
  }
}

// What the visitor must change so that the browser draws WebGPU on the GPU: {kind, title, reason,
// steps}. kind is 'flags' when the GPU draws WebGL but not WebGPU, 'acceleration' when the browser
// uses no GPU at all, and 'browser' outside Chrome and Edge, the browsers the tools run in. Steps mark
// browser addresses and setting names between backticks.
export function gpuAdvice({adapter, renderer = '', userAgent = ''}) {
  if (!/(Chrome|Chromium|Edg)\//.test(userAgent)) {
    return {kind: 'browser', title: adapter ? 'This browser is drawing without your GPU' : 'This browser has no WebGPU',
      reason: 'The browser tools run in Chrome and Edge.',
      steps: ['Open the page in a recent Chrome or Edge, with graphics acceleration turned on.']};
  }
  const edge = /\bEdg\//.test(userAgent);
  const browser = edge ? 'Edge' : 'Chrome', scheme = edge ? 'edge' : 'chrome';
  const linux = /Linux/.test(userAgent) && !/Android|CrOS/.test(userAgent);
  const flag = (name, title) => `\`${scheme}://flags/#${name}\` (${title})`;
  const vulkan = `enable ${flag('enable-unsafe-webgpu', 'Unsafe WebGPU Support')} and ${flag('enable-vulkan', 'Vulkan')}, ` +
      `and set ${flag('use-angle', 'Choose ANGLE graphics backend')} to Vulkan.`;
  const diagnosis = `\`${scheme}://gpu\` lists what ${browser} found under Graphics Feature Status.`;
  const title = adapter ? `${browser} is drawing without your GPU` : `WebGPU is turned off in ${browser}`;
  if (renderer && !SOFTWARE_RENDERERS.test(renderer)) {
    return {kind: 'flags', title,
      reason: `Your GPU draws WebGL (${renderer}), but ${adapter ?
          'WebGPU runs on a software renderer on the processor' : 'WebGPU is turned off'}.`,
      steps: linux ? [`In ${browser}, ${vulkan}`, `Relaunch ${browser}.`] :
          [`Update ${browser} and the graphics driver, and relaunch ${browser}.`,
            `If WebGPU still does not use the GPU, enable ${flag('enable-unsafe-webgpu', 'Unsafe WebGPU Support')} ` +
            `and relaunch ${browser}.`, diagnosis]};
  }
  const webgl = renderer ? `WebGL runs on the processor: ${browser} is not using a GPU.` :
      `WebGL does not name a GPU: ${browser} may not be using one.`;
  return {kind: 'acceleration', title,
    reason: (adapter ? 'WebGPU runs on a software renderer on the processor, and ' :
        `${browser} offers no WebGPU, and `) + webgl,
    steps: [`Turn on \`Use graphics acceleration when available\` in \`${scheme}://settings/system\`.`,
      ...(linux ? [`Then ${vulkan}`] : []),
      `Install or update the graphics driver, and relaunch ${browser}. Remote desktop sessions and virtual ` +
          'machines often have no GPU: open the page on a computer with one.', diagnosis]};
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
  lead.textContent = 'The browser tools need WebGPU on a GPU. To turn it on:';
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

// Returns once the browser offers WebGPU on a GPU. Otherwise shows how to turn that on and throws:
// the browser tools do not run on a software renderer.
export async function requireGpuRendering(platform = globalThis) {
  const adapter = platform.navigator.gpu ? await findGpuAdapter(platform.navigator.gpu) : null;
  if (adapter && !isSoftwareAdapter(adapter)) return;
  const advice = gpuAdvice({adapter, renderer: webglRenderer(platform.document), userAgent: platform.navigator.userAgent});
  showGpuAdvice(advice, platform.document);
  throw Error(`${advice.title}. The browser tools need WebGPU on a GPU: follow the steps shown, then reload the page.`);
}
