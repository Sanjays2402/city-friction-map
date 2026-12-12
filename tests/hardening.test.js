import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../server/store.js";

const body = {
  category: "queue",
  title: "Coffee queue",
  location: "Market Street",
  description: "",
  lat: 37.77,
  lng: -122.42,
  severity: 2,
};
const AUTHOR = "author-visitor-0001";
const OTHER = "other-visitor-00002";

function fresh(t) {
  const store = createStore(":memory:", false);
  t.after(() => store.close());
  return store;
}

test("report payloads never expose the creator visitor id", (t) => {
  const store = fresh(t);
  const { report } = store.create(body, AUTHOR);
  assert.equal("creator" in report, false);
  assert.equal(report.isAuthor, true);

  const [listed] = store.list({ viewer: OTHER });
  assert.equal("creator" in listed, false);
  assert.equal(listed.isAuthor, false);
  assert.equal(store.list({ viewer: AUTHOR })[0].isAuthor, true);
  assert.equal(store.list()[0].isAuthor, false);

  const fetched = store.get(report.id, OTHER);
  assert.equal("creator" in fetched, false);
  assert.equal(fetched.isAuthor, false);
  assert.equal(store.get(report.id, AUTHOR).isAuthor, true);

  const voted = store.vote(report.id, OTHER, "confirm");
  assert.equal("creator" in voted, false);
  assert.equal(voted.isAuthor, false);
});

test("hidden reports are tombstones for everyone but author and moderators", (t) => {
  const store = fresh(t);
  const { report } = store.create(body, AUTHOR);
  store.addComment(report.id, OTHER, { body: "Saw it too" });
  for (const v of ["flagger-visitor-001", "flagger-visitor-002", "flagger-visitor-003"])
    store.flag(report.id, v, "spam");

  const [listed] = store.list({ viewer: OTHER });
  assert.equal(listed.hidden, true);
  assert.equal(listed.title, undefined);
  assert.equal(listed.location, undefined);
  assert.equal(listed.lat, undefined);
  assert.equal(store.get(report.id, OTHER).title, undefined);
  // The author can still see their own report, and the moderation
  // queue still gets the full record.
  assert.equal(store.get(report.id, AUTHOR).title, body.title);
  assert.equal(store.flaggedReports()[0].title, body.title);
  assert.throws(() => store.listComments(report.id), /hidden/);
});

test("deleting a report removes its notifications, merging repoints them", (t) => {
  const store = fresh(t);
  const { report } = store.create(body, AUTHOR);
  store.addComment(report.id, OTHER, { body: "Saw it too" });
  assert.equal(store.listNotifications(AUTHOR).items.length, 1);
  store.moderate(report.id, "delete");
  assert.equal(store.listNotifications(AUTHOR).items.length, 0);

  const a = store.create(body, AUTHOR).report;
  const b = store.create(
    { ...body, title: "Another queue", lat: 37.79, lng: -122.4 },
    OTHER,
  ).report;
  store.addComment(a.id, OTHER, { body: "Still there" });
  store.mergeReports(a.id, b.id);
  const notes = store.listNotifications(AUTHOR).items;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].reportId, b.id);
});

test("merging into a hidden report is refused", (t) => {
  const store = fresh(t);
  const a = store.create(body, AUTHOR).report;
  const b = store.create(
    { ...body, title: "Another queue", lat: 37.79, lng: -122.4 },
    OTHER,
  ).report;
  for (const v of ["flagger-visitor-001", "flagger-visitor-002", "flagger-visitor-003"])
    store.flag(b.id, v, "spam");
  assert.throws(() => store.mergeReports(a.id, b.id), /Restore the target/);
});

test("reposting a report you already confirmed merges instead of erroring", (t) => {
  const store = fresh(t);
  const first = store.create(body, AUTHOR);
  const again = store.create(body, AUTHOR);
  assert.equal(again.merged, true);
  assert.equal(again.report.id, first.report.id);
  assert.equal(again.report.confirmations, 1);

  const byOther = store.create(body, OTHER);
  assert.equal(byOther.merged, true);
  assert.equal(byOther.report.confirmations, 2);
  const otherAgain = store.create(body, OTHER);
  assert.equal(otherAgain.merged, true);
  assert.equal(otherAgain.report.confirmations, 2);
  assert.equal(store.list().length, 1);
});

