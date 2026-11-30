/*
 * PennReach core logic, shared by the side panel, content scripts and Node tests.
 * Plain script (no modules) so Chrome content scripts can load it: exposes `PennReachCore`.
 */
(function (root) {
  "use strict";

  // ---- Defaults ---------------------------------------------------------------------------

  var DEFAULT_FIRMS = [
    "Goldman Sachs", "Morgan Stanley", "J.P. Morgan", "Evercore", "Centerview",
    "PJT Partners", "Lazard", "Moelis", "Qatalyst", "Perella Weinberg", "Guggenheim",
    "Blackstone", "KKR", "Apollo", "Bain Capital", "Bridgewater",
    "Jane Street", "Citadel", "Citadel Securities", "Hudson River Trading", "Two Sigma",
    "D. E. Shaw", "Optiver", "SIG", "IMC",
    "McKinsey", "Bain & Company", "Boston Consulting Group", "Oliver Wyman", "Strategy&",
    "Google", "Meta", "Apple", "Microsoft", "Amazon", "Stripe", "Palantir", "OpenAI", "Anthropic",
  ];

  // Common headline spellings -> canonical firm (applied only when the firm is in the target list).
  var BUILTIN_ALIASES = {
    "Goldman": "Goldman Sachs", "GS": "Goldman Sachs",
    "JPMorganChase": "J.P. Morgan", "JPMorgan Chase": "J.P. Morgan", "J.P. Morgan Chase": "J.P. Morgan",
    "JPMorgan": "J.P. Morgan", "JP Morgan": "J.P. Morgan", "J.P.Morgan": "J.P. Morgan", "JPMC": "J.P. Morgan",
    "Guggenheim Securities": "Guggenheim", "PWP": "Perella Weinberg",
    "BCG": "Boston Consulting Group", "Bain": "Bain & Company", "McKinsey & Company": "McKinsey",
    "DE Shaw": "D. E. Shaw", "D.E. Shaw": "D. E. Shaw", "HRT": "Hudson River Trading",
    "Susquehanna International Group": "SIG", "Susquehanna": "SIG",
  };

  var DEFAULT_TEMPLATE = {
    subject: "Penn freshman — coffee chat?",
    body: [
      "Hi {first_name},",
      "",
      "I'm {my_first_name}, a freshman in {my_school} studying {my_major}. I saw you'll be joining " +
        "{firm}{role_clause} after graduation — congrats! I'm really interested in {my_interests} and " +
        "would love to hear how you got there and what you wish you'd known as a freshman.",
      "",
      "Would you be open to grabbing coffee or a quick bite on campus sometime in the next few weeks? " +
        "Happy to work around your schedule (coffee's on me).",
      "",
      "Thanks so much,",
      "{my_name}",
      "Penn '{my_year_short}",
      "",
    ].join("\n"),
  };

  var FOLLOWUP_BODY = [
    "Hi {first_name},",
    "",
    "Just bumping this in case it got buried. I know senior fall is busy! " +
      "Even 15 minutes over coffee would mean a lot.",
    "",
    "Thanks,",
    "{my_first_name}",
    "",
  ].join("\n");

  // The senior class: academic years start in July, so Nov 2026 -> class of 2027.
  function currentSeniorYear(now) {
    now = now || new Date();
    return now.getMonth() >= 6 ? now.getFullYear() + 1 : now.getFullYear();
  }

  function defaultSettings(now) {
    return {
      me: { name: "", school: "the College", major: "", year: currentSeniorYear(now) + 3, interests: "", pennEmail: "" },
      targeting: {
        gradYears: [currentSeniorYear(now)],
        requireIncoming: true,
        excludeInterns: true,
        firms: DEFAULT_FIRMS.slice(),
      },
      template: { subject: DEFAULT_TEMPLATE.subject, body: DEFAULT_TEMPLATE.body },
      maxPerDay: 15,
      collecting: true,
      // Background profile checks. Off by default: automated browsing is against LinkedIn's terms.
      autoCheck: { enabled: false, perDay: 40, minDelaySec: 5, maxDelaySec: 10 },
    };
  }

  // ---- Text helpers -----------------------------------------------------------------------

  function squash(s) { return String(s == null ? "" : s).replace(/ /g, " ").replace(/\s+/g, " ").trim(); }
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  function cleanName(raw) {
    var name = String(raw || "").replace(/\(.*?\)/g, "");
    name = name.split(",")[0];
    name = name.replace(/[^\p{L}\p{M}\s.'’-]/gu, "");
    return squash(name);
  }

  function firstName(name) {
    var parts = cleanName(name).split(" ");
    return parts[0] || "";
  }

  // ---- Headline parsing ---------------------------------------------------------------------

  var INCOMING_RE = /\b(incoming|returning|future|joining)\b/i;
  var ROLE_RE = /\b(?:incoming|returning|future)\s+([^@|·•,;]+?)\s*(?:@|\bat\b|\||·|•|,)\s*(.*)/i;
  var YEAR_RES = [
    /(?:^|[^\w\d])(?:[CWEN]\s?)?['’‘](\d{2})(?!\d)/gi,
    /(?:^|[^\w\d])[CWEN](\d{2})(?!\d)/g,
    /(?:^|\D)20(\d{2})(?!\d)/g,
  ];

  function aliasesFor(firms) {
    var set = {};
    firms.forEach(function (f) { set[f] = true; });
    var out = {};
    Object.keys(BUILTIN_ALIASES).forEach(function (k) {
      if (set[BUILTIN_ALIASES[k]]) { out[k] = BUILTIN_ALIASES[k]; }
    });
    return out;
  }

  function matchFirm(text, firms, aliases) {
    var cands = firms.map(function (f) { return [f, f]; });
    Object.keys(aliases || {}).forEach(function (a) { cands.push([a, aliases[a]]); });
    cands.sort(function (x, y) { return y[0].length - x[0].length; }); // longest name wins
    for (var i = 0; i < cands.length; i++) {
      var needle = cands[i][0];
      var shortCaps = needle === needle.toUpperCase() && needle.length <= 4 && /[A-Z]/.test(needle);
      var re = new RegExp("(?:^|[^\\w])" + escapeRe(needle) + "(?![\\w])", shortCaps ? "" : "i");
      if (re.test(text)) { return cands[i][1]; }
    }
    return "";
  }

  function parseClassYear(text) {
    text = String(text || "");
    for (var i = 0; i < YEAR_RES.length; i++) {
      var re = new RegExp(YEAR_RES[i].source, YEAR_RES[i].flags);
      var m;
      while ((m = re.exec(text))) {
        var yy = parseInt(m[1], 10);
        if (yy >= 20 && yy <= 40) { return 2000 + yy; }
      }
    }
    return null;
  }

  function parseHeadline(headline, firms) {
    headline = squash(headline);
    var aliases = aliasesFor(firms);
    var role = "";
    var firm = "";
    var m = ROLE_RE.exec(headline);
    if (m) {
      role = m[1].replace(/^[\s\-–—]+|[\s\-–—]+$/g, "");
      firm = matchFirm(m[2], firms, aliases);
    }
    if (!firm) { firm = matchFirm(headline, firms, aliases); }
    return { isIncoming: INCOMING_RE.test(headline), firm: firm, role: role, classYear: parseClassYear(headline) };
  }

  var INTERN_RE = /(?:^|[^\w])(intern|internship|summer analyst|summer associate|co-?op)(?![\w])/i;

  // Headlines that only describe school ("Math @ Penn", "Student at the University of
  // Pennsylvania") say nothing about a job: the profile may still show an incoming role.
  var STUDENTISH_RE = /student|undergrad|candidate|university|upenn|\bpenn\b|wharton|\bseas\b|engineering|college|class of|['’]\d{2}\b|\bmajor\b|studying|aspiring|seeking|interested|\bb\.?(a|s|se)\b|m&t|huntsman|\bvagelos\b/i;

  // ---- Profile parsing (Experience + Education sections) ------------------------------------

  var MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  var MON = "(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
  var DATE_LINE_RE = new RegExp("^(?:" + MON + "\\s+)?((?:19|20)\\d{2})\\s*(?:[-–—]\\s*(present|(?:" + MON + "\\s+)?(?:19|20)\\d{2}))?(?:\\s*·.*)?$", "i");
  var EDU_RE = /university of pennsylvania|\bupenn\b|wharton school|penn engineering|school of engineering and applied science|^penn$/i;
  var SECTION_RE = /^(about|activity|experience|education|licenses (&|and) certifications|skills|projects|volunteering|volunteer experience|honors (&|and) awards|languages|interests|recommendations|courses|organizations|publications|test scores|causes|featured|services|patents|people also viewed|people you may know|you might like|more profiles for you|explore premium profiles)$/i;

  function profileLines(text) {
    var out = [];
    String(text || "").split("\n").forEach(function (l) {
      l = squash(l);
      var half = l.length / 2;
      if (l.length > 1 && l.length % 2 === 0 && l.slice(0, half) === l.slice(half)) { l = l.slice(0, half); }
      if (l && l !== out[out.length - 1]) { out.push(l); } // LinkedIn repeats visually-hidden text
    });
    return out;
  }

  function sectionLines(lines, name) {
    var start = -1;
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase() === name) { start = i + 1; break; }
    }
    if (start < 0) { return null; }
    var end = start;
    while (end < lines.length && !SECTION_RE.test(lines[end])) { end++; }
    return lines.slice(start, end);
  }

  function lineDate(line) {
    var m = DATE_LINE_RE.exec(line);
    if (!m) { return null; }
    var start = new Date(parseInt(m[2], 10), m[1] ? MONTHS[m[1].slice(0, 3).toLowerCase()] : 0, 1);
    var end = null;
    if (m[3] && !/present/i.test(m[3])) {
      var em = new RegExp("(?:" + MON + "\\s+)?((?:19|20)\\d{2})", "i").exec(m[3]);
      end = new Date(parseInt(em[2], 10), em[1] ? MONTHS[em[1].slice(0, 3).toLowerCase()] : 11, 28);
    }
    return { start: start, end: end, present: /present/i.test(m[3] || "") };
  }

  var EMPLOYMENT_RE = /^(full-time|part-time|internship|contract|freelance|self-employed|seasonal|apprenticeship)$|·|\b\d+\s+(yrs?|mos?)\b|^(on-site|hybrid|remote)$/i;

  /** Find an upcoming job in the Experience lines: a future start date, or "Incoming …". */
  function parseExperience(lines, firms, now) {
    var aliases = aliasesFor(firms);
    var found = [];
    for (var i = 0; i < lines.length; i++) {
      var d = lineDate(lines[i]);
      if (!d) { continue; }
      var win = lines.slice(Math.max(0, i - 4), i);
      var ctx = win.join(" | ");
      var future = d.start > now;
      var says = INCOMING_RE.test(ctx);
      if (!future && !(says && (d.present || !d.end || d.end > now))) { continue; }
      var firm = matchFirm(ctx, firms, aliases) || matchFirm(lines.slice(Math.max(0, i - 8), i).join(" | "), firms, aliases);
      var company = firm;
      if (!company) {
        var dotLine = win.filter(function (l) { return /·/.test(l) && !lineDate(l); }).pop();
        company = dotLine ? squash(dotLine.split("·")[0]) : (win.length >= 2 ? win[win.length - 1] : "");
      }
      var titles = win.filter(function (l) {
        return !EMPLOYMENT_RE.test(l) && !(firm && matchFirm(l, firms, aliases)) && l !== company;
      });
      found.push({
        firm: firm, company: company, role: titles[titles.length - 1] || "",
        start: d.start.toISOString().slice(0, 7),
        // A future role that ends within ~4 months is a summer internship, whatever the title says.
        intern: INTERN_RE.test(ctx) || !!(d.end && d.end - d.start < 130 * 86400000),
      });
    }
    return found.filter(function (f) { return f.firm && !f.intern; })[0] ||
      found.filter(function (f) { return !f.intern; })[0] || found[0] || null;
  }

  /** Penn graduation year from the Education lines ("University of Pennsylvania … 2023 - 2027"). */
  function parseEducationYear(lines) {
    for (var i = 0; i < lines.length; i++) {
      if (!EDU_RE.test(lines[i])) { continue; }
      for (var j = i + 1; j < Math.min(lines.length, i + 5); j++) {
        var years = (lines[j].match(/(?:19|20)\d{2}/g) || []).map(Number);
        if (years.length && (lineDate(lines[j]) || /expected|class of/i.test(lines[j]))) {
          var y = years[years.length - 1];
          if (y >= 2020 && y <= 2040) { return y; }
        }
        if (EDU_RE.test(lines[j])) { break; }
      }
    }
    return null;
  }

  /** Read a LinkedIn profile page's text. `found` is false until Experience/Education have loaded. */
  function parseProfileText(text, firms, now) {
    var lines = profileLines(text);
    var exp = sectionLines(lines, "experience");
    var edu = sectionLines(lines, "education");
    return {
      found: !!(exp || edu),
      hasExperience: !!exp,
      incoming: exp ? parseExperience(exp, firms, now || new Date()) : null,
      classYear: edu ? parseEducationYear(edu) : null,
    };
  }

  /** Class year from a Penn Directory listing, if it shows one ("Class of 2027", "Senior", "2027"). */
  function parseDirectoryYear(text, now) {
    text = String(text || "");
    var m = /class of\s*((?:19|20)\d{2})/i.exec(text) || /\b(20[2-4]\d)\b/.exec(text);
    if (m) { return parseInt(m[1], 10); }
    var s = /\b(senior|junior|sophomore|freshman|first[- ]year)\b/i.exec(text);
    if (s) {
      var offset = { senior: 0, junior: 1, sophomore: 2, freshman: 3 }[s[1].toLowerCase()];
      return currentSeniorYear(now) + (offset == null ? 3 : offset);
    }
    return null;
  }

  // "Sophomore", "Freshman", "First-year" in a headline. ("Senior"/"Junior" also appear in job
  // titles like "Senior Analyst", so those aren't trusted.)
  function standingYear(text, now) {
    var m = /\b(sophomore|freshman|first[- ]year)\b/i.exec(String(text || ""));
    if (!m) { return null; }
    return currentSeniorYear(now) + (/sophomore/i.test(m[1]) ? 2 : 3);
  }

  /**
   * Decide whether a captured person matches the targeting settings, using (in order of trust)
   * the Penn Directory, their profile page, and their search-result headline.
   * Returns {keep, maybe, reason, firm, role, classYear, source, yearSource}. `maybe` means
   * "the headline isn't enough: check their profile".
   */
  function evaluate(person, settings) {
    var t = settings.targeting;
    var hp = parseHeadline(person.headline || "", t.firms);
    var prof = person.profile || null;
    var inc = prof && prof.incoming;
    var firm = hp.firm;
    var role = hp.role;
    var isIncoming = hp.isIncoming;
    var source = "headline";
    if (inc && (!isIncoming || !firm)) {
      firm = inc.firm || "";
      role = inc.role;
      isIncoming = true;
      source = "profile";
    }
    var headYear = hp.classYear || standingYear(person.headline || "");
    var classYear = person.directoryYear || (prof && prof.classYear) || headYear || null;
    var yearSource = person.directoryYear ? "directory" : prof && prof.classYear ? "profile" : headYear ? "headline" : "";
    var out = { firm: firm, role: role, classYear: classYear, keep: false, maybe: false, reason: "",
      source: source, yearSource: yearSource };
    var generic = !hp.firm && !hp.isIncoming && STUDENTISH_RE.test(person.headline || "");

    var wrongYear = t.gradYears.length && classYear && t.gradYears.indexOf(classYear) < 0;
    if (!person.headline && !prof) {
      out.reason = "No headline captured";
    } else if (wrongYear) {
      // Checked first, so underclassmen never get queued for a profile check.
      out.reason = "Class of " + classYear + (yearSource === "directory" ? " (Penn Directory)" : yearSource === "profile" ? " (profile)" : "");
    } else if (inc && !inc.firm && !hp.firm) {
      out.reason = "Incoming at " + (inc.company || "another company") + " (not a target firm)";
    } else if (t.firms.length && !firm) {
      if (prof && prof.hasExperience && !inc) { out.reason = "Profile shows no upcoming role"; }
      else if (generic && !prof) { out.maybe = true; out.reason = "Headline doesn't say where they're headed"; }
      else { out.reason = "Not at a target firm"; }
    } else if (t.requireIncoming && !isIncoming) {
      if (prof && prof.hasExperience) { out.reason = "Profile shows no upcoming role"; }
      else if (!prof) { out.maybe = true; out.reason = "Headline doesn't say incoming"; }
      else { out.reason = "Doesn't say incoming/returning"; }
    } else if (t.excludeInterns && (INTERN_RE.test(role) || (inc && inc.intern))) {
      out.reason = "Internship (" + (role || (inc && inc.role) || "summer role") + ")";
    } else if (t.gradYears.length && !classYear && !prof) {
      // Looks right, but nothing shows they're a senior yet: confirm before counting them.
      out.maybe = true;
      out.reason = "Class year not confirmed yet";
    } else {
      out.keep = true;
    }
    return out;
  }

  // ---- Emails -----------------------------------------------------------------------------

  var PENN_EMAIL_RE = /^[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)*upenn\.edu$/i;
  var PENN_EMAIL_IN_TEXT_RE = /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)*upenn\.edu/i;

  function isPennEmail(s) { return PENN_EMAIL_RE.test(String(s || "").trim()); }
  function extractPennEmail(s) {
    var m = PENN_EMAIL_IN_TEXT_RE.exec(String(s || ""));
    return m ? m[0].toLowerCase() : "";
  }

  /** Split a captured name into the first/last used for a directory search, or null. */
  function searchName(name) {
    var parts = cleanName(name).split(" ").filter(Boolean);
    if (parts.length < 2 || /\.$/.test(parts[parts.length - 1])) { return null; } // "Jane D."
    return { first: parts[0], last: parts[parts.length - 1] };
  }

  /**
   * Choose an email from directory rows [{name: "Doe, Jane M", affiliation, email}].
   * Returns {email} for a confident single match, {candidates: [...]} when the user must pick,
   * or {none: true}.
   */
  function pickEmail(personName, rows) {
    var first = firstName(personName).toLowerCase();
    var cands = [];
    rows.forEach(function (r) {
      String(r.email || "").split(/\s+/).forEach(function (e) {
        if (isPennEmail(e)) { cands.push({ name: r.name, affiliation: r.affiliation, email: e.toLowerCase(), year: r.year || null }); }
      });
    });
    var exact = cands.filter(function (c) {
      var rest = (c.name.split(",")[1] || "").trim().split(" ")[0] || "";
      return rest.toLowerCase() === first;
    });
    if (uniqueEmails(exact).length === 1) { cands = exact; }
    var uniq = [];
    cands.forEach(function (c) {
      if (!uniq.some(function (u) { return u.email === c.email; })) { uniq.push(c); }
    });
    if (!uniq.length) { return { none: true }; }
    if (uniq.length === 1) { return { email: uniq[0].email, match: uniq[0] }; }
    return { candidates: uniq };
  }
  function uniqueEmails(list) {
    var seen = {};
    return list.filter(function (c) { if (seen[c.email]) { return false; } seen[c.email] = true; return true; });
  }

  // ---- Drafting ---------------------------------------------------------------------------

  function article(word) { return /^[aeiou]/i.test(word) ? "an" : "a"; }

  function templateFields(person, ev, me) {
    var name = cleanName(person.name);
    var role = squash(ev.role);
    var year = me.year ? String(me.year) : "";
    return {
      name: name,
      first_name: firstName(name),
      last_name: name.split(" ").pop() || "",
      firm: ev.firm || "your firm",
      role: role,
      role_clause: role ? " as " + article(role) + " " + role : "",
      my_name: me.name || "",
      my_first_name: firstName(me.name || ""),
      my_school: me.school || "",
      my_major: me.major || "",
      my_interests: me.interests || "",
      my_year: year,
      my_year_short: year.slice(-2),
      my_email: me.pennEmail || "",
    };
  }

  function render(template, fields) {
    return String(template).replace(/\{(\w+)\}/g, function (all, key) {
      return Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : all;
    });
  }

  function unknownPlaceholders(template, fields) {
    var out = [];
    String(template).replace(/\{(\w+)\}/g, function (all, key) {
      if (!Object.prototype.hasOwnProperty.call(fields, key) && out.indexOf(key) < 0) { out.push(key); }
      return all;
    });
    return out;
  }

  /** The email for a person: their saved edits if any, otherwise rendered from the template. */
  function draftFor(person, settings) {
    var ev = evaluate(person, settings);
    var f = templateFields(person, ev, settings.me);
    return {
      subject: person.subjectOverride != null ? person.subjectOverride : render(settings.template.subject, f),
      body: person.bodyOverride != null ? person.bodyOverride : render(settings.template.body, f),
    };
  }

  function followupFor(person, settings) {
    var ev = evaluate(person, settings);
    var f = templateFields(person, ev, settings.me);
    var subject = (person.sentSubject || draftFor(person, settings).subject);
    return { subject: /^re:/i.test(subject) ? subject : "Re: " + subject, body: render(FOLLOWUP_BODY, f) };
  }

  function gmailComposeUrl(to, subject, body, account) {
    var q = encodeURIComponent;
    var params = "view=cm&fs=1&to=" + q(to) + "&su=" + q(subject) + "&body=" + q(body);
    if (account) { params = "authuser=" + q(account) + "&" + params; }
    return "https://mail.google.com/mail/?" + params;
  }

  // ---- Limits -----------------------------------------------------------------------------

  /** The next person the background auto-check should read, or null. */
  function nextToAutoCheck(people, settings) {
    var queue = people.filter(function (p) {
      if (p.status === "removed" || p.profile || (p.autoFailed || 0) >= 2) { return false; }
      if (String(p.linkedin_url || "").indexOf("https://www.linkedin.com/in/") !== 0) { return false; }
      return evaluate(p, settings).maybe;
    });
    // Most promising first: people who only need their class year confirmed (target firm + incoming).
    var years = settings.targeting.gradYears || [];
    var rank = function (p) {
      if (p.directoryYear && years.indexOf(p.directoryYear) >= 0) { return 0; } // confirmed senior, job unclear
      return /^Class year/.test(evaluate(p, settings).reason) ? 1 : 2;
    };
    queue.sort(function (a, b) {
      return (a.autoFailed || 0) - (b.autoFailed || 0) || rank(a) - rank(b) || (a.capturedAt || 0) - (b.capturedAt || 0);
    });
    return queue[0] || null;
  }

  function localDay(ts) {
    var d = new Date(ts || Date.now());
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  }

  function sentInLast24h(people, now) {
    var cutoff = (now || Date.now()) - 24 * 3600 * 1000;
    return people.filter(function (p) { return p.sentAt && p.sentAt >= cutoff; }).length;
  }

  // ---- CSV --------------------------------------------------------------------------------

  var CSV_COLUMNS = ["name", "headline", "location", "linkedin_url", "email", "status", "firm", "sent_at", "notes"];

  function csvCell(s) {
    s = String(s == null ? "" : s);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCsv(people, settings) {
    var rows = [CSV_COLUMNS];
    people.forEach(function (p) {
      var ev = evaluate(p, settings);
      rows.push([p.name, p.headline, p.location, p.linkedin_url, p.email, p.status, ev.firm,
        p.sentAt ? new Date(p.sentAt).toISOString() : "", p.notes]);
    });
    return rows.map(function (r) { return r.map(csvCell).join(","); }).join("\n");
  }

  function parseCsv(text) {
    var rows = [];
    var row = [];
    var cell = "";
    var inQ = false;
    text = String(text).replace(/^﻿/, "");
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (inQ) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') { inQ = false; }
        else { cell += ch; }
      } else if (ch === '"') { inQ = true; }
      else if (ch === ",") { row.push(cell); cell = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") { i++; }
        row.push(cell); rows.push(row); row = []; cell = "";
      } else { cell += ch; }
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    if (!rows.length) { return []; }
    var head = rows[0].map(function (h) { return h.trim().toLowerCase(); });
    return rows.slice(1).filter(function (r) { return r.some(Boolean); }).map(function (r) {
      var o = {};
      head.forEach(function (h, k) { o[h] = (r[k] || "").trim(); });
      return o;
    });
  }

  function normalizeLinkedinUrl(href) {
    var m = String(href || "").match(/linkedin\.com\/in\/([^/?#]+)|^\/in\/([^/?#]+)/);
    return m ? "https://www.linkedin.com/in/" + (m[1] || m[2]) : "";
  }

  var api = {
    DEFAULT_FIRMS: DEFAULT_FIRMS, DEFAULT_TEMPLATE: DEFAULT_TEMPLATE, BUILTIN_ALIASES: BUILTIN_ALIASES,
    currentSeniorYear: currentSeniorYear, defaultSettings: defaultSettings,
    squash: squash, cleanName: cleanName, firstName: firstName,
    matchFirm: matchFirm, aliasesFor: aliasesFor, parseClassYear: parseClassYear, parseHeadline: parseHeadline,
    evaluate: evaluate, parseProfileText: parseProfileText, parseDirectoryYear: parseDirectoryYear,
    isPennEmail: isPennEmail, extractPennEmail: extractPennEmail, searchName: searchName, pickEmail: pickEmail,
    templateFields: templateFields, render: render, unknownPlaceholders: unknownPlaceholders,
    draftFor: draftFor, followupFor: followupFor, gmailComposeUrl: gmailComposeUrl,
    sentInLast24h: sentInLast24h, nextToAutoCheck: nextToAutoCheck, localDay: localDay, toCsv: toCsv, parseCsv: parseCsv, normalizeLinkedinUrl: normalizeLinkedinUrl,
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  else { root.PennReachCore = api; }
})(typeof self !== "undefined" ? self : this);
