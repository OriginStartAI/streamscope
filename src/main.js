import { createScenario, scenarioToJson, scenarioFromJson } from './scenario.js';
import { decodeUtf8Chunks, analyzeStream } from './sse.js';
import { toRunLensTrace } from './exporters.js';

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const PRESETS = {
  baseline: {},
  'utf8-split': { splitUtf8: true },
  'empty-choices': { emptyChoices: true },
  truncated: { truncate: true },
  'error-event': { errorEvent: true },
  'no-done': { missingDone: true },
  'heartbeat-crlf': { heartbeat: true, crlf: true },
  'all-faults': {
    splitUtf8: true, crlf: true, heartbeat: true, emptyChoices: true,
    delayedFirst: true, truncate: true, errorEvent: true, missingDone: true,
  },
};

const state = {
  scenario: null,
  elapsed: 0,
  playing: false,
  raf: 0,
  startedAt: 0,
  imported: false,
  analysis: null,
};

function faultsFromUi() {
  const faults = {};
  for (const input of document.querySelectorAll('#faults input[data-fault]')) {
    faults[input.dataset.fault] = input.checked;
  }
  return faults;
}

function setFaults(faults) {
  for (const input of document.querySelectorAll('#faults input[data-fault]')) {
    input.checked = Boolean(faults[input.dataset.fault]);
  }
}

function rebuild({ keepElapsed = false } = {}) {
  const seed = Number($('#seed').value) || 7;
  state.scenario = createScenario({ seed, faults: faultsFromUi() });
  if (!keepElapsed) state.elapsed = 0;
  state.playing = false;
  cancelAnimationFrame(state.raf);
  render();
  updatePlayButton();
}

function revealedChunks() {
  const elapsed = state.elapsed;
  return state.scenario.chunks.filter((chunk) => chunk.at_ms <= elapsed);
}

function render() {
  if (!state.scenario) return;
  const chunks = revealedChunks();
  const bytes = chunks.map((chunk) => chunk.bytes);
  const text = decodeUtf8Chunks(bytes);
  const analysis = analyzeStream(text, { final: false, truncated: state.scenario.faults.truncate });
  state.analysis = analysis;

  renderBytes(chunks);
  renderEvents(analysis);
  renderText(analysis);
  renderMetrics(chunks, analysis);
  $('#foot-state').textContent =
    `${state.playing ? 'playing' : state.elapsed >= state.scenario.total_ms ? 'complete' : 'paused'} · seed ${state.scenario.seed} · ${state.imported ? 'imported' : 'synthetic'}`;
}

function renderBytes(chunks) {
  const container = $('#bytes');
  $('#bytes-meta').textContent = `${chunks.length} / ${state.scenario.chunks.length} chunks`;
  if (!chunks.length) {
    container.innerHTML = '<div class="meta">Press Play or Step to reveal bytes.</div>';
    return;
  }
  container.innerHTML = chunks.map((chunk, index) => {
    const bytes = chunk.bytes;
    const hex = Array.from(bytes.slice(0, 28)).map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const more = bytes.length > 28 ? ' …' : '';
    const preview = decodeUtf8Chunks([bytes]).replace(/\n/g, '⏎').replace(/\r/g, '␍');
    const split = bytes.length && bytes[bytes.length - 1] >= 0xc0
      ? '<span class="split-mark"> ␦ split</span>'
      : '';
    return `
      <div class="byte-chunk">
        <div class="chunk-head"><span>chunk ${index + 1} · ${chunk.at_ms} ms</span><span>${bytes.length} B</span></div>
        <pre>${hex}${more}</pre>
        <div class="preview">${esc(preview)}${split}</div>
      </div>`;
  }).join('');
}

function eventClass(event) {
  if (event.event === 'error') return 'error';
  if (event.data.trim() === '[DONE]') return 'done';
  try {
    const payload = JSON.parse(event.data);
    if (Array.isArray(payload.choices) && payload.choices.length === 0) return 'empty';
  } catch { /* not JSON */ }
  return '';
}

function prettyData(data) {
  const trimmed = data.trim();
  if (trimmed === '[DONE]') return '[DONE]';
  try {
    const payload = JSON.parse(trimmed);
    const text = JSON.stringify(payload, null, 2);
    return text.length > 420 ? `${text.slice(0, 420)} …` : text;
  } catch {
    return data.length > 420 ? `${data.slice(0, 420)} …` : data;
  }
}

function renderEvents(analysis) {
  const container = $('#events');
  const events = analysis.events;
  $('#events-meta').textContent = `${events.length} events${analysis.pending ? ' · 1 pending block' : ''}`;
  if (!events.length && !analysis.pending) {
    container.innerHTML = '<div class="meta">Events appear as data lines complete.</div>';
    return;
  }
  container.innerHTML = events.map((event, index) => `
    <div class="event-card ${eventClass(event)}">
      <div class="event-head">
        <span><b>${esc(event.event)}</b>${event.id ? ` · id ${esc(event.id)}` : ''}${event.retry !== undefined ? ` · retry ${esc(event.retry)}` : ''}</span>
        <span class="tag">#${index + 1}</span>
      </div>
      <pre class="event-data">${esc(prettyData(event.data))}</pre>
    </div>`).join('')
    + (analysis.pending
      ? `<div class="event-card pending">
           <div class="event-head"><span><b>pending buffer</b> · not dispatched</span><span class="tag">incomplete</span></div>
           <pre class="event-data">${esc(analysis.pending.slice(0, 400))}</pre>
         </div>`
      : '');
}

