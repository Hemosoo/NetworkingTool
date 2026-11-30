// Run: node --test extension/tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../lib/core.js");

const FIRMS = ["Goldman Sachs", "Citadel", "Citadel Securities", "Bain Capital", "Bain & Company",
  "SIG", "J.P. Morgan", "Jane Street", "McKinsey", "Evercore", "Strategy&"];

function settings(over = {}) {
  const s = Core.defaultSettings(new Date("2026-11-20"));
  s.targeting.firms = FIRMS;
  s.me = { name: "Alex Chen", school: "the College", major: "Economics", year: 2030, interests: "finance", pennEmail: "alexchen@sas.upenn.edu" };
  return Object.assign(s, over);
}

test("senior class year rolls over in July", () => {
  assert.equal(Core.currentSeniorYear(new Date("2026-11-20")), 2027);
  assert.equal(Core.currentSeniorYear(new Date("2027-03-01")), 2027);
  assert.equal(Core.currentSeniorYear(new Date("2027-08-01")), 2028);
});

test("parses incoming role, firm and class year", () => {
  const p = Core.parseHeadline("Incoming IB Analyst @ Goldman Sachs | Wharton '27", FIRMS);
  assert.deepEqual([p.isIncoming, p.firm, p.role, p.classYear], [true, "Goldman Sachs", "IB Analyst", 2027]);
  const r = Core.parseHeadline("Returning Trader at Citadel Securities", FIRMS);
  assert.deepEqual([r.firm, r.role], ["Citadel Securities", "Trader"]);
});

test("firm matching: longest wins, aliases, short caps are case-sensitive", () => {
  assert.equal(Core.matchFirm("Bain Capital PE", FIRMS, Core.aliasesFor(FIRMS)), "Bain Capital");
  assert.equal(Core.parseHeadline("Future Consultant, Bain", FIRMS).firm, "Bain & Company");
  assert.equal(Core.parseHeadline("Econ @ Penn | Incoming @JPMorganChase", FIRMS).firm, "J.P. Morgan");
  assert.equal(Core.parseHeadline("Incoming Intern at Susquehanna International Group", FIRMS).firm, "SIG");
  assert.equal(Core.parseHeadline("Penn '27 | Incoming Associate at Strategy&", FIRMS).firm, "Strategy&");
  assert.equal(Core.matchFirm("designer", FIRMS, {}), "");
  assert.equal(Core.matchFirm("gs rocks", ["Goldman Sachs"], { GS: "Goldman Sachs" }), "");
});

test("class years", () => {
  for (const [t, y] of [["Penn C'27", 2027], ["W27", 2027], ["Class of 2028", 2028], ["Penn ’26", 2026]]) {
    assert.equal(Core.parseClassYear(t), y, t);
  }
  assert.equal(Core.parseClassYear("24/7 hustle"), null);
});

test("evaluate keeps incoming seniors at target firms and explains the rest", () => {
  const s = settings();
  const ev = (headline) => Core.evaluate({ name: "X Y", headline }, s);
  assert.equal(ev("Stats @ Penn '27 | Incoming @ Jane Street").keep, true);
  // Looks right but no class year anywhere yet: confirm before counting as a match.
  assert.equal(ev("Stats @ Penn | Incoming @ Jane Street").maybe, true);
  assert.equal(ev("Stats @ Penn | Incoming @ Jane Street").reason, "Class year not confirmed yet");
  assert.equal(ev("Incoming Analyst at Some Startup").reason, "Not at a target firm");
  assert.equal(ev("Analyst at Accenture").reason, "Not at a target firm");
  assert.equal(ev("Analyst at Accenture").maybe, false);
  // School-only headlines and target firms without "incoming" are unclear, not rejected.
  assert.equal(ev("Student at the University of Pennsylvania").maybe, true);
  assert.equal(ev("Math @ Penn").maybe, true);
  assert.equal(ev("Analyst at Goldman Sachs").maybe, true);
  assert.equal(ev("Incoming Summer Analyst @ Evercore | Wharton '28").reason, "Class of 2028");
  assert.match(ev("Incoming SWE Intern @ Jane Street").reason, /Internship/);
  assert.equal(ev("").reason, "No headline captured");
});

