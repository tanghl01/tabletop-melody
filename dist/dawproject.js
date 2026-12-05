import { wavFile } from './audio.js';

const xmlChars = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const escapeXml = value => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"']/g, char => xmlChars[char]);

// DAWproject 1.0. Store stereo renders so external editors can open the same takes
// without needing the original Web Audio devices or the source-sample instruments.
export async function makeDawProject(tracks, { bpm = 120, name }) {
  const utf8 = new TextEncoder();
  const members = {};
  const colors = ['#a28ad5', '#69aa96', '#d0917d'];
  const structures = [];
  const lanes = [];
  await Promise.all(tracks.map(async ({ id, label, buffer }, index) => {
    const track = `track-${id}`;
    const title = escapeXml(label);
    const path = `audio/track-${id + 1}.wav`;
    members[path] = new Uint8Array(await wavFile(buffer, { normalize: false }).arrayBuffer());
    structures[index] = `<Track id="${track}" contentType="audio" name="${title}" color="${colors[id]}">
      <Channel id="${track}-channel" role="regular" audioChannels="2" destination="main-channel">
        <Pan value="0.5" unit="normalized"/><Volume value="1" unit="linear"/>
      </Channel>
    </Track>`;
    lanes[index] = `<Lanes track="${track}"><Clips>
      <Clip time="0" duration="${buffer.duration * bpm / 60}" contentTimeUnit="seconds" playStart="0" name="${title}">
        <Audio timeUnit="seconds" channels="${buffer.numberOfChannels}" sampleRate="${buffer.sampleRate}" duration="${buffer.duration}">
          <File path="${path}"/>
        </Audio>
      </Clip>
    </Clips></Lanes>`;
  }));
  members['project.xml'] = utf8.encode(`<?xml version="1.0" encoding="UTF-8"?>
  <Project version="1.0">
    <Application name="Tabletop Melody" version="1.0"/>
    <Transport><Tempo value="${bpm}" unit="bpm"/><TimeSignature numerator="4" denominator="4"/></Transport>
    <Structure>
      <Track id="main" name="Master" contentType="audio"><Channel id="main-channel" role="master" audioChannels="2"><Volume value="1" unit="linear"/></Channel></Track>
      ${structures.join('')}
    </Structure>
    <Arrangement><Lanes timeUnit="beats">${lanes.join('')}</Lanes></Arrangement>
  </Project>`);
  members['metadata.xml'] = utf8.encode(`<?xml version="1.0" encoding="UTF-8"?><MetaData><Title>${escapeXml(name)}</Title></MetaData>`);
  return new Blob([globalThis.fflate.zipSync(members, { level: 0 })], { type: 'application/zip' });
}
