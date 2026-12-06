# Why `choices[0]` crashes at the end of an OpenAI-style stream

A synthetic reproduction of a common streaming bug. No real API, no customer data.

OpenAI-style chat streams usually look like this:

```text
data: {"choices":[{"delta":{"content":"Hello"}}]}

data: {"choices":[{"delta":{"content":" world"}}]}

data: [DONE]
```

Some providers append a final usage-only chunk:

```text
data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":6}}
```

If the client does this for every chunk:

```js
const text = chunk.choices[0].delta.content;
```

it works for normal chunks and throws on the usage-only chunk, because `choices` is an empty array.

## Reproduce it locally

1. Open the StreamScope demo.
2. Choose **Usage-only empty choices**.
3. Press **Play** and watch the event list: the empty-choices chunk is highlighted.
4. The text output is fine, but a naive parser would throw on that one event.

## A defensive parser

Check the array before reading it, and treat a missing `delta` as no text:

```js
const delta = chunk.choices?.[0]?.delta;
if (typeof delta?.content === 'string') {
  output += delta.content;
}
```

Also handle:

- `data:` lines that span multiple lines (join with `\n`);
- `[DONE]` that never arrives (timeout or missing terminator);
- an `event: error` block before completion;
- a truncated final chunk.

## Limits

This is a synthetic boundary case that reproduces a general class of bug. It does not claim that every SDK or provider behaves the same way, and it does not measure real network latency. Timings in StreamScope are simulated.

Source: [StreamScope](https://github.com/OriginStartAI/streamscope).
