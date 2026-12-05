import { readFile, readdir, writeFile } from 'node:fs/promises';

const appRoot = new URL('../app/', import.meta.url);
const read = path => readFile(new URL(path, appRoot), 'utf8');
const [html, styles, vendor, vendorLicense, audio, app, credits, fades, fadesLicense, effects, timeline, transport, peaks, zip, zipLicense, dawProject, mixEngine, automation, canonDemoCode, projectFile, limits, songKitCode, arrangerCode, arrangerModelCode, modelProviders, vocalCode] = await Promise.all([
  read('index.html'), read('styles.css'), read('vendor/midi.js'), read('vendor/midi.LICENSE'),
  read('audio.js'), read('app.js'), read('credits.html'), read('vendor/waveform-fades.js'), read('vendor/waveform-playlist.LICENSE'),
  read('effects.js'), read('timeline.js'), read('transport.js'),
  read('vendor/waveform-peaks.js'), read('vendor/fflate.js'), read('vendor/fflate.LICENSE'), read('dawproject.js'), read('mix-engine.js'), read('automation.js'), read('canon-demo.js'), read('project-file.js'), read('project-limits.js'), read('instrument-kits.js'), read('agent/arranger.js'), read('agent/arranger-model.js'), read('agent/model-providers.js'), read('agent/vocal-repair.js'),
]);
const filenames = (await readdir(new URL('assets/', appRoot))).filter(name => /\.(mid|mp3|flac|wav)$/i.test(name));
const assets = Object.fromEntries(await Promise.all(filenames.map(async filename => [
  filename, (await readFile(new URL(`assets/${filename}`, appRoot))).toString('base64'),
])));
const creditPanel = credits.match(/<article[\s\S]*?<\/article>/)?.[0];
if (!creditPanel) throw new Error('Missing credits');
const safeScript = script => script.replace(/<\/script/gi, '<\\/script');
const inlineModule = script => safeScript(script.replace(/^import [^\n]+\n/gm, '').replace(/^export /gm, ''));
const portable = html
  .replace('<link rel="stylesheet" href="./styles.css">', () => `<style>\n${styles}\n</style>`)
  .replace('<script defer src="./vendor/midi.js"></script>', () => `<script>\n/*\n${vendorLicense}\n*/\n${safeScript(vendor.replace(/\/\/# sourceMappingURL=.*$/m, ''))}\n</script>`)
  .replace('<script defer src="./vendor/fflate.js"></script>', () => `<script>\n/*\n${zipLicense}\n*/\n${safeScript(zip)}\n</script>`)
  .replace(/^[ \t]*<script type="module" src="\.\/app\.js"><\/script>\r?\n/m, '')
  .replace('class="brand" href="./"', 'class="brand" href="#"')
  .replace('href="./credits.html"', 'href="#credits"')
  .replace('</main>', () => `${creditPanel.replace(/<a href="\.\/vendor\/[^"/]+\.LICENSE">[^<]*<\/a>/g, '')}</main>`)
  .replace('</body>', () => `<script>\nglobalThis.embeddedAssets = ${JSON.stringify(assets)};\n/*\n${fadesLicense}\n*/\n${[limits, fades, peaks, effects, mixEngine, audio, timeline, transport, automation, dawProject, canonDemoCode, arrangerModelCode, modelProviders, arrangerCode, vocalCode, projectFile, songKitCode, app].map(inlineModule).join('\n')}\n</script>\n</body>`);
await writeFile(new URL('../Tabletop%20Melody.html', import.meta.url), portable, 'utf8');