test("names", () => {
  assert.equal(Core.cleanName("Priya Patel (she/her) 🚀"), "Priya Patel");
  assert.equal(Core.cleanName("Jane Doe, CFA"), "Jane Doe");
  assert.equal(Core.firstName("Mary-Kate O'Neil"), "Mary-Kate");
  assert.deepEqual(Core.searchName("Taylor Ann Brooks"), { first: "Taylor", last: "Brooks" });
  assert.equal(Core.searchName("Sam L."), null);
});

test("penn email validation and extraction", () => {
  assert.ok(Core.isPennEmail("jdoe@wharton.upenn.edu"));
  assert.ok(!Core.isPennEmail("jdoe@gmail.com"));
  assert.ok(!Core.isPennEmail("jdoe@upenn.edu.evil.com"));
  assert.equal(Core.extractPennEmail("Doe, Jane  JDoe@SEAS.upenn.edu  CIS"), "jdoe@seas.upenn.edu");
});

test("pickEmail: single, first-name preference, ambiguous, none", () => {
  const one = Core.pickEmail("Taylor Brooks", [{ name: "Brooks, Taylor Ann", affiliation: "Student", email: "tb@sas.upenn.edu" }]);
  assert.equal(one.email, "tb@sas.upenn.edu");
  const pref = Core.pickEmail("Taylor Brooks", [
    { name: "Brooks, Taylor", affiliation: "Student", email: "tb@sas.upenn.edu" },
    { name: "Brooks, Jordan", affiliation: "Student", email: "jb@seas.upenn.edu" }]);
  assert.equal(pref.email, "tb@sas.upenn.edu");
  const amb = Core.pickEmail("Jordan Lee", [
    { name: "Lee, Jordan A", affiliation: "Wharton", email: "jlee1@wharton.upenn.edu" },
    { name: "Lee, Jordan B", affiliation: "SEAS", email: "jlee2@seas.upenn.edu" }]);
  assert.equal(amb.candidates.length, 2);
  assert.ok(Core.pickEmail("Morgan Reyes", [{ name: "Reyes, Morgan", affiliation: "Student", email: "" }]).none);
});

