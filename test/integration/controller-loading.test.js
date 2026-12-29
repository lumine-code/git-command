const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
describe("Git Command native controller", () => {
  let main;
  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("git-command")).mainModule;
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("git-command");
  });

  it("orders the status report by destination while keeping the Git snapshot intact", async (t) => {
    const files = Object.freeze([
      { path: "a.js", indexStatus: "M" },
      { path: "b.js", ignored: true },
      { path: "src/z.js", originalPath: "old.js", indexStatus: "R" },
    ]);
    const snapshot = { files, counts: { total: 2, staged: 2, unstaged: 0, conflicted: 0 } };
    const repository = {
      getWorkingDirectory: () => "/project",
      ensureStatusSnapshot: async () => snapshot,
    };
    const lease = main.consumeTreeViewSorting({
      sortPaths: async (items, { getPath }) => {
        assert.deepEqual(items.map(getPath), ["a.js", "src/z.js"]);
        return items.toReversed();
      },
    });
    const controller = main.ensureController();
    const output = t.mock.method(controller, "showOutput", async () => {});
    await controller.showStatus({ context: { repository } });
    lease.dispose();
    await controller.showStatus({ context: { repository } });
    const content = output.mock.calls.map((call) => call.arguments[3]);
    assert.deepEqual(content[0].split("\n").slice(-2), ["R  old.js -> src/z.js", "M  a.js"]);
    assert.deepEqual(content[1].split("\n").slice(-2), ["M  a.js", "R  old.js -> src/z.js"]);
  });

  function testWindow() {
    let close;
    return {
      onWillDestroy(callback) {
        close = callback;
        return { dispose() {} };
      },
      close() {
        close();
      },
    };
  }

  it("shares native imports and keeps the legacy synchronous controller identity", async (t) => {
    const Loader = require("../../lib/controller-loader");
    const loader = new Loader();
    const imported = t.mock.method(loader, "importController");
    const first = loader.load();
    assert.equal(loader.load(), first);
    assert.equal(await first, require("../../lib/controller"));
    assert.equal(imported.mock.callCount(), 1);
    const controller = await main.withController(null, (value) => value);
    assert.equal(main.ensureController(), controller);
    assert.equal(controller.constructor, await first);
  });

  it("retries a failed import without caching the rejected promise", async (t) => {
    const Loader = require("../../lib/controller-loader");
    const loader = new Loader();
    const nativeImport = loader.importController.bind(loader);
    const failure = new Error("temporary controller failure");
    const importControllerFailure = failure;
    const imported = t.mock.method(loader, "importController", () =>
      Promise.reject(importControllerFailure),
    );
    await assert.rejects(
      loader.load(),
      (
        (expected) => (error) =>
          isDeepStrictEqual(error, expected)
      )(failure),
    );
    imported.mock.mockImplementation(nativeImport);
    assert.equal(await loader.load(), require("../../lib/controller"));
  });

  it("captures file and repository context before import rather than following a later active editor", async (t) => {
    const Controller = require("../../lib/controller");
    const perform = t.mock.method(Controller.prototype, "perform", async () => {});
    const editor = { getPath: () => "captured.txt", isDestroyed: () => false };
    const context = { editor, path: "captured.txt", repository: { isDestroyed: () => false } };
    const getCommandContextResult = context;
    const capture = t.mock.method(
      lumine.repositories,
      "getCommandContext",
      () => getCommandContextResult,
    );
    const importing = Promise.withResolvers();
    const loadControllerResult = importing.promise;
    t.mock.method(main, "loadController", () => loadControllerResult);
    const pending = main.performAction("stage-current-file");
    assert.equal(capture.mock.callCount(), 1);
    const mockResult = { editor: null, path: "other.txt", repository: null };
    capture.mock.mockImplementation(() => mockResult);
    importing.resolve(Controller);
    await pending;
    assert.equal(perform.mock.calls.at(-1).arguments[1].context, context);
    assert.equal(capture.mock.callCount(), 1);
  });

  it("does not operate on a file renamed away and back during controller loading", async (t) => {
    const Controller = require("../../lib/controller");
    const perform = t.mock.method(Controller.prototype, "perform", () => {});
    const editor = lumine.workspace.buildTextEditor();
    const buffer = editor.getBuffer();
    const file = require("node:path").join(lumine.getConfigDirPath(), "captured.txt");
    try {
      buffer.setPath(file);
      const getCommandContextResult2 = {
        editor,
        path: file,
        repository: {},
      };
      t.mock.method(lumine.repositories, "getCommandContext", () => getCommandContextResult2);
      const importing = Promise.withResolvers();
      const loadControllerResult2 = importing.promise;
      t.mock.method(main, "loadController", () => loadControllerResult2);
      const pending = main.performAction("stage-current-file");
      buffer.setPath(file + ".moved");
      buffer.setPath(file);
      importing.resolve(Controller);
      await pending;
      assert.equal(perform.mock.callCount(), 0);
    } finally {
      editor.destroy();
    }
  });

  it("shares controller creation and uses the current borrowed diff service after import", async (t) => {
    const Controller = require("../../lib/controller");
    const perform = t.mock.method(Controller.prototype, "perform", function () {
      return Promise.resolve(this);
    });
    const importing = Promise.withResolvers();
    const loadControllerResult3 = importing.promise;
    t.mock.method(main, "loadController", () => loadControllerResult3);
    const first = main.performAction("status");
    const second = main.performAction("log");
    const diffService = { diffEditors() {} };
    const edge = main.consumeDiff(diffService);
    importing.resolve(Controller);
    const controllers = await Promise.all([first, second]);
    assert.equal(controllers[0], controllers[1]);
    assert.equal(main.controller.diffService, diffService);
    assert.equal(perform.mock.callCount(), 2);
    edge.dispose();
  });

  for (const retire of ["window", "package", "editor"]) {
    it(`does not run a Git action after its ${retire} retires during import`, async (t) => {
      const Controller = require("../../lib/controller");
      const perform = t.mock.method(Controller.prototype, "perform", async () => {});
      const importing = Promise.withResolvers();
      const window = testWindow();
      let destroyed = false;
      const editor = { getPath: () => "captured.txt", isDestroyed: () => destroyed };
      const getCommandContextResult3 = {
        editor,
        path: "captured.txt",
        repository: null,
      };
      t.mock.method(lumine.repositories, "getCommandContext", () => getCommandContextResult3);
      const loadControllerResult4 = importing.promise;
      t.mock.method(main, "loadController", () => loadControllerResult4);
      const pending = main.performAction("stage-current-file", { context: { window } });
      if (retire === "window") window.close();
      else if (retire === "package") await lumine.packages.deactivatePackage("git-command");
      else destroyed = true;
      importing.resolve(Controller);
      await pending;
      assert.equal(perform.mock.callCount(), 0);
    });
  }

  it("keeps a retired import out of a reloaded package generation", async (t) => {
    const oldMain = main;
    const Controller = require("../../lib/controller");
    const importing = Promise.withResolvers();
    const loadControllerResult5 = importing.promise;
    t.mock.method(main, "loadController", () => loadControllerResult5);
    const pending = main.performAction("status");
    await lumine.packages.unloadPackage("git-command");
    main = (await lumine.packages.activatePackage("git-command")).mainModule;
    const controller = await main.withController(null, (value) => value);
    importing.resolve(Controller);
    await pending;
    assert.equal(oldMain.controller, null);
    assert.equal(controller.constructor, require("../../lib/controller"));
    assert.notEqual(controller.constructor, Controller);
  });
});
