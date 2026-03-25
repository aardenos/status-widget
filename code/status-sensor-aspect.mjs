/**
 * @aarden/status-sensor — driver.mjs
 * Shared isomorphic core. No DOM. No Node.js APIs.
 *
 * Knows only:
 *   - Job registry
 *   - Tick loop (stall detection, averaging, completion, outcome)
 *   - couple(key, socket) — the single primitive for binding a signal source
 *
 * Socket contract:
 *   A socket is any object with:
 *     .on(event, fn)   — subscribe to 'init' | 'step' | 'done' | 'fail'
 *     .off(event, fn)  — unsubscribe
 *   Optional pre-populated state for already-settled detection:
 *     .value   {number}  — 0–1, if already known
 *     .failed  {boolean} — if already failed
 *
 * Driver socket events:
 *   'init'  — job is alive, bumps value off zero
 *   'step'  — progress update, payload is a 0–1 float
 *   'done'  — completed successfully
 *   'fail'  — failed
 *
 * Public API (all 6 characters):
 *   invoke()             — start
 *   notify(key, value)   — register/update job 0–1
 *   finish()             — graceful conclude
 *   remove()             — instant teardown
 *   adjust(opts)         — live config update
 *   status(key?)         — float: job or average
 *   vacuum()             — clear all jobs and listeners
 *   unhook(key)          — remove one job cleanly
 *   couple(key, socket)  — bind a socket to a job
 *   patrol(...args)      — environment-specific polling (subclass implements)
 */

export class StatusSensorAspect {

  constructor(opts = {}) {
    this.cfg = Object.assign({
      stallMs : 9000,
      tickMs  : 80,
    }, this._defaults(), opts);

    this.jobs   = {};  // key → { value, failed, lastValue, lastChange, sockets[] }
    this.keys   = [];
    this.ticker = null;
    this.active = false;
    this.dead   = false;
    this.outcome = null;  // 'pass' | 'mix' | 'fail' | null
    this.tStart  = null;
  }

  // ── subclass hook: return environment-specific config defaults ─────────────
  _defaults() { return {}; }

  // ── public api ─────────────────────────────────────────────────────────────

  invoke() {
    if (this.active) return this;
    this.active  = true;
    this.dead    = false;
    this.outcome = null;
    this.tStart  = Date.now();
    this._onstart();
    this._starttick();
    return this;
  }

  notify(key, value) {
    if (this.dead) return this;
    if (typeof key !== 'string' || !key.length) return this;
    const v = this._clamp(value);
    this.active || this.invoke();
    if (!this.jobs[key]) {
      this.jobs[key] = {
        value      : v,
        failed     : false,
        lastValue  : v,
        lastChange : Date.now(),
        sockets    : [],   // [{ socket, handlers: { init, step, done, fail } }]
      };
      this.keys.push(key);
    } else {
      const job = this.jobs[key];
      if (v !== job.value) { job.lastValue = job.value; job.lastChange = Date.now(); }
      job.value = v;
    }
    return this;
  }

  finish() {
    if (!this.active && !this.keys.length) return this;
    this.dead = true;
    this._stoptick();
    this.vacuum();
    this._conclude(true);
    return this;
  }

  remove() {
    this.dead = true;
    this._stoptick();
    this._onremove();
    this.vacuum();
    this._teardown();
    return this;
  }

  adjust(opts = {}) {
    Object.keys(opts).forEach(k => k in this.cfg && (this.cfg[k] = opts[k]));
    this._onadjust(opts);
    return this;
  }

  status(key) {
    if (!this.keys.length) return 0;
    if (!key || key === '*') return this._avg();
    return this.jobs[key]?.value ?? 0;
  }

  vacuum() {
    this.keys.forEach(key => this._detach(key));
    this.jobs = {}; this.keys = [];
    return this;
  }

  unhook(key) {
    if (!this.jobs[key]) return this;
    this._detach(key);
    delete this.jobs[key];
    this.keys = this.keys.filter(k => k !== key);
    return this;
  }