test("drafts render personal fields, and saved edits win", () => {
  const s = settings();
  const p = { name: "Priya Patel (she/her)", headline: "Returning Software Engineer at Jane Street" };
  const d = Core.draftFor(p, s);
  assert.equal(d.subject, "Penn freshman — coffee chat?");
  assert.match(d.body, /^Hi Priya,/);
  assert.match(d.body, /joining Jane Street as a Software Engineer after graduation/);
  assert.match(d.body, /Alex Chen\nPenn '30/);
  const edited = Core.draftFor(Object.assign({ subjectOverride: "Hey!", bodyOverride: "Custom" }, p), s);
  assert.deepEqual(edited, { subject: "Hey!", body: "Custom" });
  assert.deepEqual(Core.unknownPlaceholders("Hi {nickname} {first_name}", Core.templateFields(p, { firm: "", role: "" }, s.me)), ["nickname"]);
  const f = Core.followupFor(Object.assign({ sentSubject: "Coffee?" }, p), s);
  assert.equal(f.subject, "Re: Coffee?");
});

test("gmail compose url encodes everything and picks the Penn account", () => {
  const body = "Hi Taylor,\n\nCoffee & a chat? 100% my treat — thanks!\n";
  const u = new URL(Core.gmailComposeUrl("tb@sas.upenn.edu", "Coffee & chat?", body, "me@sas.upenn.edu"));
  assert.equal(u.origin + u.pathname, "https://mail.google.com/mail/");
  assert.equal(u.searchParams.get("to"), "tb@sas.upenn.edu");
  assert.equal(u.searchParams.get("su"), "Coffee & chat?");
  assert.equal(u.searchParams.get("body"), body);
  assert.equal(u.searchParams.get("authuser"), "me@sas.upenn.edu");
  assert.equal(u.searchParams.get("view"), "cm");
});

test("daily cap counts a rolling 24h window", () => {
  const now = Date.now();
  const people = [{ sentAt: now - 3600e3 }, { sentAt: now - 25 * 3600e3 }, {}];
  assert.equal(Core.sentInLast24h(people, now), 1);
});

test("csv round trip with quotes, commas and newlines", () => {
  const s = settings();
  const people = [{ name: 'Jordan "JJ" Lee', headline: "Incoming Analyst, Goldman Sachs", location: "Philadelphia, PA",
    linkedin_url: "https://www.linkedin.com/in/jordan-lee-example", email: "jl@upenn.edu", status: "sent", notes: "line1\nline2" }];
  const rows = Core.parseCsv(Core.toCsv(people, s));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Jordan "JJ" Lee');
  assert.equal(rows[0].location, "Philadelphia, PA");
  assert.equal(rows[0].firm, "Goldman Sachs");
  assert.equal(rows[0].notes, "line1\nline2");
  assert.equal(Core.normalizeLinkedinUrl("/in/abc-123?miniProfileUrn=x"), "https://www.linkedin.com/in/abc-123");
});

// ---- Profile pages ----------------------------------------------------------------------------

const NOW = new Date("2026-11-30");
const PROFILE = (experience, education) => [
  "Morgan Reyes", "Econ @ Penn", "Philadelphia, Pennsylvania", "About", "Hi there.",
  "Activity", "12 followers",
  "Experience", "Experience", ...experience,
  "Education", "Education", ...education,
  "Skills", "Excel",
].join("\n");

test("profile: future-dated role at a target firm counts as incoming", () => {
  const r = Core.parseProfileText(PROFILE(
    ["Analyst", "Evercore · Full-time", "Jul 2027 - Present", "New York, New York",
     "Summer Analyst", "Evercore · Internship", "Jun 2026 - Aug 2026 · 3 mos"],
    ["University of Pennsylvania", "Bachelor of Arts - BA, Economics", "2023 - 2027"]), FIRMS, NOW);
  assert.equal(r.found, true);
  assert.equal(r.incoming.firm, "Evercore");
  assert.equal(r.incoming.role, "Analyst");
  assert.equal(r.incoming.start, "2027-07");
  assert.equal(r.incoming.intern, false);
  assert.equal(r.classYear, 2027);
});

test("profile: grouped company layout and 'Incoming' title without a future date", () => {
  const r = Core.parseProfileText(PROFILE(
    ["Jane Street", "2 yrs", "Incoming Quantitative Trader", "Full-time", "Aug 2026 - Present",
     "Trading Intern", "Jun 2025 - Aug 2025 · 3 mos"],
    ["The Wharton School", "BS, Economics", "Sep 2022 - May 2026",
     "University of Pennsylvania", "Bachelor of Science in Engineering", "2022 - 2026"]), FIRMS, NOW);
  assert.equal(r.incoming.firm, "Jane Street");
  assert.equal(r.incoming.role, "Incoming Quantitative Trader");
  assert.equal(r.classYear, 2026);
});

test("profile: no upcoming role, a non-target firm, and an upcoming internship", () => {
  const none = Core.parseProfileText(PROFILE(["Research Assistant", "Penn Medicine · Part-time", "Sep 2024 - Present"],
    ["University of Pennsylvania", "2024 - 2028"]), FIRMS, NOW);
  assert.equal(none.incoming, null);
  assert.equal(none.classYear, 2028);
  const other = Core.parseProfileText(PROFILE(["Analyst", "Accenture · Full-time", "Aug 2027 - Present"], []), FIRMS, NOW);
  assert.equal(other.incoming.firm, "");
  assert.equal(other.incoming.company, "Accenture");
  const intern = Core.parseProfileText(PROFILE(["Summer Analyst", "Goldman Sachs · Internship", "Jun 2027 - Aug 2027"], []), FIRMS, NOW);
  assert.equal(intern.incoming.intern, true);
  assert.equal(Core.parseProfileText("Morgan Reyes\nEcon @ Penn\nAbout", FIRMS, NOW).found, false);
});

test("evaluate uses profile and directory evidence over the headline", () => {
  const s = settings();
  const base = { name: "Morgan Reyes", headline: "Econ @ Penn" };
  assert.equal(Core.evaluate(base, s).maybe, true);
  const incoming = Object.assign({}, base, { profile: { found: true, hasExperience: true, classYear: 2027,
    incoming: { firm: "Evercore", company: "Evercore", role: "Analyst", start: "2027-07", intern: false } } });
  const ev = Core.evaluate(incoming, s);
  assert.deepEqual([ev.keep, ev.firm, ev.source, ev.classYear, ev.yearSource], [true, "Evercore", "profile", 2027, "profile"]);
  const nothing = Object.assign({}, base, { profile: { found: true, hasExperience: true, incoming: null } });
  assert.equal(Core.evaluate(nothing, s).reason, "Profile shows no upcoming role");
  const other = Object.assign({}, base, { profile: { found: true, hasExperience: true,
    incoming: { firm: "", company: "Accenture", role: "Analyst", intern: false } } });
  assert.equal(Core.evaluate(other, s).reason, "Incoming at Accenture (not a target firm)");
  const junior = Object.assign({}, incoming, { directoryYear: 2028 });
  assert.equal(Core.evaluate(junior, s).reason, "Class of 2028 (Penn Directory)");
});

test("directory class year: explicit year, class of, or standing", () => {
  assert.equal(Core.parseDirectoryYear("Student - Economics, Class of 2027"), 2027);
  assert.equal(Core.parseDirectoryYear("Student - Wharton Undergraduate 2028"), 2028);
  assert.equal(Core.parseDirectoryYear("Student - Senior, College", new Date("2026-11-30")), 2027);
  assert.equal(Core.parseDirectoryYear("Student - Junior", new Date("2026-11-30")), 2028);
  assert.equal(Core.parseDirectoryYear("Student - Mathematics College of Arts & Sciences"), null);
});

test("auto-check picks unclear, unchecked people; skips removed, checked and repeatedly failed ones", () => {
  const s = settings();
  const u = (slug, extra = {}) => Object.assign({ name: "X " + slug, headline: "Econ @ Penn",
    linkedin_url: "https://www.linkedin.com/in/" + slug, capturedAt: 1, status: "new" }, extra);
  const people = [
    u("clear", { headline: "Incoming Analyst @ Evercore | W'27" }),
    u("checked", { profile: { found: true, hasExperience: true, incoming: null } }),
    u("removed", { status: "removed" }),
    u("failed", { autoFailed: 2 }),
    u("manual", { linkedin_url: "manual:x" }),
    u("retry", { autoFailed: 1, capturedAt: 0 }),
    u("fresh", { capturedAt: 5 }),
  ];
  assert.equal(Core.nextToAutoCheck(people, s).linkedin_url.split("/").pop(), "fresh");
  assert.equal(Core.nextToAutoCheck(people.filter((p) => !p.linkedin_url.endsWith("fresh")), s).linkedin_url.split("/").pop(), "retry");
  assert.equal(Core.nextToAutoCheck([people[0], people[1]], s), null);
  assert.equal(Core.defaultSettings().autoCheck.enabled, false, "off by default");
  assert.deepEqual([Core.defaultSettings().autoCheck.minDelaySec, Core.defaultSettings().autoCheck.maxDelaySec, Core.defaultSettings().autoCheck.perDay], [5, 10, 40]);
});

test("underclassmen are filtered before any profile check", () => {
  const s = settings();
  const ev = (headline) => Core.evaluate({ name: "X Y", headline }, s);
  assert.equal(ev("Sophomore @ Penn | Incoming @ Jane Street").reason, "Class of 2029");
  assert.equal(ev("First-year at Wharton").reason, "Class of 2030");
  assert.equal(ev("Econ @ Penn C'29").reason, "Class of 2029");
  assert.equal(ev("Econ @ Penn C'29").maybe, false, "never queued for a profile check");
  assert.notEqual(ev("Senior Analyst at Goldman Sachs").reason, "Class of 2027", "'Senior' in a job title is not a class year");
});

test("profile: a short future role counts as an internship even without the word", () => {
  const r = Core.parseProfileText(PROFILE(["Software Engineer", "Google · Full-time", "Jun 2027 - Aug 2027"],
    ["University of Pennsylvania", "2025 - 2029"]), ["Google"], NOW);
  assert.equal(r.incoming.intern, true);
  assert.equal(r.classYear, 2029);
  const s = settings(); s.targeting.firms = ["Google"];
  const ev = Core.evaluate({ name: "X Y", headline: "CS @ Penn | Incoming SWE @ Google", profile: Object.assign({ checkedAt: 1 }, r) }, s);
  assert.equal(ev.reason, "Class of 2029 (profile)");
});

test("auto-check does year confirmations before vaguer profiles", () => {
  const s = settings();
  const vague = { name: "A B", headline: "Econ @ Penn", linkedin_url: "https://www.linkedin.com/in/vague", capturedAt: 1, status: "new" };
  const yearOnly = { name: "C D", headline: "Incoming @ Jane Street", linkedin_url: "https://www.linkedin.com/in/yearonly", capturedAt: 9, status: "new" };
  assert.equal(Core.nextToAutoCheck([vague, yearOnly], s).linkedin_url, yearOnly.linkedin_url);
});
