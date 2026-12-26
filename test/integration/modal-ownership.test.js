const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Git command modal completion ownership", () => {
  let directory, temporaryRoot, repository, operations, controller;

  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  };

  beforeEach(async () => {
    temporaryRoot = fs.realpathSync.native(os.tmpdir());
    directory = fs.realpathSync.native(
      fs.mkdtempSync(path.join(temporaryRoot, "git-modal-owned-")),
    );
    repository = await lumine.repositories.initialize(directory, { initialBranch: "main" });
    operations = repository.getOperations();
    await operations.setConfig("user.name", "Git Modal Specs");
    await operations.setConfig("user.email", "modal@lumine.invalid");
    fs.writeFileSync(path.join(directory, "initial.txt"), "initial\n");
    await operations.stageFiles(["initial.txt"]);
    await operations.commit("Initial commit");
    await lumine.workspace.open(path.join(directory, "initial.txt"));
    lumine.repositories.setActiveRepository(repository, { pin: true });
    globalThis.attachToDOM(lumine.workspace.getElement());
    const main = (await lumine.packages.activatePackage("git-command")).mainModule;
    controller = main.ensureController();
  });

  afterEach(async () => {
    lumine.repositories.setActiveRepository(null);
    await lumine.packages.deactivatePackage("git-command");
    for (const editor of lumine.workspace.getTextEditors()) editor.destroy();
    await lumine.repositories.forget(repository);
    const relative = path.relative(temporaryRoot, directory);
    if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`))
      throw new Error("Temporary repository escaped its root");
    try {
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch (error) {
      if (!["EPERM", "EBUSY", "ENOTEMPTY"].includes(error.code)) throw error;
      // A worker can briefly retain a Windows handle after repository retirement.
    }
  });

  async function dispatch(action) {
    return lumine.commands.dispatch(lumine.workspace.getElement(), `git-command:${action}`);
  }

  it("preserves a newer input prompt when an already-confirmed real Git operation completes", async (t) => {
    const gate = deferred();
    const checkout = operations.checkout.bind(operations);
    const started = t.mock.method(operations, "checkout", async (...args) => {
      await gate.promise;
      return checkout(...args);
    });
    await dispatch("new-branch");
    controller.modals.inputDialog.setQuery("first-owned");
    const pending = lumine.commands.dispatch(
      controller.modals.inputDialog.getElement(),
      "git-command:confirm-input",
    );
    await conditionPromise(() => started.mock.callCount() === 1);
    await dispatch("new-branch");
    controller.modals.inputDialog.setQuery("new prompt text");
    const success = t.mock.method(lumine.notifications, "addSuccess", () => {});
    gate.resolve();
    await pending;

    assert.equal((await repository.ensureRefsSnapshot()).head.name, "first-owned");
    assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    assert.equal(controller.modals.inputDialog.getQuery(), "new prompt text");
    assert.equal(success.mock.callCount(), 0);
  });

  it("does not publish an old confirmation failure into a newer input and loading state", async (t) => {
    const gate = deferred();
    const checkoutResult = gate.promise;
    const checkout = t.mock.method(operations, "checkout", () => checkoutResult);
    await dispatch("new-branch");
    const pending = controller.modals.confirmInput("old failed branch");
    await conditionPromise(() => checkout.mock.callCount() === 1);
    await dispatch("new-branch");
    controller.modals.inputDialog.setQuery("new text survives");
    await controller.modals.inputDialog.setLoadingState({ message: "new loading" });
    gate.reject(new Error("old checkout failed"));
    await pending;

    assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    assert.equal(controller.modals.inputDialog.getQuery(), "new text survives");
    assert.equal(controller.modals.inputDialog.getStatus(), null);
    assert.equal(controller.modals.inputDialog.getLoadingState().message, "new loading");
  });

  it("keeps a newer branch list when an older confirmed checkout completes", async (t) => {
    await operations.checkout("other", { createNew: true });
    await operations.checkout("main");
    const gate = deferred();
    const checkout = operations.checkout.bind(operations);
    const started = t.mock.method(operations, "checkout", async (...args) => {
      await gate.promise;
      return checkout(...args);
    });
    await dispatch("checkout");
    const selected = controller.modals.selectList
      .getItems()
      .find((item) => item.branch === "other");
    const pending = controller.modals.confirmSelection(selected);
    await conditionPromise(() => started.mock.callCount() === 1);
    await dispatch("checkout");
    controller.modals.selectList.setQuery("new list query");
    const success = t.mock.method(lumine.notifications, "addSuccess", () => {});
    gate.resolve();
    await pending;

    assert.equal((await repository.ensureRefsSnapshot()).head.name, "other");
    assert.equal(controller.modals.selectListHost.isVisible(), true);
    assert.equal(controller.modals.selectList.getQuery(), "new list query");
    assert.equal(success.mock.callCount(), 0);
  });

  it("preserves a current checkout error and keeps the prompt open", async (t) => {
    const error = new Error("current checkout failed");
    const checkoutFailure = error;
    t.mock.method(operations, "checkout", () => Promise.reject(checkoutFailure));
    await dispatch("new-branch");
    await controller.modals.confirmInput("new branch");

    assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    assert.equal(controller.modals.inputDialog.getStatus().message, "current checkout failed");
  });

  it("refreshes available branches after each kept-open checkout without clearing the query", async () => {
    await operations.checkout("main-other", { createNew: true });
    await operations.checkout("main");
    await dispatch("checkout");
    const list = controller.modals.selectList;
    await list.runAction("select-list:toggle-keep-open");
    await list.setQuery("main");

    for (const branch of ["main-other", "main"]) {
      await list.selectItemById(`branch:${branch}`);
      await list.confirmSelection();
      assert.equal((await repository.ensureRefsSnapshot()).head.name, branch);
      assert.equal(controller.modals.selectListHost.isVisible(), true);
      assert.equal(list.getQuery(), "main");
      assert.deepEqual(
        list.getItems().map((item) => item.branch),
        [branch === "main" ? "main-other" : "main"],
      );
      assert.equal(list.getSelectedItem().branch, branch === "main" ? "main-other" : "main");
    }
  });

  it("does not publish an old commit failure through the dialog handed to its controller callback", async (t) => {
    const gate = deferred();
    const runWorkflowResult = gate.promise;
    const workflow = t.mock.method(operations, "runWorkflow", () => runWorkflowResult);
    await dispatch("commit");
    const pending = controller.modals.confirmInput("old commit");
    await conditionPromise(() => workflow.mock.callCount() === 1);
    await dispatch("new-branch");
    controller.modals.inputDialog.setQuery("new branch prompt");
    await controller.modals.inputDialog.setLoadingState({ message: "new loading" });
    gate.reject(new Error("old commit failed"));
    await pending;

    assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    assert.equal(controller.modals.inputDialog.getQuery(), "new branch prompt");
    assert.equal(controller.modals.inputDialog.getStatus(), null);
    assert.equal(controller.modals.inputDialog.getLoadingState().message, "new loading");
  });

  it("does not open output for an obsolete confirmed custom command", async (t) => {
    const gate = deferred();
    const execute = operations.executeGit.bind(operations);
    const started = t.mock.method(operations, "executeGit", async (...args) => {
      await gate.promise;
      return execute(...args);
    });
    await dispatch("run");
    assert.equal(controller.modals.inputDialog.getPlaceholderText(), "Example: status --short");
    const pending = controller.modals.confirmInput("status --short");
    await conditionPromise(() => started.mock.callCount() === 1);
    await dispatch("new-branch");
    assert.equal(controller.modals.inputDialog.getPlaceholderText(), "");
    controller.modals.inputDialog.setQuery("preserved new prompt");
    const output = t.mock.method(controller, "showOutput");
    gate.resolve();
    await pending;

    assert.equal(output.mock.callCount(), 0);
    assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    assert.equal(controller.modals.inputDialog.getQuery(), "preserved new prompt");
  });

  it("keeps a replacement package generation after an already-confirmed checkout completes", async (t) => {
    const gate = deferred();
    const checkout = operations.checkout.bind(operations);
    const started = t.mock.method(operations, "checkout", async (...args) => {
      await gate.promise;
      return checkout(...args);
    });
    await dispatch("new-branch");
    const pending = controller.modals.confirmInput("retired-owner");
    await conditionPromise(() => started.mock.callCount() === 1);
    await lumine.packages.deactivatePackage("git-command");
    const main = (await lumine.packages.activatePackage("git-command")).mainModule;
    const replacement = main.ensureController();
    await dispatch("new-branch");
    replacement.modals.inputDialog.setQuery("replacement text");
    const success = t.mock.method(lumine.notifications, "addSuccess", () => {});
    gate.resolve();
    await pending;

    assert.equal((await repository.ensureRefsSnapshot()).head.name, "retired-owner");
    assert.equal(replacement.modals.inputDialogHost.isVisible(), true);
    assert.equal(replacement.modals.inputDialog.getQuery(), "replacement text");
    assert.equal(success.mock.callCount(), 0);
  });

  it("can return to the stash list from a nested action and confirm that stash normally", async (t) => {
    fs.writeFileSync(path.join(directory, "initial.txt"), "stash me\n");
    await operations.stashPush({ message: "nested stash" });
    await dispatch("manage-stashes");
    const stash = controller.modals.selectList.getItems()[0];
    await controller.modals.confirmSelection(stash);
    assert.equal(controller.modals.secondarySelectListHost.isVisible(), true);
    await lumine.commands.dispatch(lumine.workspace.getElement(), "modal:go-back");
    assert.equal(controller.modals.selectListHost.isVisible(), true);
    await controller.modals.confirmSelection(stash);
    const action = controller.modals.secondarySelectList
      .getItems()
      .find((item) => item.action === "stashDrop");
    const success = t.mock.method(lumine.notifications, "addSuccess", () => {});
    await controller.modals.confirmSecondarySelection(action);

    assert.equal((await operations.executeGit(["stash", "list"], { readOnly: true })).stdout, "");
    assert.equal(controller.modals.secondarySelectListHost.isVisible(), false);
    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        success.mock.calls,
        [`Dropped ${stash.reference}`],
      ),
    );
  });

  for (const operation of ["stashPop", "stashDrop"]) {
    it(`completes ${operation} before a renumbered stash can be consumed again`, async (t) => {
      for (const message of ["older stash", "newer stash"]) {
        fs.writeFileSync(path.join(directory, "initial.txt"), `${message}\n`);
        await operations.stashPush({ message });
      }
      const performed = t.mock.method(operations, operation);
      await dispatch("manage-stashes");
      assert.equal(controller.modals.selectList.supportsKeepOpen(), false);
      await controller.modals.selectList.confirmSelection();
      const list = controller.modals.secondarySelectList;
      assert.equal(list.supportsKeepOpen(), false);
      assert.throws(() => list.setKeepOpen(true));
      await list.selectItemById(`action:${operation}`);
      const action = list.getSelectedItem();
      await list.confirmSelection();
      assert.equal(controller.modals.secondarySelectListHost.isVisible(), false);
      assert.equal(controller.modals.pendingSecondarySelection, null);

      await controller.modals.confirmSecondarySelection(action);
      assert.equal(performed.mock.callCount(), 1);
      const remaining = await operations.executeGit(["stash", "list", "--format=%s"], {
        readOnly: true,
      });
      assert.ok(remaining.stdout.includes("older stash"));
      assert.ok(!remaining.stdout.includes("newer stash"));
    });
  }

  it("keeps a newer nested stash step after an older confirmed drop finishes", async (t) => {
    fs.writeFileSync(path.join(directory, "initial.txt"), "stash me\n");
    await operations.stashPush({ message: "nested stash" });
    const gate = deferred();
    const drop = operations.stashDrop.bind(operations);
    const started = t.mock.method(operations, "stashDrop", async (...args) => {
      await gate.promise;
      return drop(...args);
    });
    await dispatch("manage-stashes");
    const stash = controller.modals.selectList.getItems()[0];
    await controller.modals.confirmSelection(stash);
    const action = controller.modals.secondarySelectList
      .getItems()
      .find((item) => item.action === "stashDrop");
    const pending = controller.modals.confirmSecondarySelection(action);
    await conditionPromise(() => started.mock.callCount() === 1);
    await dispatch("manage-stashes");
    await controller.modals.confirmSelection(controller.modals.selectList.getItems()[0]);
    controller.modals.secondarySelectList.setQuery("new nested query");
    const success = t.mock.method(lumine.notifications, "addSuccess", () => {});
    gate.resolve();
    await pending;

    assert.equal((await operations.executeGit(["stash", "list"], { readOnly: true })).stdout, "");
    assert.equal(controller.modals.secondarySelectListHost.isVisible(), true);
    assert.equal(controller.modals.secondarySelectList.getQuery(), "new nested query");
    assert.equal(success.mock.callCount(), 0);
  });
});
