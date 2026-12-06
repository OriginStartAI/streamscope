# Strict streaming

StreamScope dispatches only blocks terminated by a blank line. A trailing block that has not been terminated stays in a **pending buffer** and is shown separately; it is never reported as a complete event.

Use `parseSseWithPending(text)` when you need both parts: it returns `{ events, pending }`. `parseSse(text)` returns only the complete events (strict by default). Full-text analysis is opt-in:

```js
parseSse(text, { final: true });            // array, includes the trailing block
parseSseWithPending(text, { final: true }); // { events, pending: '' }
```

A truncated stream therefore stays visibly incomplete instead of silently looking complete. The UI labels the pending block and adds an "unterminated block buffered" flag.

## Limits

This is a parser-level distinction, not a claim that every provider terminates its streams. Timings on the demo are simulated, and the sample data is synthetic.
