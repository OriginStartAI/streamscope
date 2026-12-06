/**
 * Streaming UTF-8 decoding and SSE parsing helpers.
 * No dependencies; usable in the browser and under Node's test runner.
 */

/** Decode an array of Uint8Array chunks with a streaming UTF-8 decoder. */
export function decodeUtf8Chunks(chunks) {
  const decoder = new TextDecoder('utf-8');
  let text = '';
  for (const chunk of chunks) {
    text += decoder.decode(chunk, { stream: true });
  }
  text += decoder.decode();
  return text;
}

/**
 * Parse an SSE body into events.
 *
 * Streaming mode (default): only blocks terminated by a blank line are
 * dispatched. A trailing unterminated block is returned as `pending` and is
 * never reported as a complete event. Pass `{ final: true }` only for
 * full-text analysis, where the caller explicitly accepts the trailing block.
 */
export function parseSseWithPending(text, { final = false } = {}) {
  const body = String(text ?? '');
  const blocks = body.split(/\r?\n\r?\n/);
  const terminated = /(?:\r?\n){2}$/.test(body);

  let completeBlocks;
  let pending = '';
  if (terminated) {
    completeBlocks = blocks.filter((block) => block !== '');
  } else if (final) {
    completeBlocks = blocks;
  } else {
    pending = blocks.length ? blocks[blocks.length - 1] : '';
    completeBlocks = blocks.slice(0, -1);
  }

  const events = [];
  for (const block of completeBlocks) {
    if (block === '') continue;
    const record = {
      event: 'message',
      data: [],
      id: undefined,
      retry: undefined,
      lines: [],
      raw: block,
    };

    for (const line of block.split(/\r?\n/)) {
      if (line === '' || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      record.lines.push(line);

      if (field === 'data') record.data.push(value);
      else if (field === 'event') record.event = value;
      else if (field === 'id') record.id = value;
      else if (field === 'retry') record.retry = Number(value);
    }

    if (record.data.length === 0) continue;
    events.push({
      event: record.event,
      data: record.data.join('\n'),
      id: record.id,
      retry: record.retry,
      lines: record.lines,
      raw: record.raw,
    });
  }

  return { events, pending };
}

/** Convenience wrapper: complete events only (strict by default). */
export function parseSse(text, options = {}) {
  return parseSseWithPending(text, options).events;
}

/**
 * Inspect a decoded stream and report common failure modes.
 * Strict streaming by default: an unterminated trailing block stays pending.
 */
export function analyzeStream(text, options = {}) {
  const { events, pending } = parseSseWithPending(text, { final: Boolean(options.final) });
  const flags = {
    done: events.some((event) => event.data.trim() === '[DONE]'),
    errorEvent: events.some((event) => event.event === 'error'),
    emptyChoices: false,
    missingDone: false,
    truncated: Boolean(options.truncated),
    pending: pending.trim() !== '',
  };
  let textOut = '';

  for (const event of events) {
    if (event.data === '[DONE]') continue;
    if (event.event === 'error') continue;
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      continue;
    }
    if (!payload || typeof payload !== 'object') continue;
    if (Array.isArray(payload.choices) && payload.choices.length === 0) {
      flags.emptyChoices = true;
      continue;
    }
    const choice = Array.isArray(payload.choices) ? payload.choices[0] : undefined;
    const delta = choice?.delta ?? choice?.message;
    if (delta && typeof delta.content === 'string') textOut += delta.content;
  }

  flags.missingDone = !flags.done;
  return { events, pending, flags, text: textOut };
}
