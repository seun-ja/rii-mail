import test from "node:test";
import assert from "node:assert/strict";

import { createSearchController } from "./search.js";

function harness(invoke = async () => ({ emails: [] })) {
  const scheduled = [];
  const state = {
    query: "",
    searchResults: [],
    isSearching: false,
    selectedId: "message-1",
  };
  let renders = 0;
  const messages = [];
  const controller = createSearchController(
    state,
    { renderList() { renders += 1; } },
    { showMessage(...args) { messages.push(args); } },
    invoke,
    {
      schedule(callback) {
        scheduled.push(callback);
        return scheduled.length;
      },
      cancelSchedule() {},
    },
  );

  return { controller, state, scheduled, messages, renders: () => renders };
}

test("search waits for the debounce and searches the backend database", async () => {
  const calls = [];
  const hit = { id: "db-Sent-uid-77", subject: "Archived result" };
  const h = harness(async (command, args) => {
    calls.push({ command, args });
    return { emails: [hit] };
  });

  h.controller.updateQuery("quarterly plan");
  assert.equal(h.state.isSearching, true);
  assert.equal(h.state.selectedId, null);
  assert.equal(calls.length, 0);

  h.scheduled[0]();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, [{
    command: "search_emails",
    args: { query: "quarterly plan", limit: 50 },
  }]);
  assert.deepEqual(h.state.searchResults, [hit]);
  assert.equal(h.state.isSearching, false);
  assert.equal(h.renders(), 2);
});

test("a newer query ignores an older in-flight result", async () => {
  const pending = [];
  const h = harness((_command, args) => new Promise((resolve) => {
    pending.push({ query: args.query, resolve });
  }));

  h.controller.updateQuery("first");
  h.scheduled[0]();
  h.controller.updateQuery("second");
  h.scheduled[1]();

  pending[0].resolve({ emails: [{ id: "stale" }] });
  pending[1].resolve({ emails: [{ id: "current" }] });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(h.state.searchResults, [{ id: "current" }]);
});

test("clearing search immediately restores the mailbox list", () => {
  const h = harness();
  h.state.searchResults = [{ id: "result" }];
  h.state.isSearching = true;

  h.controller.updateQuery("   ");

  assert.equal(h.state.query, "   ");
  assert.deepEqual(h.state.searchResults, []);
  assert.equal(h.state.isSearching, false);
  assert.equal(h.renders(), 1);
});
