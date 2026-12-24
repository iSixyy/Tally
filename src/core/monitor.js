'use strict';
// One AccountMonitor per Claude Code config folder: polls the usage API,
// watches local transcripts for live activity and reports a sanitized snapshot.

const fs = require('fs');
const { EventEmitter } = require('events');
const api = require('./api');
const { LocalUsage } = require('./localUsage');

const PROFILE_TTL = 30 * 60 * 1000;
const ACTIVE_WINDOW = 3 * 60 * 1000;
const MIN_LIVE_GAP = 45 * 1000; // fastest API poll while the account is actively in use

class AccountMonitor extends EventEmitter {
  // opts.local: a LocalUsage shared by every account that points at the same chat history.
  constructor(account, store, opts = {}) {
    super();
    this.account = account;
    this.store = store;
    const cache = store.getCache(account.id);
    this.profile = cache.profile || null;
    this.usage = cache.usage || null;
    this.status = 'loading';
    this.error = null;
    this.local = null;
    this.local_ = opts.local || new LocalUsage(account.configDir);
    this.localKey = opts.localKey || account.configDir.toLowerCase();
    this.sharing = opts.sharing || null;
    this.shareError = opts.shareError || null;
    this.sharedWith = 1; // how many tracked accounts read this same history (set by main)
    this.lastIncrease = 0;
    this.timer = null;
    this.backoff = 1;
    this.lastPoll = 0;
    this.polling = false;
    this.stopped = false;
    this.watchers = [];
    this.scanTimer = null;
    this.liveTimer = null;
  }

  get settings() { return this.store.settings; }

  start() {
    // The transcript reader is shared by accounts with the same history: one watcher,
    // one scan, and every subscriber is told when it finishes.
    this.unsubscribe = this.local_.subscribe((ev) => this.onLocal(ev));
    this.local_.refresh(false);
    this.watch();
    this.poll();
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
      const wait = Math.max(3000, MIN_LIVE_GAP - since, this.retryAt ? this.retryAt - Date.now() : 0);
      clearTimeout(this.liveTimer);
      this.liveTimer = setTimeout(() => this.poll(), wait);
    }
  }

  schedule() {
    clearTimeout(this.timer);
    const base = Math.max(30, Number(this.settings.interval) || 60) * 1000;
    const wait = Math.max(base * this.backoff, this.retryAt ? this.retryAt - Date.now() : 0);
    this.timer = setTimeout(() => this.poll(), wait);
  }

  async poll(force) {
    if (this.polling || this.stopped) return;
    this.polling = true;
    this.lastPoll = Date.now();
    const opts = { allowRefresh: !!this.settings.autoRefreshTokens };
    const dir = this.account.configDir;
    try {
      if (!api.readCredentials(dir)) {
        this.status = 'signed_out';
        this.error = 'Not signed in yet';
        return;
      }
      if (force || !this.profile || Date.now() - this.profile.fetchedAt > PROFILE_TTL) {
        try {
          this.profile = await api.fetchProfile(dir, opts);
        } catch (e) {
          if (!this.profile || e.status === 401) throw e;
        }
      }
      const prev = this.usage;
      const usage = await api.fetchUsage(dir, opts);
      if (this.stopped) return; // removed or restarted meanwhile
      this.usage = usage;
      // With shared history the transcripts can't tell accounts apart, so "in use" comes
      // from this account's own limits going up between polls.
      if (prev && prev.fetchedAt && Date.now() - prev.fetchedAt < 15 * 60 * 1000) {
        const up = (a, b) => a && b && b.percent > a.percent + 0.05;
        if (up(prev.session, this.usage.session) || up(prev.weekly, this.usage.weekly)) this.lastIncrease = Date.now();
      }
      this.status = 'ok';
      this.error = null;
      this.retryAt = 0;
      this.backoff = 1;
      this.store.setCache(this.account.id, { profile: this.profile, usage: this.usage });
      this.local = this.local_.stats(this.windowStarts());
      this.emit('usage', this.usage);
    } catch (e) {
      if (e.status === 401) {
        this.status = e.code === 'no_credentials' ? 'signed_out' : 'expired';
      } else {
        this.status = 'error';
      }
      this.error = e.status === 429 ? 'Usage service asked to slow down — retrying shortly' : e.message;
      this.retryAt = e.retryAfter ? Date.now() + e.retryAfter : 0;
      if (e.status === 429) this.backoff = Math.min(this.backoff * 2, 5);
      else if (e.status !== 401) this.backoff = Math.min(this.backoff * 1.5, 5);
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
      ? Date.now() - this.lastIncrease < 5 * 60 * 1000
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