function renderText(analysis) {
  $('#text').textContent = analysis.text || '';
  $('#text-meta').textContent = `${analysis.text.length} chars`;
  const flags = analysis.flags;
  const chips = [
    flags.done ? '<span class="flag ok">DONE received</span>' : '<span class="flag bad">no [DONE]</span>',
    flags.pending ? '<span class="flag warn">unterminated block buffered</span>' : '',
    flags.emptyChoices ? '<span class="flag warn">empty choices</span>' : '',
    flags.errorEvent ? '<span class="flag bad">error event</span>' : '',
    flags.truncated ? '<span class="flag bad">truncated</span>' : '',
  ].filter(Boolean);
  $('#flags').innerHTML = chips.join('');
}

function renderMetrics(chunks, analysis) {
  const bytes = chunks.reduce((sum, chunk) => sum + chunk.bytes.length, 0);
  let firstContent = null;
  for (const chunk of chunks) {
    if (decodeUtf8Chunks([chunk.bytes]).includes('"content"')) {
      firstContent = chunk.at_ms;
      break;
    }
  }
  const metrics = [
    ['Chunks', `${chunks.length}<small> / ${state.scenario.chunks.length}</small>`],
    ['Bytes', String(bytes)],
    ['Events', String(analysis.events.length)],
    ['First content', firstContent === null ? '—' : `${firstContent}<small> ms</small>`],
    ['Total', `${state.scenario.total_ms}<small> ms</small>`],
    ['Mode', state.imported ? 'imported' : 'synthetic'],
  ];
  $('#metrics').innerHTML = metrics.map(([key, value]) => `
    <div class="metric"><div class="k">${key}</div><div class="v">${value}</div></div>`).join('');
}

function updatePlayButton() {
  $('#play').textContent = state.playing ? 'Pause' : (state.elapsed >= state.scenario.total_ms ? 'Replay' : 'Play');
}

function loop(now) {
  if (!state.playing || !state.scenario) return;
  state.elapsed = Math.min(state.scenario.total_ms, now - state.startedAt);
  render();
  if (state.elapsed >= state.scenario.total_ms) {
    state.playing = false;
    updatePlayButton();
    render();
    return;
  }
  state.raf = requestAnimationFrame(loop);
}

function togglePlay() {
  if (state.playing) {
    state.playing = false;
    cancelAnimationFrame(state.raf);
    updatePlayButton();
    render();
    return;
  }
  if (state.elapsed >= state.scenario.total_ms) state.elapsed = 0;
  state.playing = true;
  state.startedAt = performance.now() - state.elapsed;
  updatePlayButton();
  render();
  state.raf = requestAnimationFrame(loop);
}

function step() {
  state.playing = false;
  cancelAnimationFrame(state.raf);
  const next = state.scenario.chunks.find((chunk) => chunk.at_ms > state.elapsed);
  if (next) state.elapsed = next.at_ms;
  else state.elapsed = state.scenario.total_ms;
  render();
  updatePlayButton();
}

function reset() {
  state.playing = false;
  cancelAnimationFrame(state.raf);
  state.elapsed = 0;
  render();
  updatePlayButton();
}

function download(name, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportScenario() {
  download(`streamscope-scenario-${state.scenario.seed}.json`, scenarioToJson(state.scenario));
}

function exportTrace() {
  if (!state.analysis) return;
  download(`streamscope-runlens-${state.scenario.seed}.json`, toRunLensTrace(state.scenario, state.analysis));
}

async function importFile(file) {
  const status = $('#import-status');
  status.className = 'import-status';
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    status.textContent = 'File is larger than 10 MB.';
    status.classList.add('err');
    return;
  }
  try {
    const text = await file.text();
    const parsed = scenarioFromJson(JSON.parse(text));
    state.scenario = parsed;
    state.imported = true;
    state.elapsed = 0;
    state.playing = false;
    cancelAnimationFrame(state.raf);
    setFaults(parsed.faults);
    $('#seed').value = String(parsed.seed || 0);
    status.textContent = `Imported "${parsed.name}" (${parsed.chunks.length} chunks).`;
    status.classList.add('ok');
    render();
    updatePlayButton();
  } catch (error) {
    status.textContent = `Import failed: ${error.message}`;
    status.classList.add('err');
  }
}

function applyPreset(name) {
  const faults = PRESETS[name] ?? {};
  setFaults(faults);
  state.imported = false;
  rebuild();
}

function onFaultToggle() {
  const selected = $('#preset');
  const current = faultsFromUi();
  const match = Object.entries(PRESETS).find(([, faults]) => {
    const all = { splitUtf8: false, crlf: false, heartbeat: false, emptyChoices: false, delayedFirst: false, truncate: false, errorEvent: false, missingDone: false, ...faults };
    return Object.keys(all).every((key) => Boolean(all[key]) === Boolean(current[key]));
  });
  if (match) selected.value = match[0];
  else {
    if (!selected.querySelector('option[value="custom"]')) {
      const option = document.createElement('option');
      option.value = 'custom';
      option.textContent = 'Custom';
      selected.append(option);
    }
    selected.value = 'custom';
  }
  state.imported = false;
  rebuild();
}

function init() {
  state.scenario = createScenario({ seed: 7, faults: {} });
  setFaults(state.scenario.faults);
  render();
  updatePlayButton();

  $('#preset').addEventListener('change', (event) => applyPreset(event.target.value));
  $('#seed').addEventListener('change', () => { state.imported = false; rebuild(); });
  $('#play').addEventListener('click', togglePlay);
  $('#step').addEventListener('click', step);
  $('#reset').addEventListener('click', reset);
  $('#export-scenario').addEventListener('click', exportScenario);
  $('#export-trace').addEventListener('click', exportTrace);
  $('#import-file').addEventListener('change', (event) => {
    importFile(event.target.files?.[0]);
    event.target.value = '';
  });
  for (const input of document.querySelectorAll('#faults input[data-fault]')) {
    input.addEventListener('change', onFaultToggle);
  }
}

init();