test("alert zones are capped and exact duplicates are refused", (t) => {
  const store = fresh(t);
  const zone = { label: "Home", lat: 37.77, lng: -122.42, radiusM: 500 };
  store.createAlert(AUTHOR, zone);
  assert.throws(() => store.createAlert(AUTHOR, zone), /already watch/);
  assert.throws(
    () => store.createAlert(AUTHOR, { ...zone, label: "home" }),
    /already watch/,
  );
  // A different radius or a different visitor is a different zone.
  store.createAlert(AUTHOR, { ...zone, radiusM: 1000 });
  store.createAlert(OTHER, zone);
  for (let i = 0; i < 18; i++)
    store.createAlert(AUTHOR, {
      label: `Zone ${i}`,
      lat: 37.71 + i * 0.005,
      lng: -122.42,
      radiusM: 100,
    });
  assert.equal(store.listAlerts(AUTHOR).length, 20);
  assert.throws(
    () =>
      store.createAlert(AUTHOR, {
        label: "One more",
        lat: 37.83,
        lng: -122.42,
        radiusM: 100,
      }),
    /at most 20/,
  );
});

test("unread count is not capped by the 50 item page", (t) => {
  const store = fresh(t);
  const { report } = store.create(body, AUTHOR);
  for (let i = 0; i < 55; i++)
    store.addComment(report.id, OTHER, { body: `Note ${i}` });
  const inbox = store.listNotifications(AUTHOR);
  assert.equal(inbox.items.length, 50);
  assert.equal(inbox.unread, 55);
  assert.throws(() => store.markNotificationsRead(AUTHOR, [{}]), /strings/);
  assert.throws(
    () => store.markNotificationsRead(AUTHOR, Array(201).fill("x")),
    /at most 200/,
  );
  assert.equal(store.markNotificationsRead(AUTHOR).unread, 0);
});

test("authors cannot farm their own kudos, flags, reactions, or clear votes", (t) => {
  const store = fresh(t);
  const { report } = store.create(body, AUTHOR);
  assert.throws(() => store.toggleKudos(report.id, AUTHOR), /thank your own/);
  assert.throws(() => store.flag(report.id, AUTHOR, "spam"), /flag your own/);
  assert.throws(() => store.vote(report.id, AUTHOR, "clear"), /Resolve your own/);
  const note = store.addComment(report.id, AUTHOR, { body: "Update" });
  assert.throws(() => store.toggleReaction(note.id, AUTHOR), /your own note/);
  // Other neighbors still can do all of these.
  assert.equal(store.toggleKudos(report.id, OTHER).kudoed, true);
  assert.equal(store.toggleReaction(note.id, OTHER).helpful, true);
});

test("replies notify the parent note author once", (t) => {
  const store = fresh(t);
  const { report } = store.create(body, AUTHOR);
  const note = store.addComment(report.id, OTHER, { body: "Saw it" });
  const third = "third-visitor-00003";
  store.addComment(report.id, third, { body: "Me too", parentId: note.id });
  const otherNotes = store.listNotifications(OTHER).items;
  assert.equal(otherNotes.length, 1);
  assert.match(otherNotes[0].title, /replied to your note/);
  // Replying to your own note does not notify yourself.
  store.addComment(report.id, OTHER, { body: "Update", parentId: note.id });
  assert.equal(store.listNotifications(OTHER).items.length, 1);
});

test("RSS feed stays valid XML with hostile report text and host", async (t) => {
  const { default: express } = await import("express");
  const { createApi } = await import("../server/api.js");
  const store = fresh(t);
  store.create(
    {
      ...body,
      title: "Queue\u0001 & <chaos>",
      description: "&".repeat(250),
    },
    AUTHOR,
  );
  const app = express();
  app.use("/api", createApi(store));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const xml = await (await fetch(base + "/api/feed.xml")).text();
  assert.equal(xml.includes("\u0001"), false);
  assert.match(xml, /&amp; &lt;chaos&gt;/);
  // The 200 character cut happens before escaping, so no entity is split.
  assert.equal(/&am(?!p;)/.test(xml), false);
  assert.match(xml, /<category>queue<\/category>/);
});