  /**
   * couple(key, socket)
   *
   * Binds a pre-shaped socket to a job. The socket must implement:
   *   .on(event, fn)
   *   .off(event, fn)
   * and optionally expose .value and .failed for already-settled detection.
   *
   * This is the driver primitive. Subclasses call this from attend() after
   * wrapping native objects into socket adapters.
   *
   * Custom usage:
   *   busy.couple('my-job', myCustomSocket);
   */
  couple(key, socket) {
    if (this.dead) return this;
    this.notify(key, 0);
    this._detach(key);

    const job = this.jobs[key];
    if (!job) return this;

    // already-settled check — socket may expose current state directly
    if (typeof socket.value === 'number' && socket.value >= 1) {
      job.value      = 1;
      job.failed     = socket.failed === true;
      job.lastChange = Date.now();
      return this;
    }
    if (socket.failed === true) {
      job.value      = 1;
      job.failed     = true;
      job.lastChange = Date.now();
      return this;
    }

    // wire the four driver events
    const handlers = {
      init : ()    => { const j = this.jobs[key]; if (j && j.value === 0) { j.value = 0.01; j.lastChange = Date.now(); } },
      step : (val) => { const j = this.jobs[key]; if (j) { j.value = this._clamp(val ?? j.value); j.lastChange = Date.now(); } },
      done : ()    => { const j = this.jobs[key]; if (j) { j.value = 1; j.lastChange = Date.now(); } },
      fail : ()    => { const j = this.jobs[key]; if (j) { j.failed = true; j.value = 1; j.lastChange = Date.now(); } },
    };

    try { socket.on('init', handlers.init); } catch (e) {}
    try { socket.on('step', handlers.step); } catch (e) {}
    try { socket.on('done', handlers.done); } catch (e) {}
    try { socket.on('fail', handlers.fail); } catch (e) {}

    job.sockets.push({ socket, handlers });
    return this;
  }

  /**
   * patrol(...args)
   * Environment-specific polling. Subclass must override.
   * Browser: watches DOM for selector matches.
   * Server:  watches filesystem for file presence.
   */
  patrol(...args) { return this; }

  // ── tick — the ONLY place operational logic lives ──────────────────────────

  _starttick() {
    this.ticker = setInterval(() => this._tick(), this.cfg.tickMs);
  }

  _stoptick() {
    this.ticker && (clearInterval(this.ticker), this.ticker = null);
  }

  _tick() {
    if (this.dead) return;

    const now     = Date.now();
    let   allDone = true;
    let   anyFail = false;

    this.keys.forEach(key => {
      const job = this.jobs[key];
      if (!job) return;

      // stall detection: no progress for stallMs → mark failed
      if (job.value < 1 && (now - job.lastChange) >= this.cfg.stallMs) {
        job.value  = 1;
        job.failed = true;
      }

      if (job.value < 1) allDone = false;
      if (job.failed)    anyFail = true;
    });

    // delegate render to subclass
    this._ontick(this._avg(), allDone, anyFail, now);

    // all jobs done — determine outcome and conclude
    if (allDone && this.keys.length > 0) {
      const allFail = this.keys.every(k => this.jobs[k]?.failed);
      this.outcome  = allFail ? 'fail' : anyFail ? 'mix' : 'pass';
      this._conclude(true);
    }
  }

  _conclude(show) {
    this._stoptick();
    this.dead = true;
    this._onconclude(show, this.outcome);
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  _avg() {
    if (!this.keys.length) return 0;
    return this.keys.reduce((s, k) => s + (this.jobs[k]?.value ?? 0), 0) / this.keys.length;
  }

  _clamp(v) {
    return Math.min(1, Math.max(0, isNaN(+v) ? 0 : +v));
  }

  _detach(key) {
    const job = this.jobs[key];
    if (!job) return;
    job.sockets.forEach(({ socket, handlers }) => {
      try { socket.off('init', handlers.init); } catch (e) {}
      try { socket.off('step', handlers.step); } catch (e) {}
      try { socket.off('done', handlers.done); } catch (e) {}
      try { socket.off('fail', handlers.fail); } catch (e) {}
    });
    job.sockets = [];
  }

  // ── subclass lifecycle hooks (no-ops in base) ──────────────────────────────

  _onstart()                    {}
  _onremove()                   {}
  _onadjust(opts)               {}
  _ontick(avg, allDone, anyFail, now) {}
  _onconclude(show, outcome)    {}
  _teardown() { this.active = false; }

}
