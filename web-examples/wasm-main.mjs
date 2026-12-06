// Runs a program's main(argc, argv) as Emscripten's callMain would, but through the module's
// raisim_web_main export, which the module awaits (JSPI) and which runs main() on a padded stack:
// Chrome crashes the tab when it records an allocation's stack from the bottom of an awaited call's
// stack (rayrai/WebEntry.hpp). Resolves to main's exit code, also when the program calls exit(), and to 0
// when main leaves the program running (emscripten_set_main_loop, emscripten_exit_with_live_runtime).
export async function runMain(module, program, args = []) {
  const strings = [program, ...args].map(text => new TextEncoder().encode(`${text}\0`));
  const table = 4 * (strings.length + 1);
  const argv = module._malloc(table + strings.reduce((total, bytes) => total + bytes.length, 0));
  if (!argv) throw Error('The program\'s arguments do not fit in its memory.');
  const memory = new DataView(module.wasmMemory.buffer);
  let text = argv + table;
  strings.forEach((bytes, index) => {
    memory.setUint32(argv + 4 * index, text, true);
    new Uint8Array(module.wasmMemory.buffer, text, bytes.length).set(bytes);
    text += bytes.length;
  });
  memory.setUint32(argv + 4 * strings.length, 0, true);
  try {
    return await module._raisim_web_main(strings.length, argv);
  } catch (error) {
    if (error === 'unwind') return 0;
    if (error?.name === 'ExitStatus') return error.status;
    throw error;
  }
}

// A line a program printed, as a page shows it: without terminal colors and without the time and
// source location that RaiSim's log puts in brackets before it.
export function printedLine(text) {
  return String(text).replace(/\x1b\[[0-9;]*m/g, '').replace(/^\[\d{4}(?::\d{2}){5} [^\]]*\]\s*/, '').trim();
}
