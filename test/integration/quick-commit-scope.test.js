const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

describe("Quick commit current-file scope", () => {
  let root, scratch, repository, editor, controller, pack;

  beforeEach(async (t) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      t.mock.method(
        lumine.shell,
        method,
        ((value) => () => {
          return value;
        })(Promise.resolve()),
      );
    const openWindowResult = Promise.resolve();
    t.mock.method(lumine.application, "openWindow", () => openWindowResult);
    lumine.config.set("git.protectCommits", false);
    root = await fs.realpath(os.tmpdir());
    scratch = await fs.realpath(await fs.mkdtemp(path.join(root, "git-quick-scope-")));
    const hooks = path.join(scratch, "empty-hooks");
    await fs.mkdir(hooks);
    repository = await lumine.repositories.initialize(scratch, { initialBranch: "main" });
    const operations = repository.getOperations();
    await operations.setConfig("core.hooksPath", hooks);
    await operations.setConfig("user.name", "Owned Quick Commit");
    await operations.setConfig("user.email", "quick@example.invalid");
    await operations.setConfig("commit.gpgSign", "false");
    await operations.setConfig("core.autocrlf", "false");
    await fs.writeFile(path.join(scratch, "active.txt"), "active baseline\n");
    await fs.writeFile(path.join(scratch, "other.txt"), "other baseline\n");
    await fs.writeFile(path.join(scratch, "[a].txt"), "bracket baseline\n");
    await fs.writeFile(path.join(scratch, "a.txt"), "a baseline\n");
    await operations.stageFiles(["active.txt", "other.txt", "[a].txt", "a.txt"]);
    await operations.commit("Owned baseline");
    await fs.writeFile(path.join(scratch, "other.txt"), "other staged change\n");
    await operations.stageFiles(["other.txt"]);
    editor = await lumine.workspace.open(path.join(scratch, "active.txt"));
    globalThis.attachToDOM(lumine.workspace.getElement());
    lumine.repositories.setActiveRepository(repository, { pin: true });
    await lumine.packages.activatePackage("git-panel");
    await lumine.packages.activatePackage("git-command");
    pack = lumine.packages.getActivePackage("git-command");
    controller = pack.mainModule.ensureController();
  });

  afterEach(async () => {
    lumine.repositories.setActiveRepository(null);
    await lumine.packages.deactivatePackage("git-command");
    await lumine.packages.deactivatePackage("git-panel");
    if (lumine.packages.isPackageLoaded("git-command"))
      await lumine.packages.unloadPackage("git-command");
    editor?.destroy();
    if (repository) lumine.repositories.forget(repository);
    await lumine.fileWatchClient.settlePendingTeardown();
    lumine.config.unset("git.protectCommits");
    if (scratch) {
      const resolved = await fs.realpath(scratch);
      const relative = path.relative(root, resolved);
      if (
        !relative ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      )
        throw new Error("Fixture cleanup escaped its owned temporary root.");
      await fs.rm(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
    root = scratch = repository = editor = controller = pack = null;
  });

  async function git(args) {
    return (await repository.getOperations().executeGit(args, { readOnly: true })).stdout;
  }

  async function confirm(command) {
    await lumine.commands.dispatch(editor.getElement(), command);
    assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    await controller.modals.inputDialog.setQuery("Owned selected change");
    await lumine.commands.dispatch(controller.modals.inputDialog.getElement(), "core:confirm");
    assert.equal((await repository.getCommit("HEAD")).subject, "Owned selected change");
  }

  async function expectOnlyCurrentCommitted(file, contents) {
    assert.equal(
      (await git(["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"])).trim(),
      file,
    );
    assert.equal(await git(["show", `HEAD:${file}`]), contents);
    assert.equal(await git(["show", "HEAD:other.txt"]), "other baseline\n");
    assert.equal((await git(["diff", "--cached", "--name-only"])).trim(), "other.txt");
    assert.equal(await git(["show", ":other.txt"]), "other staged change\n");
  }

  it("refreshes the commit preview without reopening the prompt or losing the draft", async () => {
    const key = "git.diffAlgorithm";
    const previous = lumine.config.get(key);
    try {
      await controller.commitDialog({ context: { repository } });
      const { diffReport, inputDialog } = controller.modals;
      await inputDialog.setQuery("Keep this draft");
      const initial = diffReport.data;
      const algorithm = previous === "minimal" ? "patience" : "minimal";
      lumine.config.set(key, algorithm);
      await diffReport.ready;
      assert.equal(controller.modals.diffReport, diffReport);
      assert.notEqual(diffReport.data, initial);
      assert.equal(diffReport.data.algorithm, algorithm);
      assert.equal(inputDialog.getQuery(), "Keep this draft");
      assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    } finally {
      controller.modals.clearPreview();
      lumine.config.set(key, previous);
    }
  });

  it("commits a modified current file and preserves unrelated staged changes", async () => {
    editor.setText("active selected change\n");
    await editor.save();
    await confirm("git-command:quick-commit-current-file");
    await expectOnlyCurrentCommitted("active.txt", "active selected change\n");
  });

  it("commits a newly added current file and preserves unrelated staged changes", async () => {
    editor.destroy();
    const file = path.join(scratch, "added.txt");
    await fs.writeFile(file, "new selected file\n");
    editor = await lumine.workspace.open(file);
    await confirm("git-command:quick-commit-current-file");
    await expectOnlyCurrentCommitted("added.txt", "new selected file\n");
  });

  it("keeps the ordinary commit action including every staged file", async () => {
    editor.setText("active selected change\n");
    await editor.save();
    await repository.getOperations().stageFiles(["active.txt"]);
    await confirm("git-command:commit");
    assert.deepEqual(
      (await git(["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"])).trim().split("\n"),
      ["active.txt", "other.txt"],
    );
    assert.equal(await git(["show", "HEAD:other.txt"]), "other staged change\n");
    assert.equal((await git(["diff", "--cached", "--name-only"])).trim(), "");
  });

  it("treats the current filename as a literal path rather than a Git pathspec", async () => {
    await fs.writeFile(path.join(scratch, "a.txt"), "a staged change\n");
    await repository.getOperations().stageFiles(["a.txt"]);
    editor.destroy();
    editor = await lumine.workspace.open(path.join(scratch, "[a].txt"));
    editor.setText("bracket selected change\n");
    await editor.save();
    await confirm("git-command:quick-commit-current-file");
    assert.equal(
      (await git(["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"])).trim(),
      "[a].txt",
    );
    assert.equal(await git(["show", "HEAD:[a].txt"]), "bracket selected change\n");
    assert.equal(await git(["show", "HEAD:a.txt"]), "a baseline\n");
    assert.deepEqual((await git(["diff", "--cached", "--name-only"])).trim().split("\n"), [
      "a.txt",
      "other.txt",
    ]);
    assert.equal(await git(["show", ":a.txt"]), "a staged change\n");
  });
});
