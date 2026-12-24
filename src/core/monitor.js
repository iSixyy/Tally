'use strict';
// One AccountMonitor per Claude Code config folder: polls the usage API,
// watches local transcripts for live activity and reports a sanitized snapshot.

const fs = require('fs');
const { EventEmitter } = require('events');
const api = require('./api');
const { LocalUsage } = require('./localUsage');
const { clampInterval } = require('./store');

const PROFILE_TTL = 30 * 60 * 1000;
const ACTIVE_WINDOW = 3 * 60 * 1000;
const MIN_LIVE_GAP = 5 * 60 * 1000; // fastest API poll while the account is actively in use
const MAX_WAIT = 30 * 60 * 1000;

class AccountMonitor extends EventEmitter {
  // opts.local: a LocalUsage shared by every account that points at the same chat history.
  constructor(account, store, opts = {}) {
    super();
    this.account = account;
    this.store = store;
    const cache = store.getCache(account.id);
    this.profile = cache.profile || null;
    this.usage = cache.usage || null;
    this.retryAt = cache.retryAt || 0; // kept across restarts, so reopening Tally doesn't cut the wait short
    this.status = 'loading';
    this.error = null;
    this.local = null;
    this.local_ = opts.local || new LocalUsage(account.configDir);
    this.localKey = opts.localKey || account.configDir.toLowerCase();
    this.sharing = opts.sharing || null;
    this.shareError = opts.shareError || null;
    this.sharedWith = 1; // how many tracked accounts read this same history (set by main)
    this.lastIncrease = 0;
    this.token = null; // the sign-in of the last check, to notice when it changes
    this.timer = null;
    this.backoff = cache.backoff || 1;
    this.lastPoll = 0;
    this.polling = false;
    this.stopped = false;
    this.watchers = [];
    this.liveTimer = null;
  }

  get settings() { return this.store.settings; }

  start() {
    // The transcript reader is shared by accounts with the same history: one watcher,
    // one scan, and every subscriber is told when it finishes.
    this.unsubscribe = this.local_.subscribe((ev) => this.onLocal(ev));
    this.local_.refresh(false);
    this.watch();
    this.resume();
  }

