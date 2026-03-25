/**
 * @aarden/status-sensor — atatus-sensor-server.mjs
 * Node.js server component. Extends StatusSensorAspect.
 *
 * Themes: 'braille' (default) | 'slab'
 * Stat grid: opt-in via cfg.text = { show: true, layout: 'ltr' | 'rtl' }
 *
 * attend(target, opts?) wraps Node.js objects into socket adapters:
 *   EventEmitter     → EventSocket
 *   ChildProcess     → ProcessSocket
 *   stream.Readable  → StreamSocket
 *   http.ClientRequest → RequestSocket
 *   Promise          → PromiseSocket
 *
 * Custom event maps:
 *   busy.attend(emitter, {
 *     events: { init: 'start', step: 'progress', done: 'finish', fail: 'abort' }
 *   })
 *
 * Normaliser for step payloads:
 *   busy.attend(proc, {
 *     events: { step: 'data' },
 *     normalise: (val) => val / totalBytes
 *   })
 */

import { StatusSensorAspect } from './status-sensor-aspect.mjs';
import { EventEmitter } from 'node:events';
import { existsSync }    from 'node:fs';

// ── ANSI ──────────────────────────────────────────────────────────────────────

const ANSI = {
  reset  : '\x1b[0m',
  grey   : '\x1b[38;5;245m',
  green  : '\x1b[38;5;78m',
  yellow : '\x1b[38;5;178m',
  red    : '\x1b[38;5;160m',
  dim    : '\x1b[2m',
};

// ── Themes ────────────────────────────────────────────────────────────────────

const BRAILLE_FRAMES = ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏'];
const SLAB_CHARS     = [' ','▁','▂','▃','▄','▅','▆','▇','█'];
const SLAB_FULL      = '█';
const SLAB_WIDTH     = 20;  // chars

function slabBar(avg, width = SLAB_WIDTH) {
  const filled  = avg * width;
  const full    = Math.floor(filled);
  const partial = filled - full;
  const partIdx = Math.round(partial * (SLAB_CHARS.length - 1));
  const partCh  = partIdx > 0 ? SLAB_CHARS[partIdx] : '';
  const empty   = width - full - (partCh ? 1 : 0);
  return SLAB_FULL.repeat(full) + partCh + ' '.repeat(Math.max(0, empty));
}

// ── TTY detection ─────────────────────────────────────────────────────────────

const isTTY = process.stdout.isTTY === true;

function ttyWrite(str) {
  if (!isTTY) return;
  process.stdout.write(str);
}

function ttyReplace(str) {
  ttyWrite('\r' + str + '\r');
}

function ttyCommit(str) {
  ttyWrite('\r' + str + '\n');
}

function ttyClear() {
  ttyWrite('\r' + ' '.repeat(80) + '\r');
}

// ── Stat grid helpers ─────────────────────────────────────────────────────────

class StatGrid {
  constructor(opts = {}) {
    this.layout  = opts.layout || 'ltr';  // 'ltr' | 'rtl'
    this.active  = [];   // lines: active jobs
    this.done    = [];   // lines: finished/failed jobs
    this._maxLines = 5;
  }

  push(key, value, failed) {
    const pct  = Math.round(value * 100);
    const tag  = failed ? 'FAIL' : value >= 1 ? 'DONE' : pct + '%';
    const line = key.slice(0, 16).padEnd(16) + ' ' + tag;
    if (value >= 1) {
      this.done.unshift(line);
      if (this.done.length > this._maxLines) this.done.pop();
      this.active = this.active.filter(l => !l.startsWith(key.slice(0,16)));
    } else {
      const idx = this.active.findIndex(l => l.startsWith(key.slice(0,16)));
      if (idx >= 0) this.active[idx] = line;
      else { this.active.unshift(line); if (this.active.length > this._maxLines) this.active.pop(); }
    }
  }

  render() {
    const left  = this.active.slice(0, 3).join(' | ');
    const right = this.done.slice(0, 3).join(' | ');
    if (this.layout === 'rtl') return (right ? right + '  ' : '') + (left || '');
    return (left ? left + '  ' : '') + (right || '');
  }
}

