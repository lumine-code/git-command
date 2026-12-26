const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { OutputManager } = require("../../lib/output-view");
describe("Git command output resource ownership", () => {
  let manager, source;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    manager = new OutputManager();
    source = await manager.show("status-fixture", { title: "Git Status", content: "first result" });
  });
  afterEach(async () => {
    manager.destroy();
    await globalThis.flushMicrotasks();
  });

  it("silently skips copy without allocating a view, changing focus or mutating panes", async (t) => {
    const panes = lumine.workspace.getPanes();
    const active = lumine.workspace.getActivePane();
    const warnings = t.mock.method(lumine.notifications, "addWarning", () => {});
    const errors = t.mock.method(lumine.notifications, "addError", () => {});
    assert.equal(await lumine.workspace.copyPaneItem(source, { splitDirection: "right" }), null);
    assert.equal(manager.allViews.size, 1);
    assert.deepEqual(lumine.workspace.getPanes(), panes);
    assert.equal(lumine.workspace.getActivePane(), active);
    assert.equal(warnings.mock.callCount(), 0);
    assert.equal(errors.mock.callCount(), 0);
  });

  it("keeps independent executions of the same command in separate result cards", async () => {
    const next = await manager.show("status-fixture", {
      title: "Git Status",
      content: "next result",
    });
    assert.notEqual(next, source);
    assert.notEqual(next.getSingletonKey(), source.getSingletonKey());
    assert.equal(source.copyText, "first result");
    assert.equal(next.copyText, "next result");
    assert.equal(manager.allViews.size, 2);
  });

  it("moves an output unchanged and reopens it without duplicating its resource", async () => {
    const root = source.element;
    const moved = await lumine.workspace.movePaneItem(source, { splitDirection: "right" });
    assert.equal(moved.item, source);
    assert.equal(source.element, root);
    const panes = lumine.workspace.getPanes();
    assert.equal(await lumine.workspace.open(source.getURI(), { split: "down" }), source);
    assert.deepEqual(lumine.workspace.getPanes(), panes);
  });

  it("retires every distinct execution and removes its pane ownership", async () => {
    const next = await manager.show("status-fixture", {
      title: "Git Status",
      content: "next result",
    });
    manager.destroy();
    assert.equal(source.isDestroyed(), true);
    assert.equal(next.isDestroyed(), true);
    assert.ok(!lumine.workspace.paneForItem(source));
    assert.ok(!lumine.workspace.paneForItem(next));
    assert.ok(manager.allViews.size === 0);
  });
});
