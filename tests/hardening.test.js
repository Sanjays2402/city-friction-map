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