// ── Socket adapters ───────────────────────────────────────────────────────────

const DEFAULT_EVENTS = {
  EventEmitter   : { step: 'data',        done: 'end',   fail: 'error' },
  ChildProcess   : { step: 'stdout.data', done: 'close', fail: 'error' },
  ReadableStream : { step: 'data',  done: 'end',   fail: 'error' },
  ClientRequest  : { init: 'socket',      done: 'response', fail: 'error' },
  Promise        : {},  // handled separately
};

class BaseSocket {
  constructor() { this._emitter = new EventEmitter(); }
  on(event, fn)  { this._emitter.on(event, fn); }
  off(event, fn) { this._emitter.off(event, fn); }
  _emit(event, val) { this._emitter.emit(event, val); }
}

class PromiseSocket extends BaseSocket {
  constructor(promise) {
    super();
    this.value  = undefined;
    this.failed = undefined;
    promise.then(
      ()  => { this.value = 1; this._emit('done'); },
      ()  => { this.value = 1; this.failed = true; this._emit('fail'); }
    );
  }
}

class EventSocket extends BaseSocket {
  constructor(emitter, events = {}, normalise = null) {
    super();
    const map = Object.assign({}, DEFAULT_EVENTS.EventEmitter, events);
    this._src  = emitter;
    this._raw  = {};

    const wire = (driverEvent, nativeEvent) => {
      if (!nativeEvent) return;
      const fn = (payload) => {
        let val = payload;
        if (normalise) val = normalise(payload);
        else if (typeof payload === 'number') val = payload;
        else val = undefined;
        this._emit(driverEvent, val);
      };
      this._raw[driverEvent] = fn;
      emitter.on(nativeEvent, fn);
    };

    if (map.init) wire('init', map.init);
    if (map.step) wire('step', map.step);
    if (map.done) wire('done', map.done);
    if (map.fail) wire('fail', map.fail);

    this._map = map;
  }

  off(event, fn) {
    // Remove from our internal emitter
    this._emitter.off(event, fn);
    // If no more listeners for this driver event, remove raw listener too
    if (this._emitter.listenerCount(event) === 0 && this._raw[event]) {
      const nativeEvent = this._map[event];
      if (nativeEvent) this._src.off(nativeEvent, this._raw[event]);
      delete this._raw[event];
    }
  }
}

class ProcessSocket extends BaseSocket {
  constructor(proc, events = {}, normalise = null) {
    super();
    const map = Object.assign({}, DEFAULT_EVENTS.ChildProcess, events);

    // stdout data
    if (proc.stdout && map.step === 'stdout.data') {
      const fn = (chunk) => {
        const val = normalise ? normalise(chunk) : undefined;
        this._emit('step', val);
      };
      this._stepFn = fn;
      proc.stdout.on('data', fn);
    }

    // close — check exit code for pass/fail
    if (map.done === 'close') {
      const fn = (code) => {
        if (code === 0) this._emit('done');
        else { this.failed = true; this._emit('fail'); }
      };
      this._closeFn = fn;
      proc.on('close', fn);
    }

    if (map.fail) {
      const fn = () => { this.failed = true; this._emit('fail'); };
      this._errFn = fn;
      proc.on('error', fn);
    }

    this._proc = proc;
    this._map  = map;

    // already exited?
    if (proc.exitCode !== null) {
      this.value  = 1;
      this.failed = proc.exitCode !== 0;
    }
  }

  off(event, fn) {
    this._emitter.off(event, fn);
    if (this._emitter.listenerCount(event) === 0) {
      if (event === 'step'        && this._stepFn  && this._proc.stdout) this._proc.stdout.off('data',  this._stepFn);
      if (event === 'done'        && this._closeFn) this._proc.off('close', this._closeFn);
      if (event === 'fail'        && this._errFn)   this._proc.off('error', this._errFn);
    }
  }
}

