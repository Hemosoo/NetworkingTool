/* PennReach background worker: opens the side panel, and runs the opt-in profile auto-check. */
importScripts("lib/core.js", "lib/store.js");

var Core = self.PennReachCore;
var Store = self.PennReachStore;
var STATE_KEY = "ui:auto";           // { day, count, nextAt, current: {url, name, startedAt}, tabId, lastResult }
var CHECKING_KEY = "ui:checking";    // tells the LinkedIn content script which person a tab is for
var TIMEOUT_MS = 45000;              // give up on a profile that hasn't been read by then

function enablePanel() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(function () {});
}
chrome.runtime.onInstalled.addListener(enablePanel);
chrome.runtime.onStartup.addListener(enablePanel);

// ---- Auto-check scheduler -------------------------------------------------------------------
// One profile at a time, in one background tab, at a slow randomized pace with a daily cap.
// chrome.alarms keeps the schedule alive while the service worker sleeps.

chrome.alarms.create("autocheck", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(function (a) { if (a.name === "autocheck") { tick(); } });

async function getState() {
  var s = (await chrome.storage.local.get(STATE_KEY))[STATE_KEY] || {};
  var today = Core.localDay();
  if (s.day !== today) { s.day = today; s.count = 0; }
  return s;
}
async function setState(s) {
  var o = {};
  o[STATE_KEY] = s;
  await chrome.storage.local.set(o);
}

async function closeTab(s) {
  if (s.tabId != null) {
    try { await chrome.tabs.remove(s.tabId); } catch (e) { /* already closed */ }
    s.tabId = null;
  }
}

async function openInBackground(s, url) {
  if (s.tabId != null) {
    try {
      await chrome.tabs.update(s.tabId, { url: url, active: false });
      return;
    } catch (e) { s.tabId = null; } // the user closed it
  }
  var tab = await chrome.tabs.create({ url: url, active: false });
  s.tabId = tab.id;
}

function randomDelay(cfg) {
  var lo = Math.max(5, cfg.minDelaySec || 30);
  var hi = Math.max(lo, cfg.maxDelaySec || 60);
  return (lo + Math.random() * (hi - lo)) * 1000;
}

var ticking = false;
async function tick() {
  if (ticking) { return; }
  ticking = true;
  try { await runTick(); } finally { ticking = false; }
}

async function runTick() {
  var settings = await Store.getSettings();
  var cfg = settings.autoCheck;
  var s = await getState();
  var now = Date.now();

  if (!cfg.enabled) {
    if (s.current || s.tabId != null) { s.current = null; await closeTab(s); await setState(s); }
    return;
  }

  // Finish the profile in progress: read successfully, or timed out.
  if (s.current) {
    var p = await Store.getPerson(s.current.url);
    if (p && p.profile && p.profile.checkedAt >= s.current.startedAt) {
      s.lastResult = { name: s.current.name, ok: true, at: now };
      s.current = null;
    } else if (!p || now - s.current.startedAt > TIMEOUT_MS) {
      if (p) { await Store.updatePerson(s.current.url, { autoFailed: (p.autoFailed || 0) + 1 }); }
      s.lastResult = { name: s.current.name, ok: false, at: now };
      s.current = null;
    } else {
      return; // still loading
    }
  }

  if (s.count >= cfg.perDay) { s.status = "limit"; await closeTab(s); await setState(s); return; }
  if (s.nextAt && now < s.nextAt) { s.status = "waiting"; await setState(s); return; }

  var next = Core.nextToAutoCheck(await Store.allPeople(), settings);
  if (!next) { s.status = "idle"; await closeTab(s); await setState(s); return; }

  var o = {};
  o[CHECKING_KEY] = { url: next.linkedin_url, at: now, auto: true };
  await chrome.storage.local.set(o);
  await openInBackground(s, next.linkedin_url);
  s.current = { url: next.linkedin_url, name: next.name, startedAt: now };
  s.count = (s.count || 0) + 1;
  s.nextAt = now + randomDelay(cfg);
  s.status = "reading";
  await setState(s);
  scheduleSoon(s.nextAt - now);
}

// Alarms fire every 30s; when the next check is due sooner, also set a timer.
var soonTimer = null;
function scheduleSoon(ms) {
  clearTimeout(soonTimer);
  if (ms < 28000) { soonTimer = setTimeout(tick, Math.max(500, ms)); }
}

// React quickly when a profile has been read or the setting is switched.
chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== "local") { return; }
  if (changes.settings) { tick(); return; }
  var keys = Object.keys(changes);
  for (var i = 0; i < keys.length; i++) {
    var c = changes[keys[i]];
    if (keys[i].indexOf(Store.PREFIX) === 0 && c.newValue && c.newValue.profile &&
        (!c.oldValue || !c.oldValue.profile || c.oldValue.profile.checkedAt !== c.newValue.profile.checkedAt)) {
      getState().then(function (s) { scheduleSoon(s.nextAt ? s.nextAt - Date.now() : 0); tick(); });
      return;
    }
  }
});

chrome.runtime.onMessage.addListener(function (msg) {
  if (msg && msg.type === "autocheck:tick") { tick(); }
  return false;
});
