'use strict';
// Checks GitHub releases for a newer Tally and downloads it, verified against the release's
// SHA256SUMS.txt. Nothing is ever run unless the user asked for it and the hash matched.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { tr } = require('./i18n');

const REPO = 'iSixyy/Tally';
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;

// "v1.2.0" -> [1, 2, 0]; anything else -> null.
function parseVersion(v) {
  const m = String(v || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  return m ? m.slice(1).map(Number) : null;
}

// 1 if a > b, -1 if a < b, 0 if equal or not comparable.
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

// "hash  name" lines -> { name: hash }.
function parseSums(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m) out[m[2].trim()] = m[1].toLowerCase();
  }
  return out;
}

const fromRelease = (asset) => !!asset && typeof asset.browser_download_url === 'string'
  && asset.browser_download_url.startsWith(DOWNLOAD_PREFIX);

// Picks the file to download for this install: the installer, or Tally.exe for the portable build.
function pickAssets(release, portable) {
  const assets = (release && release.assets) || [];
  const version = parseVersion(release && release.tag_name) ? release.tag_name.replace(/^v/, '') : null;
  const target = portable
    ? assets.find((a) => a.name === 'Tally.exe')
    : assets.find((a) => version && a.name === `Tally-Setup-${version}.exe`);
  const sums = assets.find((a) => a.name === 'SHA256SUMS.txt');
  if (!version || !fromRelease(target) || !fromRelease(sums)) return null;
  return { version, target, sums };
}

// Latest release info, or { upToDate: true }. Throws on network or API errors.
async function checkLatest(currentVersion, { portable = false, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(LATEST_URL, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Tally-updater' } });
  if (!res.ok) throw new Error(tr('{name} answered {status}', { name: 'GitHub', status: res.status }));
  const release = await res.json();
  const picked = pickAssets(release, portable);
  if (!picked) throw new Error(tr('The latest release has no file for this install.'));
  if (compareVersions(picked.version, currentVersion) <= 0) return { upToDate: true, version: picked.version };
  return {
    upToDate: false,
    version: picked.version,
    notesUrl: release.html_url || `https://github.com/${REPO}/releases`,
    file: { name: picked.target.name, url: picked.target.browser_download_url, size: picked.target.size || 0 },
    sumsUrl: picked.sums.browser_download_url,
  };
}

// Streams url to file while hashing it. onProgress(bytes) is called as data arrives.
async function downloadTo(url, file, { fetchImpl = fetch, onProgress } = {}) {
  const res = await fetchImpl(url, { headers: { 'User-Agent': 'Tally-updater' } });
  if (!res.ok || !res.body) throw new Error(tr('Download failed ({status})', { status: res.status }));
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      bytes += chunk.length;
      if (onProgress) onProgress(bytes);
      cb(null, chunk);
    },
  });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(file));
  return hash.digest('hex');
}

// Downloads the update into dir and verifies it. Returns the verified file path.
// A file whose hash does not match is deleted and an error is thrown.
async function downloadVerified(info, dir, { fetchImpl = fetch, onProgress } = {}) {
  const sumsRes = await fetchImpl(info.sumsUrl, { headers: { 'User-Agent': 'Tally-updater' } });
  if (!sumsRes.ok) throw new Error(tr('Could not read the checksums ({status})', { status: sumsRes.status }));
  const expected = parseSums(await sumsRes.text())[info.file.name];
  if (!expected) throw new Error(tr('{name} is not listed in SHA256SUMS.txt.', { name: info.file.name }));
  const file = path.join(dir, info.file.name);
  const actual = await downloadTo(info.file.url, file, { fetchImpl, onProgress });
  if (actual !== expected) {
    try { fs.unlinkSync(file); } catch { /* already gone */ }
    throw new Error(tr('The download does not match its published checksum, so it was deleted.'));
  }
  return file;
}

module.exports = { REPO, LATEST_URL, parseVersion, compareVersions, parseSums, pickAssets, checkLatest, downloadTo, downloadVerified };