class StreamSocket extends BaseSocket {
  constructor(stream, events = {}, normalise = null) {
    super();
    const map = Object.assign({}, DEFAULT_EVENTS.ReadableStream, events);

    const wire = (driverEvent, nativeEvent) => {
      if (!nativeEvent) return;
      const fn = (payload) => {
        const val = normalise ? normalise(payload) : undefined;
        this._emit(driverEvent, val);
      };
      this._raw = this._raw || {};
      this._raw[driverEvent] = fn;
      stream.on(nativeEvent, fn);
    };

    if (map.init) wire('init', map.init);
    if (map.step) wire('step', map.step);
    if (map.done) wire('done', map.done);
    if (map.fail) wire('fail', map.fail);

    this._stream = stream;
    this._map    = map;
    this._raw    = this._raw || {};

    // already ended?
    if (stream.destroyed || stream.readableEnded) {
      this.value = 1;
    }
  }

  off(event, fn) {
    this._emitter.off(event, fn);
    if (this._emitter.listenerCount(event) === 0 && this._raw[event]) {
      const nativeEvent = this._map[event];
      if (nativeEvent) this._stream.off(nativeEvent, this._raw[event]);
      delete this._raw[event];
    }
  }
}

class RequestSocket extends BaseSocket {
  constructor(req, events = {}) {
    super();
    const map = Object.assign({}, DEFAULT_EVENTS.ClientRequest, events);

    if (map.init) { const fn = () => this._emit('init'); req.on(map.init, fn); this._initFn = fn; }
    if (map.done) { const fn = () => this._emit('done'); req.on(map.done, fn); this._doneFn = fn; }
    if (map.fail) { const fn = () => { this.failed = true; this._emit('fail'); }; req.on(map.fail, fn); this._failFn = fn; }

    this._req = req;
    this._map = map;
  }

  off(event, fn) {
    this._emitter.off(event, fn);
    if (this._emitter.listenerCount(event) === 0) {
      if (event === 'init' && this._initFn) this._req.off(this._map.init, this._initFn);
      if (event === 'done' && this._doneFn) this._req.off(this._map.done, this._doneFn);
      if (event === 'fail' && this._failFn) this._req.off(this._map.fail, this._failFn);
    }
  }
}

// ── StatusSensorServer ────────────────────────────────────────────────────────

export class StatusSensorServer extends StatusWidgetDriver {

  static COL_PASS = ANSI.green;
  static COL_MIX  = ANSI.yellow;
  static COL_FAIL = ANSI.red;

  _defaults() {
    return {
      theme   : 'braille',  // 'braille' | 'slab'
      label   : '',
      stallMs : 9000,
      tickMs  : 80,
      slabWidth: SLAB_WIDTH,
      text    : null,  // null = no stat grid; { show: true, layout: 'ltr' } to enable
    };
  }

  constructor(opts = {}) {
    super(opts);
    this._frame    = 0;
    this._statGrid = this.cfg.text?.show ? new StatGrid(this.cfg.text) : null;
  }

  // ── attend — wraps Node.js objects into socket adapters ───────────────────

  attend(target, opts = {}) {
    const key = this._keyfor(target);
    let socket;

    if (target instanceof Promise) {
      socket = new PromiseSocket(target);
    } else if (this._isChildProcess(target)) {
      socket = new ProcessSocket(target, opts.events, opts.normalise);
    } else if (this._isReadable(target)) {
      socket = new StreamSocket(target, opts.events, opts.normalise);
    } else if (this._isRequest(target)) {
      socket = new RequestSocket(target, opts.events);
    } else if (target instanceof EventEmitter) {
      socket = new EventSocket(target, opts.events, opts.normalise);
    } else {
      // fallback: try as generic EventEmitter
      socket = new EventSocket(target, opts.events, opts.normalise);
    }

    this.couple(key, socket);
    return this;
  }

  // ── patrol — filesystem polling ───────────────────────────────────────────