  // Reopening Tally must not add requests: wait until the saved limits are due again.
  resume() {
    const age = this.usage ? Date.now() - this.usage.fetchedAt : Infinity;
    const left = this.interval() - age;
    if (!this.profile || age < 0 || left <= 0 || this.waitLeft() || !api.readCredentials(this.account.configDir)) {
      this.poll();
      return;
    }
    this.status = 'ok';
    this.lastPoll = this.usage.fetchedAt; // so new activity does not trigger an early check
    this.schedule(left);
    this.emit('change');
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.liveTimer);
    if (this.unsubscribe) { this.unsubscribe(); this.unsubscribe = null; }
    for (const w of this.watchers) try { w.close(); } catch { /* ignore */ }
    this.watchers = [];
  }

  // Only the sign-in file is watched here; chat folders are watched by LocalUsage.
  watch() {
    const dir = this.account.configDir;
    try {
      const w = fs.watch(dir, (_e, file) => {
        if (file === '.credentials.json' && this.status !== 'ok') {
          clearTimeout(this.liveTimer);
          this.liveTimer = setTimeout(() => this.poll(true), 1500);
        }
      });
      w.on('error', () => {});
      this.watchers.push(w);
    } catch { /* ignore */ }
  }

  windowStarts() {
    const u = this.usage;
    const out = {};
    if (u && u.session && u.session.resetsAt) out.sessionStart = Date.parse(u.session.resetsAt) - 5 * 3600 * 1000;
    if (u && u.weekly && u.weekly.resetsAt) out.weekStart = Date.parse(u.weekly.resetsAt) - 7 * 24 * 3600 * 1000;
    if (out.sessionStart && out.sessionStart > Date.now()) delete out.sessionStart;
    return out;
  }

  onLocal({ changed, fromWatch }) {
    if (this.stopped) return;
    const first = !this.local;
    this.local = this.local_.stats(this.windowStarts());
    // Tell the UI only when something changed; idle scans cost nothing downstream.
    if (changed || first) this.emit('change');
    // New activity: pull fresh numbers from the API soon (throttled).
    if (changed && fromWatch && this.status === 'ok') {
      const since = Date.now() - this.lastPoll;
      const wait = Math.max(3000, MIN_LIVE_GAP - since, this.waitLeft());
      clearTimeout(this.liveTimer);
      this.liveTimer = setTimeout(() => this.poll(), wait);
    }
  }

  interval() {
    return clampInterval(this.settings.interval) * 1000;
  }

  waitLeft() {
    return Math.max(0, this.retryAt - Date.now());
  }

  // The service sends "retry-after: 0", so the wait has to be worked out here.
  refused(retryAfter) {
    this.backoff = Math.min(this.backoff * 2, 16);
    this.retryAt = Date.now() + Math.max(retryAfter || 0, Math.min(MAX_WAIT, this.interval() * this.backoff));
    this.status = 'error';
    this.error = this.waitText();
    this.store.setCache(this.account.id, { usage: this.usage, retryAt: this.retryAt, backoff: this.backoff });
  }

  waitText() {
    const at = new Date(this.retryAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return `Anthropic is limiting usage checks. Next try at ${at}`;
  }

  schedule(wait = this.interval()) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.poll(), Math.max(wait, this.waitLeft()));
  }

  async poll(force) {
    if (this.polling || this.stopped) return;
    this.polling = true;
    this.lastPoll = Date.now();
    const opts = { allowRefresh: !!this.settings.autoRefreshTokens };
    const dir = this.account.configDir;
    try {
      const creds = api.readCredentials(dir);
      if (!creds) {
        this.status = 'signed_out';
        this.error = 'Not signed in yet';
        return;
      }
      if (this.waitLeft() > 1000) {
        this.status = 'error';
        this.error = this.waitText();
        return;
      }
      const switched = !!this.token && this.token !== creds.accessToken; // maybe to another person
      const who = this.profile && this.profile.accountUuid;
      if (force || switched || !this.profile || Date.now() - this.profile.fetchedAt > PROFILE_TTL) {
        try {
          this.profile = await api.fetchProfile(dir, opts);
        } catch (e) {
          if (e.status === 401 || e.status === 429 || switched || !this.profile) throw e;
        }
      }
      const prev = this.profile.accountUuid === who ? this.usage : null;
      const usage = await api.fetchUsage(dir, opts);
      if (this.stopped) return; // removed or restarted meanwhile
      this.usage = usage;
      this.token = (api.readCredentials(dir) || creds).accessToken; // Tally may have renewed it
      // With shared history the transcripts can't tell accounts apart, so "in use" comes
      // from this account's own limits going up between polls.
      if (prev && prev.fetchedAt && Date.now() - prev.fetchedAt < 2 * this.interval()) {
        const up = (a, b) => a && b && b.percent > a.percent + 0.05;
        if (up(prev.session, this.usage.session) || up(prev.weekly, this.usage.weekly)) this.lastIncrease = Date.now();
      }
      this.status = 'ok';
      this.error = null;
      this.retryAt = 0;
      this.backoff = 1;
      this.store.setCache(this.account.id, { profile: this.profile, usage: this.usage, retryAt: this.retryAt, backoff: this.backoff });
      this.local = this.local_.stats(this.windowStarts());
      this.emit('usage', this.usage);
    } catch (e) {
      if (this.stopped) return;
      this.error = e.message;
      if (e.status === 401) {
        this.status = e.code === 'no_credentials' ? 'signed_out' : 'expired';
      } else if (e.status === 429) {
        this.refused(e.retryAfter);
      } else {
        this.status = 'error';
        if (e.retryAfter) this.retryAt = Date.now() + e.retryAfter;
      }
    } finally {
      this.polling = false;
      if (!this.stopped) {
        this.emit('change');
        this.schedule();
      }
    }
  }

  snapshot() {
    const local = this.local;
    const shared = this.sharedWith > 1;
    const active = shared
      ? Date.now() - this.lastIncrease < this.interval() + 60 * 1000
      : !!(local && local.lastActivity && Date.now() - local.lastActivity < ACTIVE_WINDOW);
    return {
      id: this.account.id,
      label: this.account.label,
      color: this.account.color,
      configDir: this.account.configDir,
      workDir: this.account.workDir,
      notes: this.account.notes,
      status: this.status,
      error: this.error,
      profile: this.profile,
      usage: this.usage,
      local,
      active,
      lastPoll: this.lastPoll || null,
      localKey: this.localKey,
      sharedWith: this.sharedWith,
      history: this.sharing ? (this.sharing.hub ? 'hub' : this.sharing.shared ? 'shared' : 'separate') : 'separate',
      shareError: this.shareError,
    };
  }
}

module.exports = { AccountMonitor };