test("GeoJSON round-trips Seattle reports with city and step-free", async () => {
  const { toGeoJSON, validateImportFeature } = await import(
    "../src/geojson.js"
  );
  const doc = toGeoJSON([
    {
      id: "r-sea",
      category: "access",
      title: "Elevator out",
      location: "Pike Place",
      description: "",
      lat: 47.609,
      lng: -122.341,
      severity: 3,
      city: "sea",
      stepFree: true,
      photoUrl: "https://example.com/p.jpg",
      status: "active",
      confirmations: 1,
      createdAt: 1,
      updatedAt: 2,
    },
  ]);
  assert.equal(doc.features[0].properties.city, "sea");
  const body = validateImportFeature(doc.features[0], 0, "sf");
  assert.equal(body.city, "sea");
  assert.equal(body.stepFree, true);
  assert.equal(body.photoUrl, "https://example.com/p.jpg");
  // Without a city on the feature, the viewed city supplies the bounds.
  const bare = structuredClone(doc.features[0]);
  delete bare.properties.city;
  assert.equal(validateImportFeature(bare, 0, "sea").city, "sea");
  assert.throws(() => validateImportFeature(bare, 0, "sf"), /San Francisco/);
});

test("CSV export neutralizes spreadsheet formulas and bad dates", async () => {
  const { toCSV } = await import("../src/discovery.js");
  const csv = toCSV([
    {
      id: "x",
      title: '=HYPERLINK("https://evil.example","click")',
      location: "@Market",
      category: "queue",
      severity: 2,
      status: "active",
      confirmations: 1,
      city: "sea",
      stepFree: true,
      lat: 47.6,
      lng: -122.33,
      createdAt: "not-a-date",
      updatedAt: 1700000060000,
    },
  ]);
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"'@Market"/);
  assert.match(csv, /"sea","yes"/);
});

test("domain helpers survive antipodes, legacy rows, and Spanish titles", async () => {
  const { distance, prediction, titleSimilarity, validateReport } =
    await import("../server/domain.js");
  const antipode = distance({ lat: 0, lng: 0 }, { lat: 0, lng: 180 });
  assert.ok(Number.isFinite(antipode));
  assert.ok(antipode > 19_000_000);
  assert.equal(
    prediction({ category: "gone", severity: 9, updatedAt: "x" }).label,
    prediction({ category: "noise", severity: 2, updatedAt: Date.now() })
      .label,
  );
  assert.ok(
    titleSimilarity("Fila larguísima en la estación", "fila larguisima estacion") >
      0.4,
  );
  assert.throws(
    () =>
      validateReport({
        ...body,
        photoUrl: "https://user:pass@example.com/p.jpg",
      }),
    /photo must be/,
  );
  assert.throws(
    () =>
      validateReport({ ...body, photoUrl: 'https://example.com/p".jpg' }),
    /photo must be/,
  );
  assert.equal(
    validateReport({ ...body, photoUrl: "https://example.com/p.jpg" })
      .photoUrl,
    "https://example.com/p.jpg",
  );
});

test("authors can fix title and impact, and confirmers hear about it", (t) => {
  const store = fresh(t);
  const { report } = store.create(body, AUTHOR);
  store.vote(report.id, OTHER, "confirm");
  const edited = store.editReport(report.id, AUTHOR, {
    title: "Coffee queue is huge",
    severity: 3,
  });
  assert.equal(edited.title, "Coffee queue is huge");
  assert.equal(edited.severity, 3);
  const notes = store.listNotifications(OTHER).items;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].type, "update");
  assert.throws(
    () => store.editReport(report.id, AUTHOR, { title: "ab" }),
    /title must be/,
  );
  assert.throws(
    () => store.editReport(report.id, AUTHOR, { severity: 7 }),
    /impact level/,
  );
});

test("API guards search text, visitor-only reads, and bulk size", async (t) => {
  const { default: express } = await import("express");
  const { createApi } = await import("../server/api.js");
  const store = fresh(t);
  const app = express();
  app.use("/api", createApi(store));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  assert.equal((await fetch(base + "/reports?q=" + "x".repeat(101))).status, 400);
  assert.equal((await fetch(base + "/reports?q=a&q=b")).status, 400);
  assert.equal((await fetch(base + "/alerts")).status, 400);
  assert.equal((await fetch(base + "/notifications")).status, 400);
  assert.equal(
    (
      await fetch(base + "/alerts", {
        headers: { "X-Visitor-Id": AUTHOR },
      })
    ).status,
    200,
  );
  assert.throws(
    () => store.bulkModerate(Array(101).fill("x"), "hide"),
    /at most 100/,
  );
});
