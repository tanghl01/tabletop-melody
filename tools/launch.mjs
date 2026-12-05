import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const appUrl = `http://127.0.0.1:${process.env.TABLETOP_PORT || 4187}/`;

async function appIsRunning() {
  try {
    const response = await fetch(new URL('api/model', appUrl), { signal: AbortSignal.timeout(800) });
    return response.ok && (await response.json()).app === 'tabletop-melody';
  } catch { return false; }
}

if (!await appIsRunning()) {
  const server = fileURLToPath(new URL('./server.mjs', import.meta.url));
  const child = spawn(process.execPath, [server], { detached: true, windowsHide: true, stdio: 'ignore' });
  let startupError;
  child.once('error', error => { startupError = error; });
  child.unref();
  const deadline = Date.now() + 8000;
  while (!await appIsRunning()) {
    if (startupError || Date.now() > deadline) {
      console.error('Tabletop Melody 无法启动。请检查 4187 端口，或从项目根目录运行 node tools/server.mjs。');
      process.exit(1);
    }
    await new Promise(resolve => setTimeout(resolve, 180));
  }
}

const browser = execFile('rundll32.exe', ['url.dll,FileProtocolHandler', appUrl], { windowsHide: true }, error => {
  if (error) { console.error(appUrl); process.exitCode = 1; }
});
browser.stdout?.resume();
