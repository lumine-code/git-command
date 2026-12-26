const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Git command dialogs in editor windows", () => {
  let temporaryRoot, directory, repository;

  beforeEach(async () => {
    temporaryRoot = fs.realpathSync.native(os.tmpdir());
    directory = fs.mkdtempSync(path.join(temporaryRoot, "git-command-windows-"));
    repository = await lumine.repositories.initialize(directory, { initialBranch: "main" });
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("git-command");
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("git-command");
    await lumine.workspace.discardEditorWindows();
    if (repository) await lumine.repositories.forget(repository);
    if (directory) {
      const ownedDirectory = fs.realpathSync.native(directory);
      if (
        path.dirname(ownedDirectory) !== temporaryRoot ||
        !path.basename(ownedDirectory).startsWith("git-command-windows-")
      )
        throw new Error("Temporary Git repository escaped its root");
      await fs.promises.rm(ownedDirectory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    }
  });
  it("keeps action pickers and modal flows in independent native documents", async () => {
    const workspace = lumine.workspace;
    const first = await workspace.open();
    const extra = await workspace.openEditorWindow({ show: false });
    const second = workspace.buildTextEditor();
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });
    await lumine.commands.dispatch(first.getElement(), "git-command:show-command-list");
    await lumine.commands.dispatch(second.getElement(), "git-command:show-command-list");
    const main = lumine.packages.getActivePackage("git-command").mainModule;
    const local = main.commandLists.get(workspace.getMainWindow()).list;
    const remote = main.commandLists.get(extra).list;
    assert.equal(local.selectListHost.isVisible(), true);
    assert.equal(remote.selectList.getElement().ownerDocument, extra.getDocument());
    await local.selectList.setQuery("local");
    await remote.selectList.setQuery("remote");
    assert.equal(local.selectList.getQuery(), "local");
    const scope = main.ensureController().forWindow(extra);
    scope.modals.inputDialogHost.getPanel();
    assert.equal(scope.modals.inputDialog.getElement().ownerDocument, extra.getDocument());
    const output = await scope.outputs.show("native", {
      title: "Native Git output",
      text: "captured",
    });
    assert.equal(workspace.paneForItem(output).getContainer(), extra.getEditorContainer());
    await workspace.attachWindow(extra);
    assert.equal(scope.destroyed, true);
    assert.equal(main.commandLists.has(extra), false);
  });

  it("asks for restore confirmation in the originating auxiliary window", async (t) => {
    const operations = repository.getOperations();
    await operations.setConfig("user.name", "Git Command Specs");
    await operations.setConfig("user.email", "specs@lumine.invalid");
    await operations.setConfig("commit.gpgSign", "false");
    const file = path.join(directory, "document.txt");
    fs.writeFileSync(file, "original\n");
    await operations.stageFiles(["document.txt"]);
    await operations.commit("Original file");
    fs.writeFileSync(file, "edited\n");
    await repository.refreshStatusSnapshot();

    const extra = await lumine.workspace.openEditorWindow({ show: false });
    const editor = await lumine.workspace.open(file, {
      pane: extra.getEditorContainer().getActivePane(),
    });
    const mainConfirm = t.mock.method(lumine.window, "confirm", async () => 1);
    const auxiliaryConfirm = t.mock.method(extra, "confirm", async () => 1);
    await lumine.commands.dispatch(editor.getElement(), "git-command:restore-current-file");

    assert.equal(auxiliaryConfirm.mock.callCount(), 1);
    assert.equal(auxiliaryConfirm.mock.calls.at(-1).arguments[0].message, "Restore document.txt?");
    assert.equal(mainConfirm.mock.callCount(), 0);
    assert.equal(fs.readFileSync(file, "utf8"), "edited\n");
  });
});
