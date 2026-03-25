# @aarden/status-widget

[![CI](https://github.com/aarden/status-sensor/actions/workflows/ci.yml/badge.svg)](https://github.com/aarden/status-sensor/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@aarden/status-sensor)](https://www.npmjs.com/package/@aarden/status-sensor)
[![license](https://img.shields.io/npm/l/@aarden/status-sensor)](./LICENSE)

A minimal, embeddable progress signal for browser and server. No framework. No dependencies. ~4KB minified.

---

Unresponsive interfaces cause real damage — duplicate form submissions, double database entries, cascaded re-requests across a network mesh, abandoned sessions. `@aarden/status-sensor` sits between the user and that silence.

It shows up only when work takes longer than 900ms. If everything resolves faster, nothing is ever shown. When it does appear, it tells the visitor what's true: something is happening, and here's how far along it is. When it finishes — green, yellow, or red — it fades out and disappears.

**Embed it at page-zero.** Drop the minified build into any server-side template — PHP, ASP, JSX, or any preprocessor that splices buffers into responses. No separate HTTP request. Active before your framework loads, before hydration, before your JS bundle arrives. Visitors see a signal from the first byte.

The overlay also physically blocks interaction with the page underneath via `pointerEvents: all` — this is the double-submission prevention made tangible, not just visual.

---

## Install

```bash
npm install @aarden/status-widget
```

Or embed directly in any HTML page — no build step needed:

```html
<script src="https://cdn.jsdelivr.net/npm/@aarden/status-widget/packed/status-widget.minesm.mjs"></script>
```

---

## Quick start — browser

```js
import { Widget } from '@aarden/status-widget/client';

const busy = Widget('status-sensor');
busy.invoke();

// Attach to anything — images, iframes, XHR, promises, video
busy.attend(document.querySelector('img.hero'));
busy.attend(fetch('/api/data'));
busy.attend(myXhrInstance);
```

That's it. The overlay appears after 900ms if work is still in progress, then fades out green/amber/red based on outcome.

---

## Quick start — server

```js
import { Widget } from '@aarden/status-sensor/server';

const busy = Widget('status-sensor', { label: 'Building…' });
busy.invoke();

// Attach to Node.js objects
busy.attend(childProcess);
busy.attend(readableStream);
busy.attend(eventEmitter);
busy.attend(httpRequest);
busy.attend(somePromise);
```

Output in a TTY:

```
⠸ Building… 42%
✓ Building… [pass]
```

---

## Themes

### Browser: `gear` (default)

SVG gear with 10 segments. Segments fill as jobs progress. Spins counter-clockwise while idle, stops once progress is detected.

```js
Widget('status-sensor', { theme: 'gear', size: '5rem' })
```

### Browser: `slab`

Horizontal SVG bar with 10 fill blocks. Fills left-to-right.

```js
Widget('status-sensor', { theme: 'slab' })
```

### Server: `braille` (default)

10-frame braille spinner with ANSI colour output.

```js
Widget('status-sensor', { theme: 'braille', label: 'Compiling' })
```

### Server: `slab`

UTF-8 block fill bar — works on any Linux terminal.

```
[████████▌            ] 40%
```

```js
Widget('status-sensor', { theme: 'slab', slabWidth: 20 })
```

---

## Stat grid

Opt-in text overlay that streams job names and progress. Active jobs stream on one side, finished/failed on the other.

**Browser:**

```js
Widget('status-sensor', {
  text: {
    show   : true,
    layout : 'vertical',   // 'vertical' | 'horizontal'
  }
})
```

`vertical` — active jobs above the gear/slab, done jobs below.  
`horizontal` — active jobs left, done jobs right.

**Server:**

```js
Widget('status-sensor', {
  text: {
    show   : true,
    layout : 'ltr',   // 'ltr' | 'rtl'
  }
})
```

---

## Custom event maps

Override the default native event → driver event mapping for any target:

```js
// Browser
busy.attend(myElement, {
  events: { init: 'start', step: 'progress', done: 'finish', fail: 'abort' }
})

// Server
busy.attend(myEmitter, {
  events: { done: 'close', fail: 'error' }  // partial — unspecified use defaults
})
```

Partial maps merge over defaults. You only need to specify what differs.

---

## Normaliser functions

When a `step` payload needs converting to a 0–1 float:

```js
// Browser — XHR with custom byte counting
busy.attend(xhr, {
  normalise: (e) => e.loaded / e.total
})

// Server — build process emitting file counts
busy.attend(buildProcess, {
  events   : { step: 'progress' },
  normalise: (count) => count / totalFiles
})
```

---

## Full API reference

### Common (driver)

| Method | Description |
|---|---|
| `invoke()` | Start the sensor |
| `notify(key, value)` | Register or update a job (value: 0–1) |
| `finish()` | Gracefully conclude — determines outcome |
| `remove()` | Instant teardown, no outcome |
| `adjust(opts)` | Live config update |
| `status(key?)` | Returns job value or overall average |
| `vacuum()` | Clear all jobs and listeners |
| `unhook(key)` | Remove one job cleanly mid-flight |
| `couple(key, socket)` | Bind a custom socket to a job |
| `patrol(...args)` | Environment-specific polling |

### Browser only

| Method | Description |
|---|---|
| `attend(target, opts?)` | Wrap a DOM/browser object and attach to a job |

Supported types: `HTMLImageElement`, `HTMLIFrameElement`, `HTMLVideoElement`, `HTMLAudioElement`, `XMLHttpRequest`, `Promise`.

### Server only

| Method | Description |
|---|---|
| `attend(target, opts?)` | Wrap a Node.js object and attach to a job |

Supported types: `EventEmitter`, `ChildProcess`, `stream.Readable`, `http.ClientRequest`, `Promise`.

---

## Socket protocol

`couple(key, socket)` is the driver primitive. You can use it directly for custom integrations. A socket is any object satisfying:

```js
{
  on(event: string, fn: Function): void   // subscribe
  off(event: string, fn: Function): void  // unsubscribe

  // Optional — for already-settled detection:
  value?:  number   // 0–1, if already known
  failed?: boolean  // if already failed
}
```

The four driver events your socket should emit:

| Event | Meaning | Payload |
|---|---|---|
| `init` | Job is alive — bumps value off zero | — |
| `step` | Progress update | `number` 0–1 (or raw, with `normalise`) |
| `done` | Completed successfully | — |
| `fail` | Failed | — |

Example custom socket:

```js
class MySocket {
  constructor(thing) {
    this._emitter = new EventTarget();
    thing.onprogress = (pct) => this._emit('step', pct / 100);
    thing.oncomplete = ()    => this._emit('done');
    thing.onerror    = ()    => this._emit('fail');
  }
  on(ev, fn)  { this._emitter.addEventListener(ev, e => fn(e.detail)); }
  off(ev, fn) { this._emitter.removeEventListener(ev, fn); }
  _emit(ev, detail) { this._emitter.dispatchEvent(new CustomEvent(ev, { detail })); }
}

busy.couple('my-thing', new MySocket(myThing));
```

---

## Config reference

| Option | Default | Description |
|---|---|---|
| `theme` | `'gear'` / `'braille'` | Visual theme |
| `stallMs` | `9000` | Ms of no progress before marking a job failed |
| `tickMs` | `80` | Tick interval in ms |
| `fadeIn` | `900` | Ms before overlay appears (browser only) |
| `fadeOut` | `200` | Ms to fade out after completion (browser only) |
| `size` | `'5rem'` | Gear/slab size (browser only) |
| `tintbg` | `'rgba(20,20,22,0.82)'` | Overlay background (browser only) |
| `tintfg` | `'#a0a4ab'` | Gear/slab colour (browser only) |
| `label` | `''` | Label text (server only) |
| `slabWidth` | `20` | Slab bar width in chars (server only) |
| `text` | `null` | Stat grid config `{ show, layout }` — null = disabled |

---

## Running tests

```bash
# All tests
npm test

# Individual suites
npm run test:driver   # isomorphic core (node:test, zero deps)
npm run test:client   # browser sensor  (DOM mock shim)
npm run test:server   # server sensor   (node:test, zero deps)
```

Tests use Node's built-in `node:test` runner — no test framework to install.

Current coverage: **129 tests, 0 failures** across driver, client, and server.

---

## Embedding in server-side templates

The IIFE build is designed to be inlined. In PHP:

```php
<script>
<?= file_get_contents(__DIR__ . '/vendor/status-sensor.min.js') ?>
  const busy = new Widget['status-sensor']();
  busy.invoke();
  busy.attend(document.querySelector('img.splash'));
</script>
```

In Aarden (auto-cached buffer splicing):

```aarden
@splice('node_modules/@aarden/status-sensor/dist/status-sensor.min.js')
```

Subsequent requests to the same file are served from memory — Redis-fast, no disk reads.

---

## Contributing

Issues and PRs welcome at [github.com/aarden/status-sensor](https://github.com/aarden/status-sensor).

Please run `npm test` before submitting a PR. The CI matrix covers Node 18, 20, and 22.

---

## License

MIT — see [LICENSE](./LICENSE).
