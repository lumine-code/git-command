const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const ModalManager = require("../../lib/modal-manager");

describe("Git selection keep-open mode", () => {
  let modals;

  beforeEach(() => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    modals = new ModalManager();
  });

  afterEach(async () => {
    await modals.destroy();
  });

  it("preserves the primary operation for repeated confirmations", async (t) => {
    const items = [
      { id: "first", label: "First" },
      { id: "second", label: "Second" },
    ];
    const onConfirm = t.mock.fn(async () => true);
    await modals.showSelection({
      items,
      onConfirm,
    });
    const list = modals.selectList;
    const host = modals.selectListHost;
    await list.runAction("select-list:toggle-keep-open");

    for (const item of items) {
      await list.selectItem(item);
      await list.confirmSelection();
      assert.equal(onConfirm.mock.calls.at(-1).arguments[0], item);
      assert.equal(onConfirm.mock.calls.at(-1).arguments[1](), true);
      assert.equal(host.isVisible(), true);
    }
    assert.equal(onConfirm.mock.callCount(), 2);

    await list.runAction("select-list:toggle-keep-open");
    await list.confirmSelection();
    assert.equal(host.isVisible(), false);
    assert.equal(modals.pendingSelection, null);
  });

  it("completes a nested stash action without offering keep-open mode", async (t) => {
    const onConfirm = t.mock.fn(async () => true);
    await modals.showSecondarySelection({
      items: [{ action: "stashDrop", label: "Drop" }],
      onConfirm,
    });
    const list = modals.secondarySelectList;
    assert.equal(list.supportsKeepOpen(), false);
    assert.ok(
      !list
        .getAvailableActions()
        .map(({ command }) => command)
        .includes("select-list:toggle-keep-open"),
    );
    await list.confirmSelection();
    assert.equal(onConfirm.mock.callCount(), 1);
    assert.equal(modals.secondarySelectListHost.isVisible(), false);
    assert.equal(modals.pendingSecondarySelection, null);
  });

  it("restores repeat mode support when a terminal flow is replaced by a regular choice", async () => {
    const items = [{ id: "item", label: "Item" }];
    await modals.showSelection({ items, supportsKeepOpen: false, onConfirm: () => true });
    assert.equal(modals.selectList.supportsKeepOpen(), false);
    await modals.showSelection({ items, onConfirm: () => true });
    assert.equal(modals.selectList.supportsKeepOpen(), true);
  });

  it("uses the mode captured before an asynchronous operation finishes", async () => {
    let finish;
    const onConfirm = () => new Promise((resolve) => (finish = resolve));
    await modals.showSelection({ items: [{ id: "pending", label: "Pending" }], onConfirm });
    await modals.selectList.runAction("select-list:toggle-keep-open");
    const running = modals.selectList.confirmSelection();
    for (let tick = 0; tick < 20 && !finish; tick++) await Promise.resolve();
    assert.equal(typeof finish, "function");
    await modals.selectList.setKeepOpen(false);
    finish(true);
    await running;

    assert.equal(modals.selectListHost.isVisible(), true);
  });
});
