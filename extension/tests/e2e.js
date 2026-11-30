/*
 * End-to-end test: loads the unpacked extension in Chromium and drives the whole flow against
 * mock LinkedIn / Penn Directory / Gmail pages (fictional people only).
 *
 *   node extension/tests/e2e.js [--screenshots docs/]
 *
 * Needs Playwright with a full Chromium build (`npx playwright install chromium`).
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const EXT = path.resolve(__dirname, "..");
const shotsIdx = process.argv.indexOf("--screenshots");
const SHOTS = shotsIdx > 0 ? path.resolve(process.argv[shotsIdx + 1]) : null;

// ---- Mock LinkedIn results page (new-style layout: no <li>, no stable class names) ----
const card = (slug, name, head, loc, mutual = "") => `
<div class="r"><div class="r2">
  <a href="https://www.linkedin.com/in/${slug}/"><img alt=""></a>
  <div><div><p><a href="https://www.linkedin.com/in/${slug}/?trk=x"><span aria-hidden="true">${name}</span><span class="vh">View ${name}’s profile</span></a></p><p>· 2nd</p></div></div>
  <div><p>${head}</p><p>${loc}</p>${mutual}</div>
  <button>Connect</button>
</div></div>`;
const LINKEDIN = `<!doctype html><html><body><main><div class="results">
${card("taylor-brooks-example", "Taylor Brooks", "Stats @ Penn | Incoming @ Jane Street", "Philadelphia, PA",
  '<p><a href="https://www.linkedin.com/in/pat-mutual/">Pat Mutual</a> and 3 other mutual connections</p>')}
${card("jordan-lee-example", "Jordan Lee", "Incoming IB Analyst @ Goldman Sachs | Wharton '27", "New York, NY")}
${card("riley-park-example", "Riley Park", "Incoming SWE Intern @ Jane Street", "Wilmington, DE")}
${card("casey-nguyen-example", "Casey Nguyen", "Student at the University of Pennsylvania", "Philadelphia, PA")}
${card("morgan-reyes-example", "Morgan Reyes", "Econ @ Penn", "Philadelphia, PA")}
${card("avery-kim-example", "Avery Kim", "Sophomore @ Penn | Incoming @ Jane Street", "Philadelphia, PA")}
${card("drew-okafor-example", "Drew Okafor", "CS @ Penn", "Philadelphia, PA")}
${card("sam-ortiz-example", "Sam Ortiz", "Wharton Undergraduate", "Philadelphia, PA",
  "<p>Summary: …thrilled to be joining as an incoming analyst at Moelis next summer…</p>")}
</div></main></body></html>`;

// ---- Mock LinkedIn profile pages (headings carry LinkedIn's visually-hidden duplicate text) ----
const VH = 'style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"';
const section = (title, items) => `<section><h2><span aria-hidden="true">${title}</span><span ${VH}>${title}</span></h2><ul>${
  items.map((lines) => `<li>${lines.map((l) => `<div><span aria-hidden="true">${l}</span><span ${VH}>${l}</span></div>`).join("")}</li>`).join("")}</ul></section>`;
const PROFILES = {
  "drew-okafor-example": ["Drew Okafor", "CS @ Penn",
    [["Software Engineer", "Jane Street · Full-time", "Aug 2027 - Present", "New York, New York"]],
    [["University of Pennsylvania", "BSE, Computer Science", "2023 - 2027"]]],
  "taylor-brooks-example": ["Taylor Brooks", "Stats @ Penn | Incoming @ Jane Street",
    [["Quantitative Trader", "Jane Street · Full-time", "Aug 2027 - Present", "New York, New York"]],
    [["University of Pennsylvania", "Bachelor of Arts - BA, Statistics", "2023 - 2027"]]],
  "sam-ortiz-example": ["Sam Ortiz", "Wharton Undergraduate",
    [["Summer Analyst", "Moelis & Company · Full-time", "Jun 2027 - Aug 2027"]],
    [["The Wharton School", "BS, Economics", "2025 - 2029"]]],
  "morgan-reyes-example": ["Morgan Reyes", "Econ @ Penn",
    [["Analyst", "Evercore · Full-time", "Jul 2027 - Present", "New York, New York"],
     ["Summer Analyst", "Evercore · Internship", "Jun 2026 - Aug 2026 · 3 mos"]],
    [["University of Pennsylvania", "Bachelor of Arts - BA, Economics", "2023 - 2027"]]],
  "casey-nguyen-example": ["Casey Nguyen", "Student at the University of Pennsylvania",
    [["Research Assistant", "Penn Medicine · Part-time", "Sep 2024 - Present"]],
    [["University of Pennsylvania", "2024 - 2028"]]],
};
const profilePage = (slug) => {
  const [name, head, exp, edu] = PROFILES[slug] || ["Unknown", "", [], []];
  return `<!doctype html><html><body><main><section><h1>${name}</h1><div>${head}</div></section>
    <section><h2>About</h2><div>Hi!</div></section>${section("Experience", exp)}${section("Education", edu)}
    <section><h2>Skills</h2><div>Excel</div></section></main></body></html>`;
};

// ---- Mock Penn Directory (same FAST-framework structure as the real one) ----
const DIRECTORY_DB = {
  brooks: [["Brooks, Taylor Ann", "Student - Mathematics, Class of 2027 College of Arts & Sciences", "tbrooks@sas.upenn.edu"]],
  reyes: [["Reyes, Morgan Lee", "Student - Economics, Class of 2028", "mreyes@sas.upenn.edu"]],
  ortiz: [["Ortiz, Sam", "Student - Wharton Undergraduate, Class of 2029", "sortiz@wharton.upenn.edu"]],
  okafor: [["Okafor, Drew", "Student - Computer Science, Class of 2027 SEAS", "dokafor@seas.upenn.edu"]],
  lee: [["Lee, Jordan A", "Student - Finance Wharton", "jlee1@wharton.upenn.edu"],
        ["Lee, Jordan B", "Student - CIS SEAS", "jlee2@seas.upenn.edu"]],
};
let loggedIn = false;
let fieldIds = null;
const rid = () => "W" + Math.random().toString(36).slice(2, 8).toUpperCase();
function formPage() {
  fieldIds = { first: rid(), aff: rid(), btn: rid() };
  return `<!doctype html><html><body>
  <a href="#" onclick="return fastGoToUrl(event, 'fast.do?fastButtonId=NAVSEARCH','','NAVSEARCH',false);" title="Search the Penn Directory"><img alt="Search"></a>
  <form name="searchPerson" id="searchPerson" method="post" action="fast.do"><input type="hidden" name="fastButtonId" />
  <table><tr><td>Last name:</td><td><input type="text" name="lastName"></td></tr>
  <tr><td>First name:</td><td><input type="text" name="${fieldIds.first}"></td></tr>
  <tr><td>Affiliation:</td><td><select name="${fieldIds.aff}"><option value="Any">Any</option><option value="STU">Student</option></select></td></tr></table>
  <a href="#" onclick="return fastSubmitForm(event, '${fieldIds.btn}', 'searchPerson', false, '',null,false);" class="submitButton"><span>Search</span></a>
  </form></body></html>`;
}
function resultsPage(params) {
  const last = (params.get("lastName") || "").toLowerCase();
  const first = (params.get(fieldIds.first) || "").toLowerCase();
  assert.equal(params.get(fieldIds.aff), "STU", "searches students only");
  assert.equal(params.get("fastButtonId"), fieldIds.btn, "submits with the Search button id");
  const rows = (DIRECTORY_DB[last] || []).filter(([n]) => !first || n.toLowerCase().includes(", " + first));
  const tr = rows.map(([n, aff, email]) => `<tr class="lookupbody"><td><a href="#">${n}</a></td><td>${aff}</td>
    <td>Email: ${loggedIn ? `<a href="mailto:${email}">${email}</a>` : '<a href="#"><span>[Login]</span></a>'}</td></tr>`).join("");
  return `<!doctype html><html><body>
  <a href="#" onclick="return fastGoToUrl(event, 'fast.do?fastButtonId=AGAIN','','AGAIN',false);" class="submitButton"><span>Search Again</span></a>
  <table>${tr}</table></body></html>`;
}

async function main() {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "pennreach-e2e-"));
  const ctx = await chromium.launchPersistentContext(userDir, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
    // Anything not mocked below goes to a dead proxy, so the test never touches the real internet.
    proxy: { server: "http://127.0.0.1:9" },
    viewport: { width: 420, height: 900 },
    deviceScaleFactor: SHOTS ? 2 : 1,
  });
  const directoryRequests = [];
  await ctx.route("https://www.linkedin.com/**", (r) => {
    const m = new URL(r.request().url()).pathname.match(/^\/in\/([^/]+)/);
    return r.fulfill({ contentType: "text/html; charset=utf-8", body: m ? profilePage(m[1]) : LINKEDIN });
  });
  await ctx.route("https://directory.apps.upenn.edu/**", async (r) => {
    const req = r.request();
    if (!new URL(req.url()).pathname.endsWith("/fast.do")) { return r.fulfill({ status: 404, body: "" }); }
    directoryRequests.push(req.method());
    if (req.method() === "POST") {
      return r.fulfill({ contentType: "text/html; charset=utf-8", body: resultsPage(new URLSearchParams(req.postData() || "")) });
    }
    return r.fulfill({ contentType: "text/html; charset=utf-8", body: formPage() });
  });

  let [sw] = ctx.serviceWorkers();
  if (!sw) { sw = await ctx.waitForEvent("serviceworker"); }
  const extId = new URL(sw.url()).host;
  const panel = await ctx.newPage();
  const errs = [];
  panel.on("pageerror", (e) => errs.push(String(e)));
  panel.on("console", (m) => { if (m.type() === "error") { errs.push(m.text()); } });
  await panel.goto(`chrome-extension://${extId}/sidepanel/sidepanel.html`);
  const shot = async (name) => {
    if (!SHOTS) { return; }
    await panel.evaluate(() => window.scrollTo(0, 0));
    await panel.waitForTimeout(200);
    await panel.screenshot({ path: path.join(SHOTS, name), fullPage: true });
  };

  // 1. Onboarding
  await panel.getByText("Welcome to PennReach").waitFor();
  await shot("01-welcome.png");
  await panel.getByLabel("Your name").fill("Alex Chen");
  await panel.getByLabel("Major").fill("Economics");
  await panel.getByLabel("Interests").fill("finance and tech");
  await panel.getByLabel("Your Penn email").fill("alexchen@sas.upenn.edu");
  await panel.getByRole("button", { name: "Save & start" }).click();
  await panel.getByText("Collect people from LinkedIn").waitFor();

  // 2. Auto-collect from a LinkedIn search
  const li = await ctx.newPage();
  await li.goto("https://www.linkedin.com/search/results/people/?keywords=incoming");
  await li.locator("#pennreach-toast").waitFor({ state: "attached", timeout: 10000 });
  await panel.bringToFront();
  try { await panel.getByText("Matches (1)").waitFor({ timeout: 10000 }); } catch (e) { console.log("PANEL:", (await panel.locator("main").innerText()).slice(0, 1500)); console.log("STORE:", JSON.stringify(await sw.evaluate(() => chrome.storage.local.get(null))).slice(0, 2000)); throw e; }
  assert.equal(await panel.locator(".person .name", { hasText: "Pat Mutual" }).count(), 0, "mutual connections are not people");
  await panel.getByText("Check their profile (5)").waitFor();
  await panel.locator(".person", { hasText: "Taylor Brooks" }).getByText("Class year not confirmed yet").waitFor();
  assert.match(await panel.locator(".person", { hasText: "Sam Ortiz" }).innerText(), /Moelis/, "snippet line counts");
  await panel.getByText("Filtered out (2)").click();
  await panel.getByText("Internship (SWE Intern)").waitFor();
  await panel.locator(".person", { hasText: "Avery Kim" }).getByText("Class of 2029").waitFor();
  await panel.locator("#flash").evaluate((e) => { e.hidden = true; });
  await shot("02-people.png");
  console.log("✓ auto-collect: 1 confirmed match, 5 to check (2 only need their year), sophomore + intern filtered at once");

  // 3. Penn Directory first: emails + class years for matches AND unclear people, before any profile checks.
  await panel.getByText("check class years in the Penn Directory first").waitFor();
  await panel.getByRole("button", { name: "Look up 6 now →" }).click();
  await panel.getByText(/Opened the Penn Directory/).waitFor();
  let dirTab = null;
  for (let i = 0; i < 50 && !dirTab; i++) {
    dirTab = ctx.pages().find((p) => p.url().startsWith("https://directory.apps.upenn.edu"));
    if (!dirTab) { await panel.waitForTimeout(100); }
  }
  assert.ok(dirTab, "directory tab opened");
  // Tabs the extension opens skip Playwright's routing on their first load; reload through the mock.
  await dirTab.goto("https://directory.apps.upenn.edu/directory/jsp/fast.do");
  await panel.bringToFront();
  await panel.getByRole("button", { name: "Look up 6 people" }).click();
  await panel.getByText(/not logged in to the Penn Directory/).waitFor({ timeout: 15000 });
  console.log("✓ logged-out directory detected");

  loggedIn = true;
  await panel.bringToFront();
  await panel.getByRole("button", { name: /^Look up \d+ people$/ }).click();
  await panel.getByText(/Done: found 4 emails, 1 need you to choose.* 2 aren't graduating in 2027/).waitFor({ timeout: 60000 });
  await panel.getByText("Choose the right person (1)").waitFor();
  await shot("03-emails.png");
  await panel.locator(".candidate", { hasText: "jlee2@seas.upenn.edu" }).getByRole("button", { name: "Use" }).click();
  await panel.getByText("Found (2)").waitFor();
  assert.ok(directoryRequests.includes("POST"));
  await panel.getByText("Penn Directory: Student - Mathematics, Class of 2027 College of Arts & Sciences").waitFor();
  console.log("✓ directory first: emails found, namesake picked, directory info shown");

  await panel.getByRole("tab", { name: "1. People" }).click();
  await panel.getByText("Matches (2)").waitFor(); // Jordan + Taylor (headline firm + directory 2027)
  await panel.getByText("Class of 2028 (Penn Directory)").waitFor();
  await panel.getByText("Class of 2029 (Penn Directory)").waitFor();
  await panel.getByText("Check their profile (2)").waitFor(); // Drew (confirmed 2027, job unclear) + Casey (no listing)
  console.log("✓ directory class years: 2 non-seniors dropped with no LinkedIn visit; Taylor confirmed");

  // 3b. Manual profile check for the one person the directory couldn't place
  await panel.locator(".person", { hasText: "Casey Nguyen" }).getByRole("button", { name: "Open" }).click();
  let profTab = null;
  for (let i = 0; i < 50 && !profTab; i++) {
    profTab = ctx.pages().find((p) => p.url().includes("/in/casey-nguyen-example"));
    if (!profTab) { await panel.waitForTimeout(100); }
  }
  assert.ok(profTab, "profile tab opened");
  await profTab.goto("https://www.linkedin.com/in/casey-nguyen-example/"); // route the extension-opened tab
  await profTab.locator("#pennreach-toast", { hasText: "Class of 2028" }).waitFor({ timeout: 10000 });
  await panel.bringToFront();
  await panel.getByText("Class of 2028 (profile)").waitFor({ timeout: 10000 });
  console.log("✓ manual profile check: class year read from Education");

  // 3c. Background auto-check reads the remaining confirmed senior's profile with no clicks.
  // (Pre-create the background tab so Playwright's mock routing applies to it.)
  const autoTab = await ctx.newPage();
  await autoTab.goto("about:blank");
  await panel.bringToFront();
  await panel.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    settings.autoCheck = Object.assign({}, settings.autoCheck, { minDelaySec: 3, maxDelaySec: 3 });
    await chrome.storage.local.set({ settings });
  });
  await panel.waitForTimeout(500); // let the scheduler handle that settings change first
  await panel.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: "about:blank" });
    await chrome.storage.local.set({ "ui:auto": { tabId: tabs[0].id } });
  });
  let warned = "";
  panel.once("dialog", (d) => { warned = d.message(); d.accept(); });
  await panel.locator(".toggle", { hasText: "Auto-check in the background" }).locator(".switch").click();
  await panel.getByText("Auto-check is on").waitFor();
  assert.match(warned, /LinkedIn's User Agreement/, "risk warning shown before enabling");
  try { await panel.getByText("Matches (3)").waitFor({ timeout: 45000 }); } catch (e) {
    console.log("AUTO:", JSON.stringify(await panel.evaluate(async () => {
      const all = await chrome.storage.local.get(null);
      return { auto: all["ui:auto"], checking: all["ui:checking"], drew: all["p:https://www.linkedin.com/in/drew-okafor-example"] };
    }), null, 1));
    throw e;
  }
  await panel.locator(".person", { hasText: "Drew Okafor" }).getByText("Confirmed on profile").waitFor();
  assert.equal(await panel.getByText(/Check their profile \(/).count(), 0);
  console.log("✓ background auto-check: confirmed senior's Jane Street role read without clicks");
  await panel.getByRole("tab", { name: "2. Emails" }).click();
  await panel.getByText("Found (3)").waitFor();

  // 4. Send via Gmail
  await panel.getByRole("button", { name: "Next: review & send →" }).click();
  await panel.getByText("You can send 15 more today").waitFor();
  await shot("04-send.png");
  const taylorCard = panel.locator(".card", { hasText: "To: tbrooks@sas.upenn.edu" });
  try { await taylorCard.getByText("Hi Taylor,").waitFor({ timeout: 5000 }); } catch (e) { console.log("SEND:", (await taylorCard.innerHTML()).slice(0, 2500)); console.log("ERRS:", errs.join("\n")); throw e; }
  assert.match(await taylorCard.locator(".body").innerText(), /joining Jane Street after graduation/);
  const [gmail] = await Promise.all([ctx.waitForEvent("page"), taylorCard.getByRole("button", { name: "Open in Gmail" }).click()]);
  // Read the compose URL from Chrome's tab list (the request itself goes nowhere).
  let composeUrl = "";
  for (let i = 0; i < 50 && !composeUrl; i++) {
    const tabs = await panel.evaluate(() => chrome.tabs.query({}));
    const t = tabs.find((x) => (x.pendingUrl || x.url || "").startsWith("https://mail.google.com/"));
    composeUrl = t ? (t.pendingUrl || t.url) : "";
    if (!composeUrl) { await panel.waitForTimeout(100); }
  }
  const u = new URL(composeUrl);
  assert.equal(u.host, "mail.google.com");
  assert.equal(u.searchParams.get("to"), "tbrooks@sas.upenn.edu");
  assert.equal(u.searchParams.get("authuser"), "alexchen@sas.upenn.edu");
  assert.match(u.searchParams.get("body"), /^Hi Taylor,/);
  await gmail.close();
  await panel.bringToFront();
  await taylorCard.getByRole("button", { name: "Yes, sent ✓" }).click();
  console.log("✓ Gmail compose opened pre-filled; marked sent after confirmation");

  // Edit the other draft
  const jordanCard = panel.locator(".card", { hasText: "To: jlee2@seas.upenn.edu" });
  await jordanCard.getByRole("button", { name: "Edit" }).click();
  await jordanCard.getByLabel("Subject").fill("Wharton freshman, coffee?");
  await jordanCard.getByRole("button", { name: "Save" }).click();
  await jordanCard.getByText("Wharton freshman, coffee?").waitFor();
  console.log("✓ draft edits are saved");

  // 5. Tracker
  await panel.getByRole("tab", { name: "Tracker" }).click();
  await panel.locator(".stat", { hasText: "Sent" }).getByText("1").waitFor();
  await panel.getByRole("button", { name: "They replied" }).click();
  await panel.getByText("Replied", { exact: true }).first().waitFor();
  await shot("05-tracker.png");
  console.log("✓ tracker shows sent + reply");

  // 6. Daily cap blocks more sends
  await panel.locator("#settings-btn").click();
  await panel.getByLabel("Max emails per day").fill("1");
  await panel.getByRole("button", { name: "Save settings" }).click();
  await panel.getByRole("tab", { name: "3. Send" }).click();
  await panel.getByText("Daily limit reached").waitFor();
  assert.ok(await jordanCard.getByRole("button", { name: "Open in Gmail" }).isDisabled());
  console.log("✓ daily cap disables sending");

  await ctx.close();
  console.log("\nAll end-to-end checks passed.");
}

main().catch((e) => { console.error(e); process.exit(1); });
