'use strict';
/* exported Fmt */
const Fmt = {
  esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },
  // Hides the name of any email in a text; the @ and the domain stay.
  maskEmail(s) {
    return String(s == null ? '' : s).replace(/[^\s@]+(?=@[^\s@]+\.[^\s@])/g, '••••••');
  },
  tokens(n) {
    if (n == null) return '–';
    if (n >= 999.5e6) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 999.5e3) return (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'K';
    return String(Math.round(n));
  },
  bytes(n) {
    if (n >= 999.5e6) return (n / 1e9).toFixed(1) + ' GB';
    if (n >= 999.5e3) return Math.round(n / 1e6) + ' MB';
    return Math.max(1, Math.round(n / 1e3)) + ' KB';
  },
  pct(n) {
    if (n == null) return '–';
    return n < 9.95 && n % 1 ? n.toFixed(1) : String(Math.round(n));
  },
  countdown(iso) {
    if (!iso) return '—';
    const ms = Date.parse(iso) - Date.now();
    if (ms <= 0) return 'a moment'; // read as "Resets in a moment"
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d) return `${d}d ${h}h`;
    if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
    return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  },
  resetDay(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  },
  // Percentage left on the tightest limit; null while unknown. A window that already
  // reset says nothing about now.
  headroom(usage) {
    const used = usage ? [usage.session, usage.weekly]
      .filter((w) => w && !(w.resetsAt && Date.parse(w.resetsAt) <= Date.now())).map((w) => w.percent) : [];
    return used.length ? Math.max(0, 100 - Math.max(...used)) : null;
  },
  // Most left first; accounts that need a sign-in go last, whatever their old data says.
  byHeadroom(accounts) {
    const rank = (a) => (a.status === 'signed_out' ? -3 : a.status === 'expired' ? -2 : this.headroom(a.usage) ?? -1);
    return [...accounts].sort((a, b) => rank(b) - rank(a));
  },
  // Groups each chat with its copies, where the most recent of them would be. When the
  // account of a chat is not in Tally and the chat was continued in a copy, the copy takes
  // its place and the chat goes to `earlier`.
  groupCopies(list) {
    const byId = new Map(list.map((s) => [s.id, s]));
    const ancestors = (s) => {
      const out = [];
      for (let p = byId.get(s.copyOf); p; p = byId.get(p.copyOf)) {
        if (p === s || out.includes(p)) return [];
        out.push(p);
      }
      return out;
    };
    const continued = new Set(list.filter((s) => !s.ownerGone).flatMap(ancestors));
    const groups = new Map();
    for (const s of list) {
      const root = ancestors(s).pop() || s;
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(s);
    }
    return [...groups].map(([root, members]) => {
      const earlier = members.filter((s) => s.ownerGone && !s.open && continued.has(s));
      const left = members.filter((s) => !earlier.includes(s));
      const head = left.includes(root) ? root : left[0];
      return { head, copies: left.filter((s) => s !== head), earlier };
    });
  },
  ago(ts) {
    if (!ts) return 'never';
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 5) return 'just now';
    if (s < 60) return `${s}s ago`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h}h ago`;
    return `${Math.round(h / 24)}d ago`;
  },
  level(p, meter) {
    const warn = (meter && meter.warning) || 75;
    const crit = (meter && meter.critical) || 90;
    if (p == null) return '#6F877D';
    if (p >= crit) return '#F2605A';
    if (p >= warn) return '#F59A3D';
    return null; // use account color
  },
  // Ink or chalk for a letter on an account's colour, whichever has more contrast.
  inkOn(hex) {
    const part = (i) => { const v = parseInt(String(hex).slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const light = 0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5);
    return (light + 0.05) / 0.0575 >= 0.93 / (light + 0.05) ? '#0E1614' : '#EEF2E6';
  },
  // Limits that say something about now: the account can be checked and the window hasn't reset.
  currentLimits(a) {
    const u = this.signedIn(a) && a.usage ? a.usage : {};
    const now = (w) => (w && !(w.resetsAt && Date.parse(w.resetsAt) <= Date.now()) ? w : null);
    return { session: now(u.session), weekly: now(u.weekly) };
  },
  signedIn(a) {
    return a.status !== 'signed_out' && a.status !== 'expired';
  },
  busiestSession(accounts) {
    const used = (a) => (this.currentLimits(a).session || { percent: -1 }).percent;
    return accounts.reduce((best, a) => (used(a) > (best ? used(best) : -1) ? a : best), null);
  },
  // The account whose tightest limit is the lowest, as { a, p }.
  mostHeadroom(accounts) {
    return accounts.reduce((best, a) => {
      const used = Object.values(this.currentLimits(a)).filter(Boolean).map((w) => w.percent);
      const p = Math.max(...used);
      return used.length && (!best || p < best.p) ? { a, p } : best;
    }, null);
  },
  initials(label) {
    const parts = String(label || '?').trim().split(/\s+/);
    return ((parts[0] || '?')[0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
  },
  dayLabel(date) {
    const d = new Date(date + 'T12:00:00');
    return d.toLocaleDateString('en-US', { weekday: 'short' });
  },
  // Accounts that can't be checked keep old data, which says nothing about the others.
  oldestData(accounts) {
    const times = accounts.filter((a) => a.status !== 'signed_out' && a.status !== 'expired')
      .map((a) => a.usage && a.usage.fetchedAt).filter(Boolean);
    return times.length ? Math.min(...times) : 0;
  },
  greeting() {
    const h = new Date().getHours();
    if (h < 5) return 'Working late';
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  },
};
