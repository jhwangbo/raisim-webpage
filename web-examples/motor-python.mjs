import {loadPyodide} from './pyodide.mjs';

export async function motorPython() {
  const archive = fetch(new URL('./motor.zip', import.meta.url), {cache: 'no-cache'}).then(async response => {
    if (!response.ok) throw Error('Could not load the motor solver.');
    return response.arrayBuffer();
  });
  const py = await loadPyodide({indexURL: new URL('./', import.meta.url).href});
  await py.loadPackage(['numpy', 'scipy']);
  py.unpackArchive(await archive, 'zip');
  return py;
}
