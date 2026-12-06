import test from 'node:test';
import assert from 'node:assert/strict';

import { decodeUtf8Chunks, parseSse, parseSseWithPending, analyzeStream } from '../src/sse.js';
import { createScenario, scenarioToJson, scenarioFromJson, DEFAULT_FAULTS } from '../src/scenario.js';
import { toRunLensTrace } from '../src/exporters.js';

function scenarioText(scenario) {
  return decodeUtf8Chunks(scenario.chunks.map((chunk) => chunk.bytes));
}

test('splitting a multibyte UTF-8 sequence across chunks still decodes', () => {
  const bytes = new TextEncoder().encode('a流b');
  const chunks = [bytes.slice(0, 2), bytes.slice(2)];
  assert.equal(decodeUtf8Chunks(chunks), 'a流b');
});

test('scenario splitUtf8 actually cuts inside the Chinese character', () => {
  const scenario = createScenario({ seed: 3, faults: { splitUtf8: true } });
  assert.equal(scenario.chunks.length, 2);
  const first = scenario.chunks[0].bytes;
  assert.equal(first[first.length - 1], 0xe6);
  assert.equal(scenarioText(scenario), decodeUtf8Chunks(scenario.chunks.map((chunk) => chunk.bytes)));
});

test('SSE parser handles multi-line data, comments, id and retry', () => {
  const body = ': ping\r\nevent: delta\r\nid: 42\r\nretry: 1500\r\ndata: first\r\ndata: second\r\n\r\n';
  const events = parseSse(body);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'delta');
  assert.equal(events[0].id, '42');
  assert.equal(events[0].retry, 1500);
  assert.equal(events[0].data, 'first\nsecond');
});

test('empty data field is preserved', () => {
  const events = parseSse('data:\n\ndata: x\n\n');
  assert.equal(events.length, 2);
  assert.equal(events[0].data, '');
  assert.equal(events[1].data, 'x');
});

test('empty choices block is detected and does not crash', () => {
  const scenario = createScenario({ faults: { emptyChoices: true } });
  const analysis = analyzeStream(scenarioText(scenario));
  assert.equal(analysis.flags.emptyChoices, true);
  assert.ok(analysis.text.includes('Synthetic'));
});

test('missing DONE and error events are detected', () => {
  const scenario = createScenario({ faults: { missingDone: true, errorEvent: true } });
  const analysis = analyzeStream(scenarioText(scenario));
  assert.equal(analysis.flags.missingDone, true);
  assert.equal(analysis.flags.errorEvent, true);
  assert.equal(analysis.flags.done, false);
});

test('truncated scenario is flagged and loses DONE', () => {
  const scenario = createScenario({ faults: { truncate: true } });
  const analysis = analyzeStream(scenarioText(scenario), { truncated: true });
  assert.equal(analysis.flags.truncated, true);
  assert.equal(analysis.flags.done, false);
  assert.equal(analysis.flags.pending, true);
});

test('unterminated trailing block stays pending and is not dispatched', () => {
  assert.equal(parseSse('data: x').length, 0);
  const strict = parseSseWithPending('data: x');
  assert.equal(strict.events.length, 0);
  assert.equal(strict.pending, 'data: x');
  assert.equal(parseSse('data: x', { final: true }).length, 1);
  assert.equal(analyzeStream('data: x').flags.pending, true);
});

test('splitUtf8 + delayedFirst keeps the first chunk delayed', () => {
  const scenario = createScenario({ seed: 3, faults: { splitUtf8: true, delayedFirst: true } });
  assert.equal(scenario.chunks.length, 2);
  assert.ok(scenario.chunks[0].at_ms >= 900, 'first chunk must keep the delay');
  assert.ok(scenario.chunks[1].at_ms > scenario.chunks[0].at_ms);
  assert.equal(scenarioText(scenario), decodeUtf8Chunks(scenario.chunks.map((chunk) => chunk.bytes)));
});

test('combined faults keep their individual semantics', () => {
  const scenario = createScenario({
    seed: 11,
    faults: { splitUtf8: true, delayedFirst: true, emptyChoices: true, crlf: true, heartbeat: true },
  });
  const analysis = analyzeStream(scenarioText(scenario));
  assert.equal(analysis.flags.emptyChoices, true);
  assert.equal(analysis.flags.pending, false);
  assert.ok(analysis.text.includes('Synthetic'));
  assert.ok(scenario.chunks[0].at_ms >= 900);
});

test('scenario generation is deterministic for the same seed and faults', () => {
  const a = createScenario({ seed: 99, faults: { ...DEFAULT_FAULTS, heartbeat: true } });
  const b = createScenario({ seed: 99, faults: { ...DEFAULT_FAULTS, heartbeat: true } });
  assert.deepEqual(
    a.chunks.map((chunk) => Array.from(chunk.bytes)),
    b.chunks.map((chunk) => Array.from(chunk.bytes)),
  );
  assert.deepEqual(a.segments, b.segments);
});

test('scenario JSON round-trips to identical chunks', () => {
  const original = createScenario({ seed: 5, faults: { crlf: true, emptyChoices: true } });
  const restored = scenarioFromJson(scenarioToJson(original));
  assert.deepEqual(
    restored.chunks.map((chunk) => Array.from(chunk.bytes)),
    original.chunks.map((chunk) => Array.from(chunk.bytes)),
  );
  assert.equal(restored.synthetic, false);
});

test('RunLens trace has v1 shape and unique ids', () => {
  const scenario = createScenario({ faults: { errorEvent: true } });
  const analysis = analyzeStream(scenarioText(scenario));
  const trace = toRunLensTrace(scenario, analysis);
  assert.equal(trace.version, 1);
  assert.equal(trace.synthetic, true);
  assert.ok(Array.isArray(trace.events) && trace.events.length >= 3);
  const ids = trace.events.map((event) => event.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const event of trace.events) {
    assert.equal(typeof event.start_ms, 'number');
    assert.equal(typeof event.duration_ms, 'number');
    assert.ok(event.duration_ms >= 0);
  }
});