  patrol(...args) {

    args.flat().forEach(arg => {
      const map = typeof arg === 'string' ? { [arg]: 1 } : arg;
      Object.entries(map).forEach(([path, _expected]) => {
        const key = `patrol:${path}`;
        this.notify(key, 0);
        const id = setInterval(() => {
          if (this.dead) { clearInterval(id); return; }
          const job = this.jobs[key];
          if (!job) { clearInterval(id); return; }
          if (existsSync(path)) {
            job.value = 1; job.lastChange = Date.now();
            clearInterval(id);
          }
        }, 200);
      });
    });
    return this;
  }

  // ── lifecycle hooks ───────────────────────────────────────────────────────

  _onstart() {
    this._frame = 0;
    ttyReplace(this._renderLine(0, ANSI.grey));
  }

  _onremove() {
    ttyClear();
  }

  _onadjust(opts) {
    if (opts.label !== undefined) this.cfg.label = opts.label;
    if (opts.text  !== undefined) {
      this.cfg.text  = opts.text;
      this._statGrid = opts.text?.show ? new StatGrid(opts.text) : null;
    }
  }

  _ontick(avg, allDone, anyFail, now) {
    if (this.dead) return;
    this._frame = (this._frame + 1) % BRAILLE_FRAMES.length;

    // update stat grid
    if (this._statGrid) {
      this.keys.forEach(key => {
        const job = this.jobs[key];
        if (job) this._statGrid.push(key, job.value, job.failed);
      });
    }

    ttyReplace(this._renderLine(avg, ANSI.grey));
  }

  _onconclude(show, outcome) {
    if (!show) {
      ttyClear();
      this.vacuum();
      this._teardown();
      return;
    }
    const colour = outcome === 'fail' ? this.constructor.COL_FAIL
                 : outcome === 'mix'  ? this.constructor.COL_MIX
                 :                      this.constructor.COL_PASS;
    const glyph  = outcome === 'fail' ? '✗' : outcome === 'mix' ? '~' : '✓';
    ttyCommit(colour + glyph + ANSI.reset + ' ' + this._labelText(outcome));
    this.vacuum();
    this._teardown();
  }

  _teardown() {
    super._teardown();
    // dead stays true — only invoke() resets it
  }

  // ── render helpers ────────────────────────────────────────────────────────

  _renderLine(avg, colour) {
    const theme  = this.cfg.theme === 'slab' ? this._renderSlab(avg) : this._renderBraille();
    const label  = this._labelText();
    const grid   = this._statGrid ? '  ' + this._statGrid.render() : '';
    return colour + theme + ANSI.reset + ' ' + label + grid;
  }

  _renderBraille() {
    return BRAILLE_FRAMES[this._frame];
  }

  _renderSlab(avg) {
    const bar = slabBar(avg, this.cfg.slabWidth);
    const pct = String(Math.round(avg * 100)).padStart(3) + '%';
    return '[' + bar + '] ' + pct;
  }

  _labelText(outcome) {
    if (outcome) return this.cfg.label ? this.cfg.label + ' [' + outcome + ']' : '[' + outcome + ']';
    const pct = Math.round(this._avg() * 100);
    return this.cfg.label ? this.cfg.label + ' ' + pct + '%' : pct + '%';
  }

  // ── type detection helpers ────────────────────────────────────────────────

  _isChildProcess(t) {
    return t && typeof t.pid === 'number' && typeof t.kill === 'function';
  }

  _isReadable(t) {
    return t && typeof t.pipe === 'function' && typeof t.read === 'function';
  }

  _isRequest(t) {
    return t && typeof t.abort === 'function' && typeof t.setHeader === 'function';
  }

  _keyfor(target) {
    target._sensorKey || (target._sensorKey = 'j-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5));
    return target._sensorKey;
  }

}

// ── Widget factory ─────────────────────────────────────────────────────────────

export function Widget(name, opts) {
  if (name === 'status-sensor') return new StatusSensorServer(opts);
  throw new Error('@aarden/status-sensor: unknown widget name "' + name + '"');
}
