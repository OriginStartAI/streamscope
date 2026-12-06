# StreamScope

A local SSE fault lab. Watch raw bytes, SSE events, and decoded text side by side, then break the stream on purpose to see where a parser fails.

- No account, no API key, no uploads.
- Every sample is synthetic and generated in your browser.
- Deterministic scenarios: the same seed always produces the same chunks.

![StreamScope desktop](docs/screenshots/desktop.png)

## Try it

```bash
npm install
npm run dev
```

Open the printed local URL, pick a scenario, and press Play. Use the fault switches to split UTF-8 across chunks, insert empty `choices` usage-only chunks, truncate a stream, emit an error event, or omit `[DONE]`.

## Test

```bash
npm test
npm run check
npm run build
```

## What it does

- Decodes a synthetic OpenAI-style byte stream with a streaming UTF-8 decoder.
- Parses SSE blocks (multi-line `data:`, comments, `event:`, `id:`, `retry:`).
- Strict streaming: a block without a terminating blank line stays in a pending buffer and is never dispatched as a complete event. Full-text analysis is opt-in with `parseSse(text, { final: true })`. [Details](docs/strict-streaming.md).
- Shows first-chunk latency and total simulated time; values are labeled simulated.
- Detects common failures: empty `choices`, error events, missing `[DONE]`, truncated payloads.
- Exports the scenario as JSON, and exports a synthetic RunLens v1 trace.

## Limits

- It does not proxy a real API, capture browser traffic, or adapt arbitrary vendor logs.
- Timings are simulated from the scenario definition, not measured network latency.
- Imported files are parsed as text/JSON only; HTML is never rendered.

## License

MIT.
