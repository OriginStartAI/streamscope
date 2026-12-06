/**
 * Deterministic synthetic SSE scenarios.
 * Everything is generated locally from a seed; no network calls.
 */

export const DEFAULT_FAULTS = {
  splitUtf8: false,
  crlf: false,
  heartbeat: false,
  emptyChoices: false,
  delayedFirst: false,
  truncate: false,
  errorEvent: false,
  missingDone: false,
};

function mulberry32(seed) {
  let a = Number(seed) >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sseBlock(lines, separator) {
  return lines.join(separator) + separator + separator;
}

function buildTextSegments(faults, seed) {
  const rng = mulberry32(seed);
  const separator = faults.crlf ? '\r\n' : '\n';
  const segments = [];
  let cursor = 0;

  const add = (lines) => {
    const text = sseBlock(lines, separator);
    const at = cursor + Math.floor(rng() * 20);
    segments.push({ at_ms: at, text });
    cursor += 80;
  };

  if (faults.heartbeat) {
    add([': heartbeat']);
  }

  add([
    `data: {"id":"chatcmpl-synthetic","object":"chat.completion.chunk","choices":[{"delta":{"role":"assistant"}}]}`,
  ]);
  add(['data: {"choices":[{"delta":{"content":"Synthetic "}}]}']);
  add(['data: {"choices":[{"delta":{"content":"stream 流 "}}]}']);
  add(['data: {"choices":[{"delta":{"content":"with a broken "}}]}']);

  if (faults.emptyChoices) {
    add(['data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":6}}']);
  }

  add(['data: {"choices":[{"delta":{"content":"chunk."}}]}']);

  if (faults.errorEvent) {
    add(['event: error', 'data: {"error":{"message":"synthetic upstream failure"}}']);
  }

  if (!faults.missingDone) {
    add(['data: [DONE]']);
  }

  if (faults.truncate) {
    const last = segments[segments.length - 1];
    last.text = last.text.slice(0, Math.max(1, Math.floor(last.text.length * 0.55)));
  }

  if (faults.delayedFirst) {
    for (const segment of segments) segment.at_ms += 900;
  }

  return segments;
}

function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function findUtf8Split(bytes) {
  // U+6D41 (流) = E6 B5 81; split right after the first byte of that sequence.
  for (let index = 0; index < bytes.length - 2; index += 1) {
    if (bytes[index] === 0xe6 && bytes[index + 1] === 0xb5 && bytes[index + 2] === 0x81) {
      return index + 1;
    }
  }
  return Math.max(1, Math.floor(bytes.length / 2));
}

function buildChunks(segments, faults) {
  const encoder = new TextEncoder();
  const chunks = [];

  if (faults.splitUtf8) {
    const all = concatBytes(segments.map((segment) => encoder.encode(segment.text)));
    const cut = findUtf8Split(all);
    const firstAt = segments.length ? segments[0].at_ms : 0;
    const total = segments.length ? segments[segments.length - 1].at_ms + 80 : 80;
    const secondAt = Math.max(firstAt + 1, Math.floor((firstAt + total) / 2));
    chunks.push({ at_ms: firstAt, bytes: all.slice(0, cut) });
    chunks.push({ at_ms: secondAt, bytes: all.slice(cut) });
    return chunks;
  }

  for (const segment of segments) {
    chunks.push({ at_ms: segment.at_ms, bytes: encoder.encode(segment.text) });
  }
  return chunks;
}

export function createScenario(options = {}) {
  const seed = Number.isFinite(Number(options.seed)) ? Number(options.seed) : 7;
  const faults = { ...DEFAULT_FAULTS, ...(options.faults ?? {}) };
  const segments = buildTextSegments(faults, seed);
  const chunks = buildChunks(segments, faults);
  const totalMs = chunks.length ? chunks[chunks.length - 1].at_ms + 80 : 0;
  return {
    version: 1,
    id: 'synthetic-sse',
    name: 'Synthetic OpenAI-style stream',
    synthetic: true,
    seed,
    faults,
    segments,
    chunks,
    total_ms: totalMs,
  };
}

/** Exportable scenario description (no Uint8Array; re-derivable from segments). */
export function scenarioToJson(scenario) {
  return {
    version: 1,
    id: 'synthetic-sse',
    name: scenario.name,
    synthetic: true,
    seed: scenario.seed,
    faults: { ...scenario.faults },
    segments: scenario.segments.map((segment) => ({ at_ms: segment.at_ms, text: segment.text })),
  };
}

export function scenarioFromJson(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1) {
    throw new Error('Unsupported scenario: expected version 1');
  }
  if (!Array.isArray(raw.segments) || raw.segments.length === 0) {
    throw new Error('Scenario has no segments');
  }
  if (raw.segments.length > 2000) {
    throw new Error('Scenario too large: more than 2000 segments');
  }
  const faults = { ...DEFAULT_FAULTS, ...(raw.faults ?? {}) };
  const segments = raw.segments.map((segment, index) => {
    if (!segment || typeof segment.text !== 'string') {
      throw new Error(`Invalid segment at index ${index}`);
    }
    return {
      at_ms: Number.isFinite(Number(segment.at_ms)) ? Number(segment.at_ms) : index * 80,
      text: segment.text.slice(0, 200_000),
    };
  });
  const chunks = buildChunks(segments, faults);
  const totalMs = chunks.length ? chunks[chunks.length - 1].at_ms + 80 : 0;
  return {
    version: 1,
    id: 'imported-scenario',
    name: String(raw.name || 'Imported scenario'),
    synthetic: false,
    seed: Number(raw.seed) || 0,
    faults,
    segments,
    chunks,
    total_ms: totalMs,
  };
}
