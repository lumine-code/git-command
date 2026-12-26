const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
describe("Git selection metadata request ownership", () => {
  let directory, root, repository, controller, gates;
  beforeEach(async () => {
    root = fs.realpathSync.native(os.tmpdir());
    directory = fs.realpathSync.native(fs.mkdtempSync(path.join(root, "git-selection-owned-")));
    repository = await lumine.repositories.initialize(directory, { initialBranch: "main" });
    const operations = repository.getOperations();
    await operations.executeGit([
      "remote",
      "add",
      "current",
      "https://controlled.invalid/repository",
    ]);
    await lumine.workspace.open();
    lumine.repositories.setActiveRepository(repository, { pin: true });
    globalThis.attachToDOM(lumine.workspace.getElement());
    controller = (
      await lumine.packages.activatePackage("git-command")
    ).mainModule.ensureController();
    gates = [];
  });
  afterEach(async () => {
    for (const gate of gates) gate.resolve({ branches: [], remotes: [] });
    await Promise.all(gates.map((gate) => gate.task).filter(Boolean));
    lumine.repositories.setActiveRepository(null);
    await lumine.packages.deactivatePackage("git-command");
    for (const editor of lumine.workspace.getTextEditors()) editor.destroy();
    await lumine.repositories.forget(repository);
    if (
      path.dirname(directory) !== root ||
      !path.basename(directory).startsWith("git-selection-owned-")
    )
      throw new Error("Unsafe owned scratch cleanup");
    await fs.promises.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  });
  function holdFirstRefs(t) {
    const original = repository.ensureRefsSnapshot.bind(repository);
    let resolve, reject;
    const promise = new Promise((done, fail) => {
      resolve = done;
      reject = fail;
    });
    const gate = { promise, resolve, reject };
    gates.push(gate);
    let requestCount = 0;
    const requested = t.mock.method(repository, "ensureRefsSnapshot", () =>
      ++requestCount === 1 ? promise : original(),
    );
    return { gate, requested };
  }
  it("keeps a newer remote picker when an older branch query completes", async (t) => {
    const { gate, requested } = holdFirstRefs(t);
    gate.task = controller.perform("checkout");
    await conditionPromise(() => requested.mock.callCount() === 1);
    await controller.perform("fetch");
    controller.modals.selectList.setQuery("preserve current input");
    assert.deepEqual(
      controller.modals.selectList.getItems().map((item) => item.remote),
      ["current"],
    );
    gate.resolve({ branches: [{ name: "obsolete", isHead: false }], remotes: [] });
    await gate.task;
    assert.deepEqual(
      controller.modals.selectList.getItems().map((item) => item.remote),
      ["current"],
    );
    assert.equal(controller.modals.selectList.getQuery(), "preserve current input");
    assert.equal(controller.modals.selectListHost.isVisible(), true);
  });
  it("does not report a superseded branch query failure into the current flow", async (t) => {
    const { gate, requested } = holdFirstRefs(t);
    gate.task = controller.perform("checkout");
    await conditionPromise(() => requested.mock.callCount() === 1);
    await controller.perform("fetch");
    const error = t.mock.method(lumine.notifications, "addError", () => {});
    gate.reject(new Error("obsolete metadata"));
    await gate.task;
    assert.equal(error.mock.callCount(), 0);
    assert.deepEqual(
      controller.modals.selectList.getItems().map((item) => item.remote),
      ["current"],
    );
  });
  it("preserves a current metadata failure", async (t) => {
    const { gate, requested } = holdFirstRefs(t);
    gate.task = controller.perform("checkout");
    await conditionPromise(() => requested.mock.callCount() === 1);
    const error = t.mock.method(lumine.notifications, "addError", () => {});
    gate.reject(new Error("current metadata"));
    await gate.task;
    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        error.mock.calls,
        [
          "Git checkout failed",
          {
            detail: "current metadata",
            dismissable: true,
          },
        ],
      ),
    );
  });
});
