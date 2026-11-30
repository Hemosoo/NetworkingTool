/*
 * PennReach LinkedIn collector (content script).
 * While you browse LinkedIn people-search results, it reads the result cards already on your
 * screen and saves them to the extension. It never clicks, scrolls, pages or fetches anything.
 */
(function () {
  "use strict";
  var Core = self.PennReachCore;
  var Store = self.PennReachStore;

  var JUNK = /^([^a-z0-9]*\d+(st|nd|rd|th)\+?(\s|$)|view .*profile|connect|message|follow|following|pending|•|·|\d+(st|nd|rd|th)\+?$|\d+(st|nd|rd|th) degree connection|.*mutual connections?|status is |provides services|see all|premium|open to work|verified|send inmail)/i;

  function onSearchPage() {
    return /^\/search\/results\//.test(location.pathname);
  }

  /** Read the people on the current results page. Layout-independent: no class names. */
  function extractPeople(doc) {
    var candidates = [];
    var anchors = doc.querySelectorAll('a[href*="/in/"]');
    for (var i = 0; i < anchors.length; i++) {
      var a = anchors[i];
      var url = Core.normalizeLinkedinUrl(a.getAttribute("href"));
      if (!url) { continue; }
      var nameEl = a.querySelector('span[aria-hidden="true"]');
      var name = Core.squash(nameEl ? nameEl.textContent : a.textContent);
      if (!name || JUNK.test(name) || name.length > 80) { continue; }
      candidates.push({ a: a, url: url, name: name });
    }
    // The results list = the element with the most child branches containing a name link;
    // each of those children is one result card.
    var branches = new Map();
    candidates.forEach(function (c) {
      var child = c.a;
      var parent = child.parentElement;
      while (parent && parent !== doc.documentElement) {
        if (!branches.has(parent)) { branches.set(parent, new Set()); }
        branches.get(parent).add(child);
        child = parent;
        parent = parent.parentElement;
      }
    });
    var list = null;
    var best = 1; // need at least 2 results to trust the structure
    branches.forEach(function (children, el) {
      if (children.size > best) { best = children.size; list = el; }
    });
    if (!list) { return []; }

    var people = [];
    var seen = {};
    branches.get(list).forEach(function (card) {
      var person = null;
      for (var k = 0; k < candidates.length; k++) {
        if (card.contains(candidates[k].a)) { person = candidates[k]; break; } // first link = the person
      }
      if (!person || seen[person.url]) { return; }
      seen[person.url] = true;
      var lines = (card.innerText || card.textContent || "").split("\n").map(Core.squash).filter(function (l) {
        return l && l !== person.name && !JUNK.test(l) && l.indexOf(person.name) !== 0;
      });
      var headline = lines[0] || "";
      for (var j = 0; j < lines.length; j++) {
        if (/^(current|past):/i.test(lines[j])) { headline += " | " + lines[j]; break; }
      }
      // LinkedIn shows a snippet line when the search word matched deeper in the profile
      // ("…incoming analyst at Goldman Sachs…"). Keep it: the headline alone often doesn't say.
      if (!/\b(incoming|returning)\b/i.test(headline)) {
        for (var k = 1; k < lines.length; k++) {
          if (/\b(incoming|returning)\b/i.test(lines[k]) && lines[k].length < 300) { headline += " | " + lines[k]; break; }
        }
      }
      people.push({ name: person.name, headline: headline, location: lines[1] || "", linkedin_url: person.url });
    });
    return people;
  }

  var toastTimer = null;
  function toast(msg) {
    var el = document.getElementById("pennreach-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "pennreach-toast";
      el.style.cssText = "position:fixed;bottom:20px;left:20px;z-index:2147483647;background:#011F5B;color:#fff;" +
        "font:600 13px/1.3 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;padding:10px 14px;border-radius:10px;" +
        "box-shadow:0 6px 20px rgba(0,0,0,.25);transition:opacity .3s;pointer-events:none";
      document.documentElement.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.style.opacity = "0"; }, 2500);
  }

  async function capture(manual) {
    if (!onSearchPage()) { return { added: 0, updated: 0, found: 0, notSearch: true }; }
    var settings = await Store.getSettings();
    if (!settings.collecting && !manual) { return { added: 0, updated: 0, found: 0, paused: true }; }
    var people = extractPeople(document);
    var res = await Store.addCaptured(people);
    res.found = people.length;
    if (res.added || res.updated) {
      toast("PennReach: +" + res.added + " people" + (res.updated ? " (" + res.updated + " updated)" : ""));
    } else if (manual) {
      toast("PennReach: " + (people.length ? "everyone on this page is already saved" : "no people found on this page"));
    }
    return res;
  }

  // ---- Profile pages: read Experience + Education when you open someone's profile ----------

  function onProfilePage() {
    return /^\/in\/[^/]+\/?$/.test(location.pathname);
  }

  var lastProfileSaved = "";
  var nudged = "";

  async function readProfile() {
    if (!onProfilePage()) { return null; }
    var url = Core.normalizeLinkedinUrl(location.pathname);
    var person = await Store.getPerson(url);
    var ui = (await chrome.storage.local.get("ui:checking"))["ui:checking"];
    if (!person && ui && Date.now() - ui.at < 5 * 60 * 1000) {
      // Opened from PennReach but LinkedIn changed the URL slug: accept it only if the name matches.
      var candidate = await Store.getPerson(ui.url);
      var h1 = document.querySelector("main h1, h1");
      var pageName = Core.cleanName(h1 ? h1.textContent : "").toLowerCase();
      if (candidate && pageName && pageName.indexOf(Core.firstName(candidate.name).toLowerCase()) >= 0) {
        person = candidate;
        url = ui.url;
      }
    }
    if (!person) { return null; } // only people already in your PennReach list
    var auto = !!(ui && ui.auto && ui.url === url && Date.now() - ui.at < 2 * 60 * 1000);
    var settings = await Store.getSettings();
    var main = document.querySelector("main") || document.body;
    var r = Core.parseProfileText(main.innerText || "", settings.targeting.firms, new Date());
    if (!r.found) {
      if (auto) { autoScroll(); }
      else if (nudged !== url) {
        nudged = url;
        toast("PennReach: scroll down to Experience so I can read " + Core.firstName(person.name) + "'s profile");
      }
      return null;
    }
    var profile = { checkedAt: Date.now(), found: true, hasExperience: r.hasExperience, incoming: r.incoming, classYear: r.classYear };
    var sig = url + JSON.stringify([r.hasExperience, r.incoming, r.classYear]);
    if (sig === lastProfileSaved) { return profile; }
    lastProfileSaved = sig;
    await Store.updatePerson(url, { profile: profile });
    var bits = [];
    if (r.incoming) {
      bits.push((r.incoming.role ? r.incoming.role + " at " : "Incoming at ") + (r.incoming.firm || r.incoming.company || "?") +
        (r.incoming.firm ? " ✓" : " (not a target firm)"));
    } else if (r.hasExperience) {
      bits.push("no upcoming role found");
    }
    if (r.classYear) { bits.push("Class of " + r.classYear); }
    toast("PennReach: " + (bits.join(" · ") || "read profile"));
    return profile;
  }

  // Background auto-check: LinkedIn loads lower sections as you scroll, so scroll for it,
  // but only in a tab you're not looking at.
  var scrolls = 0;
  var scrollTimer = null;
  function autoScroll() {
    if (scrollTimer || !document.hidden) { return; }
    scrollTimer = setInterval(function () {
      window.scrollBy(0, 700);
      if (++scrolls >= 12 || !onProfilePage()) { clearInterval(scrollTimer); scrollTimer = null; scrolls = 0; }
      schedule();
    }, 1200);
  }

  var timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (onSearchPage()) { capture(false).catch(function () {}); }
      else if (onProfilePage()) { readProfile().catch(function () {}); }
    }, onProfilePage() ? 1500 : 900);
  }

  // LinkedIn is a single-page app: watch for result lists and profile sections appearing.
  new MutationObserver(function () { if (onSearchPage() || onProfilePage()) { schedule(); } })
    .observe(document.documentElement, { childList: true, subtree: true });
  schedule();

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.type === "capture") {
      capture(true).then(sendResponse, function (e) { sendResponse({ error: String(e) }); });
      return true;
    }
    return false;
  });

  self.PennReachLinkedIn = { extractPeople: extractPeople };
})();
