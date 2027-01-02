const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { ACTIONS } = require("../../lib/command-list");

describe("git-command", () => {
  let controller;
  let editor;
  let filePath;
  let main;
  let repository;
  let workingDirectory;
  let additionalRepositories;
  let additionalDirectories;

  beforeEach(async () => {
    lumine.config.set("git.protectCommits", false);
    lumine.config.set("git.protectPushes", false);
    additionalRepositories = [];
    additionalDirectories = [];
    workingDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "git-command-"));
    repository = await lumine.repositories.initialize(workingDirectory, { initialBranch: "main" });
    const operations = repository.getOperations();
    await operations.setConfig("user.name", "Git Command Specs");
    await operations.setConfig("user.email", "specs@lumine.invalid");

    filePath = path.join(workingDirectory, "example.txt");
    fs.writeFileSync(filePath, "initial\n");
    await operations.stageFiles(["example.txt"]);
    await operations.commit("Initial commit");

    editor = await lumine.workspace.open(filePath);
    globalThis.attachToDOM(lumine.workspace.getElement());
    const activation = lumine.packages.activatePackage("git-command");
    const opening = lumine.commands.dispatch(
      lumine.workspace.getElement(),
      "git-command:show-command-list",
    );
    await activation;
    await opening;
    main = lumine.packages.getActivePackage("git-command").mainModule;
    controller = main.controller;
    main.commandList.hide();
  });

  afterEach(async () => {
    lumine.repositories.setActiveRepository(null);
    await lumine.packages.deactivatePackage("command-palette");
    await lumine.packages.deactivatePackage("git-command");
    await lumine.packages.deactivatePackage("git-panel");
    for (const pane of lumine.workspace.getPanes()) {
      for (const item of pane.getItems()) {
        await pane.destroyItem(item, { force: true });
      }
    }
    lumine.repositories.forget(repository);
    for (const additional of additionalRepositories) lumine.repositories.forget(additional);
    lumine.config.unset("git.protectCommits");
    lumine.config.unset("git.protectPushes");
    await lumine.fileWatchClient.settlePendingTeardown();
    await Promise.all(
      [workingDirectory, ...additionalDirectories].map((directory) =>
        fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
      ),
    );
  });

  async function anotherRepository() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "git-command-context-"));
    additionalDirectories.push(directory);
    const additional = await lumine.repositories.initialize(directory, { initialBranch: "main" });
    additionalRepositories.push(additional);
    const operations = additional.getOperations();
    await operations.setConfig("user.name", "Git Command Specs");
    await operations.setConfig("user.email", "specs@lumine.invalid");
    const additionalPath = path.join(directory, "other.txt");
    fs.writeFileSync(additionalPath, "initial other\n");
    await operations.stageFiles(["other.txt"]);
    await operations.commit("Initial other commit");
    return { repository: additional, filePath: additionalPath, directory };
  }

  async function stagedNames(target) {
    const result = await target
      .getOperations()
      .executeGit(["diff", "--cached", "--name-only"], { readOnly: true });
    return result.stdout.trim();
  }

  it("registers its commands and opens the select list in a modal panel", () => {
    lumine.commands.dispatch(lumine.workspace.getElement(), "git-command:show-command-list");

    assert.equal(main.commandList.selectListHost.isVisible(), true);
    assert.equal(main.commandList.selectListHost.getPanel().isVisible(), true);
    assert.ok(
      main.commandList.selectList.getElement().textContent.includes("Quick commit current file"),
    );
    const byAction = (a, b) => a.action.localeCompare(b.action);
    assert.deepEqual(
      main.commandList.selectList.getItems().toSorted(byAction),
      ACTIONS.toSorted(byAction),
    );
    for (const { action, icon } of ACTIONS) assert.ok(lumine.icons.has(icon), action);
    const list = main.commandList.selectList.getElement();
    assert.equal(
      list.querySelector(".primary-line.icon-trashcan .primary-text")?.textContent,
      "Restore current file",
    );
    assert.ok(
      main.commandList.selectList.getElement().querySelectorAll(".select-list-separator").length >
        0,
    );

    const commands = lumine.commands.findCommands({ target: lumine.workspace.getElement() });
    assert.equal(
      commands.find(({ name }) => name === "git-command:show-command-list").modal,
      "Git command",
    );
    assert.equal(commands.find(({ name }) => name === "git-command:commit").modal, "Commit");
  });

  it("does not treat ignored-only files or excluded untracked files as actionable changes", async () => {
    const target = lumine.workspace.getElement();
    const available = (action) => lumine.commands.canDispatch(target, "git-command:" + action);
    const actions = ["stage-all-and-commit", "diff-all", "open-changed-files"];
    lumine.repositories.setActiveRepository(repository, { pin: true });

    // Keep ignore policy inside this test's repository and exercise the real
    // worker snapshot rather than depending on its internal parser path.
    const info = path.join(repository.getPath(), "info");
    fs.mkdirSync(info, { recursive: true });
    fs.appendFileSync(path.join(info, "exclude"), "\n/build/\n!/new-file.txt\n");
    fs.mkdirSync(path.join(workingDirectory, "build"));
    fs.writeFileSync(path.join(workingDirectory, "build", "ignored.txt"), "output\n");
    const ignored = await repository.refreshStatusSnapshot({ includeIgnored: true });
    assert.ok(ignored.head.oid);
    assert.ok(ignored.counts.ignored > 0);
    assert.equal(ignored.counts.untracked, 0);
    assert.equal(ignored.counts.staged + ignored.counts.unstaged + ignored.counts.conflicted, 0);
    for (const action of [...actions, "stash"]) assert.equal(available(action), false, action);

    fs.writeFileSync(path.join(workingDirectory, "new-file.txt"), "untracked\n");
    const pending = await repository.refreshStatusSnapshot({ includeIgnored: true });
    assert.equal(pending.counts.untracked, 1);
    assert.equal(pending.counts.unstaged, 1);
    assert.equal(pending.counts.staged + pending.counts.conflicted, 0);
    for (const action of actions) assert.equal(available(action), true, action);
    const key = "git-command.stashIncludeUntracked";
    const previous = lumine.config.get(key, { sources: [lumine.config.mainSource] });
    try {
      lumine.config.set(key, false);
      assert.equal(available("stash"), false);
      lumine.config.set(key, true);
      assert.equal(available("stash"), true);
    } finally {
      if (previous === undefined) lumine.config.unset(key);
      else lumine.config.set(key, previous);
    }
  });

  it("routes a dispatched action through the controller", (t) => {
    const performResult = Promise.resolve();
    t.mock.method(controller, "perform", () => performResult);

    lumine.commands.dispatch(lumine.workspace.getElement(), "git-command:stage-all");

    const [action, options] = controller.perform.mock.calls.at(-1).arguments;
    assert.equal(action, "stage-all");
    assert.equal(options.event.target, lumine.workspace.getElement());
  });

  it("dispatches repository actions to pinned B and file actions to focused A", async () => {
    const other = await anotherRepository();
    editor.setText("change in focused A\n");
    await editor.save();
    fs.writeFileSync(other.filePath, "change in pinned B\n");
    lumine.repositories.setActiveRepository(other.repository, { pin: true });
    assert.equal(lumine.workspace.getActiveTextEditor(), editor);
    await lumine.commands.dispatch(lumine.workspace.getElement(), "git-command:stage-all");
    assert.equal(await stagedNames(other.repository), "other.txt");
    assert.equal(await stagedNames(repository), "");
    await lumine.commands.dispatch(lumine.workspace.getElement(), "git-command:stage-current-file");
    assert.equal(await stagedNames(repository), "example.txt");
    assert.equal(lumine.repositories.getActiveRepository(), other.repository);
  });

  it("uses a non-active editor's dispatch target for file actions", async () => {
    const other = await anotherRepository();
    const originatingEditor = await lumine.workspace.open(other.filePath);
    originatingEditor.setText("change in originating editor\n");
    await originatingEditor.save();
    await other.repository.refreshStatusSnapshot();
    lumine.workspace.getActivePane().activateItem(editor);
    lumine.repositories.setActiveRepository(repository, { pin: true });
    await lumine.commands.dispatch(
      lumine.views.getView(originatingEditor),
      "git-command:stage-current-file",
    );
    assert.equal(lumine.workspace.getActiveTextEditor(), editor);
    assert.equal(await stagedNames(other.repository), "other.txt");
    assert.equal(await stagedNames(repository), "");
  });

  it("coexists with the bundled Command Palette", async () => {
    const activation = lumine.packages.activatePackage("command-palette");
    const opening = lumine.commands.dispatch(
      lumine.workspace.getElement(),
      "command-palette:toggle",
    );
    const commandPalette = await activation;
    await opening;
    await lumine.views.getNextUpdatePromise();

    const { selectListHost, selectList } = commandPalette.mainModule.list;
    assert.equal(selectListHost.isVisible(), true);
    assert.equal(
      selectList.getItems().some(({ name }) => name === "git-command:show-command-list"),
      true,
    );
  });

  it("uses close and push primary actions for the two command kinds", async (t) => {
    const performResult2 = Promise.resolve();
    const perform = t.mock.method(controller, "perform", () => performResult2);
    const host = main.commandList.selectListHost;
    const list = main.commandList.selectList;

    host.show();
    await list.selectItemById("stage-all");
    const closed = await list.confirmSelection();
    assert.equal(closed.action.disposition, "close");
    assert.equal(perform.mock.calls.at(-1).arguments[0], "stage-all");
    assert.equal(perform.mock.calls.at(-1).arguments[1].crumb, "Stage all");
    assert.equal(
      perform.mock.calls.at(-1).arguments[1].event.context.window,
      lumine.workspace.getMainWindow(),
    );
    assert.equal(host.isVisible(), false);

    host.show();
    await list.selectItemById("commit");
    const pushed = await list.confirmSelection();
    assert.equal(pushed.action.disposition, "push");
    assert.equal(perform.mock.calls.at(-1).arguments[0], "commit");
    assert.equal(perform.mock.calls.at(-1).arguments[1].crumb, "Commit");
    assert.equal(
      perform.mock.calls.at(-1).arguments[1].event.context.window,
      lumine.workspace.getMainWindow(),
    );
    assert.equal(host.isVisible(), true);
  });

  it("runs a live selection through its stable item action", async (t) => {
    const onConfirm = t.mock.fn(async () => true);
    const item = {
      branch: "topic",
      label: "topic",
      detail: "Local branch",
      icon: "git-branch",
    };

    await controller.modals.showSelection({ items: [item], onConfirm });
    const list = controller.modals.selectList;
    assert.equal(list.getSelectedItemId(), "branch:topic");
    assert.ok(list.getElement().querySelector(".primary-line.icon-git-branch"));
    const result = await list.confirmSelection();

    assert.equal(result.action.disposition, "stay");
    assert.equal(onConfirm.mock.calls.at(-1).arguments[0], item);
    assert.equal(typeof onConfirm.mock.calls.at(-1).arguments[1], "function");
    assert.equal(controller.modals.selectListHost.isVisible(), false);
  });

  it("stages the active file through repository operations", async () => {
    editor.setText("changed\n");
    await editor.save();

    await controller.stageCurrentFile();

    const result = await lumine.repositories.executeGit(
      ["diff", "--cached", "--name-only"],
      workingDirectory,
    );
    assert.equal(result.stdout.trim(), "example.txt");
  });

  it("does not stage the former path after Save As during repository discovery", async (t) => {
    editor.setText("unstaged source change\n");
    await editor.save();
    const sourcePath = editor.getPath();
    const discovered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const resolveForPath = lumine.repositories.resolveForPath.bind(lumine.repositories);
    t.mock.method(lumine.repositories, "resolveForPath", async (candidate, options) => {
      if (candidate === sourcePath) {
        discovered.resolve();
        await resume.promise;
      }
      return resolveForPath(candidate, options);
    });
    const staging = controller.perform("stage-current-file", {
      context: { editor, path: sourcePath, repository: null },
    });
    try {
      await Promise.race([
        discovered.promise,
        staging.then(() => {
          throw new Error("Repository discovery was not reached");
        }),
      ]);
      await editor.saveAs(path.join(workingDirectory, "save-as.txt"));
    } finally {
      resume.resolve();
      await staging;
    }
    assert.equal(await stagedNames(repository), "");
    assert.equal(fs.readFileSync(sourcePath, "utf8"), "unstaged source change\n");
  });

  it("keeps the original disk changes when Save As supersedes a restore confirmation", async (t) => {
    editor.setText("retained disk changes\n");
    await editor.save();
    await repository.refreshStatusSnapshot();
    const entered = Promise.withResolvers();
    const answer = Promise.withResolvers();
    t.mock.method(lumine.window, "confirm", () => {
      entered.resolve();
      return answer.promise;
    });
    const restoring = lumine.commands.dispatch(
      editor.getElement(),
      "git-command:restore-current-file",
    );
    const destination = path.join(workingDirectory, "save-as.txt");
    try {
      await Promise.race([
        entered.promise,
        Promise.resolve(restoring).then(() => {
          throw new Error("Restore confirmation was not reached");
        }),
      ]);
      editor.setText("new editor contents\n");
      await editor.saveAs(destination);
      answer.resolve(0);
    } finally {
      answer.resolve(1);
      await restoring;
    }

    assert.equal(fs.readFileSync(filePath, "utf8"), "retained disk changes\n");
    assert.equal(fs.readFileSync(destination, "utf8"), "new editor contents\n");
  });

  it("dismisses a quick commit when the file is retargeted while its prompt is open", async () => {
    editor.setText("retained unstaged changes\n");
    await editor.save();
    await repository.refreshStatusSnapshot();
    const previousHead = (await repository.getCommit("HEAD")).sha;
    await lumine.commands.dispatch(editor.getElement(), "git-command:quick-commit-current-file");
    assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    await editor.saveAs(path.join(workingDirectory, "save-as.txt"));
    await controller.modals.inputDialog.setQuery("Must not commit a stale path");
    await lumine.commands.dispatch(controller.modals.inputDialog.getElement(), "core:confirm");

    assert.equal((await repository.getCommit("HEAD")).sha, previousHead);
    assert.equal(await stagedNames(repository), "");
    assert.equal(controller.modals.inputDialogHost.isVisible(), false);
  });

  it("shows central status data in an output pane", async () => {
    editor.setText("changed\n");
    await editor.save();

    await controller.showStatus();

    const output = lumine.workspace.getActivePaneItem();
    assert.equal(output.getTitle(), "Git Status");
    assert.ok(output.getElement().textContent.includes("example.txt"));
    assert.equal(output.serialize, undefined);
  });

  it("renders the staged index separately from later worktree edits", async () => {
    editor.setText("staged\n");
    await editor.save();
    await repository.getOperations().stageFiles(["example.txt"]);
    editor.setText("worktree\n");
    await editor.save();

    const text = await controller.diffText(repository, ["example.txt"]);

    assert.ok(text.includes("Staged changes"));
    assert.ok(text.includes("+staged"));
    assert.ok(text.includes("Unstaged changes"));
    assert.ok(text.includes("+worktree"));
  });

  for (const method of ["diffCurrentFile", "diffAll"]) {
    it(`renders ${method} with separate snapshots in Unified and Side by Side`, async () => {
      await lumine.packages.activatePackage("git-panel");
      editor.setText("staged\n");
      await editor.save();
      await repository.getOperations().stageFiles(["example.txt"]);
      editor.setText("worktree\n");
      await editor.save();

      await controller[method]();
      const output = lumine.workspace.getActivePaneItem();
      const report = output.diffReport;
      assert.equal(report.view.getDiffView(), "unified");
      assert.equal(report.view.props.readOnly, true);
      for (const mode of ["unified", "side-by-side"]) {
        await report.view.setDiffView(mode);
        await report.select("staged");
        assert.ok(report.view.props.multiFilePatch.toString().includes("+staged"));
        assert.ok(!report.view.props.multiFilePatch.toString().includes("+worktree"));
        await report.select("unstaged");
        assert.ok(report.view.props.multiFilePatch.toString().includes("-staged"));
        assert.ok(report.view.props.multiFilePatch.toString().includes("+worktree"));
        assert.equal(report.view.getDiffView(), mode);
        assert.equal(
          report.element.querySelectorAll("lumine-text-editor").length,
          mode === "side-by-side" ? 2 : 1,
        );
      }
      lumine.workspace.getActivePane().activateItem(editor);
      await controller[method]();
      const next = lumine.workspace.getActivePaneItem();
      assert.notEqual(next, output);
      assert.notEqual(next.getSingletonKey(), output.getSingletonKey());
      assert.equal(output.diffReport.selected, "unstaged");
      assert.equal(output.diffReport.view.getDiffView(), "side-by-side");
      const staged = await lumine.repositories.executeGit(["diff", "--cached"], workingDirectory);
      assert.ok(staged.stdout.includes("+staged"));
      assert.ok(!staged.stdout.includes("+worktree"));
    });
  }

  it("shows no file headers for unchanged snapshots in either layout", async () => {
    await lumine.packages.activatePackage("git-panel");
    await controller.diffCurrentFile();
    const output = lumine.workspace.getActivePaneItem();
    const report = output.diffReport;
    for (const section of ["staged", "unstaged"]) {
      await report.select(section);
      for (const mode of ["unified", "side-by-side"]) {
        await report.view.setDiffView(mode);
        assert.deepEqual(report.view.props.multiFilePatch.getFilePatches(), []);
        assert.equal(report.element.querySelector(".git-panel-FilePatchView-header"), null);
        assert.ok(report.element.textContent.includes("No changes to display"));
      }
    }
    lumine.workspace.getActivePane().activateItem(editor);
    editor.setText("changed\n");
    await editor.save();
    await controller.diffCurrentFile();
    const changed = lumine.workspace.getActivePaneItem();
    assert.notEqual(changed, output);
    assert.equal(report.view.getDiffView(), "side-by-side");
    assert.equal(report.view.props.multiFilePatch.anyPresent(), false);
    await changed.diffReport.select("unstaged");
    assert.equal(changed.diffReport.view.props.multiFilePatch.anyPresent(), true);
    assert.notEqual(
      changed.diffReport.element.querySelector(".git-panel-FilePatchView-header"),
      null,
    );
    editor.setText("initial\n");
    await editor.save();
    lumine.workspace.getActivePane().activateItem(editor);
    await controller.diffCurrentFile();
    assert.equal(report.view.getDiffView(), "side-by-side");
    assert.deepEqual(report.view.props.multiFilePatch.getFilePatches(), []);
    assert.equal(report.element.querySelector(".git-panel-FilePatchView-header"), null);
    assert.ok(report.element.textContent.includes("No changes to display"));
  });

  it("reconnects Git Panel diffs after provider unload while retaining the text report", async () => {
    assert.equal(lumine.packages.isPackageActive("git-panel"), false);
    const provider = await lumine.packages.activatePackage("git-panel");
    const previousService = provider.mainModule.provideDiff();
    assert.equal(main.diffService, previousService);
    editor.setText("worktree\n");
    await editor.save();
    await controller.diffAll();
    const report = lumine.workspace.getActivePaneItem().diffReport;
    await report.view.setDiffView("side-by-side");
    const previousPatch = report.patches.get("unstaged");
    await lumine.packages.unloadPackage("git-panel");
    assert.equal(main.diffService, null);
    assert.equal(report.view, null);
    assert.equal(previousPatch.isDisposed(), true);
    assert.ok(report.body.textContent.includes("Git Panel diff service is inactive"));
    assert.ok(report.body.textContent.includes("+worktree"));
    const nextProvider = await lumine.packages.activatePackage("git-panel");
    assert.equal(main.diffService, nextProvider.mainModule.provideDiff());
    assert.notEqual(main.diffService, previousService);
    assert.equal(report.view.getDiffView(), "side-by-side");
    assert.equal(lumine.packages.isPackageActive("git-panel"), true);
  });

  it("does not let an obsolete provider edge clear its replacement", () => {
    const bridge = {};
    const first = main.consumeDiff(bridge);
    const second = main.consumeDiff(bridge);
    first.dispose();
    assert.equal(main.diffService, bridge);
    assert.equal(controller.diffService, bridge);
    second.dispose();
    assert.equal(main.diffService, null);
    assert.equal(controller.diffService, null);
  });

  it("opens existing changed files without opening ignored paths or directories", async (t) => {
    const ignoredPath = path.join(workingDirectory, "ignored.txt");
    fs.writeFileSync(ignoredPath, "ignored\n");
    fs.mkdirSync(path.join(workingDirectory, "nested-repository"));
    const ensureStatusSnapshotResult = {
      files: [
        { path: "ignored.txt", ignored: true },
        { path: "missing.txt" },
        { path: "nested-repository" },
        { path: "example.txt" },
      ],
    };
    t.mock.method(repository, "ensureStatusSnapshot", async () => ensureStatusSnapshotResult);
    const openResult = editor;
    const open = t.mock.method(lumine.workspace, "open", async () => openResult);
    const notification = t.mock.method(lumine.notifications, "addSuccess", () => {});

    await controller.openChangedFiles();

    assert.deepEqual(globalThis.callArgs(open), [
      [path.join(repository.getWorkingDirectory(), "example.txt"), { activatePane: false }],
    ]);
    globalThis.assertCalledWith(notification, "Opened 1 changed file");
  });

  it("previews and quick-commits the active file", async () => {
    editor.setText("quick change\n");
    await editor.save();

    await controller.quickCommitCurrentFile({ crumb: "Quick commit" });
    assert.ok(controller.modals.preview.textContent.includes("-initial"));
    assert.ok(controller.modals.preview.textContent.includes("+quick change"));

    await controller.modals.inputDialog.setQuery("Quick update");
    await lumine.commands.dispatch(controller.modals.inputDialog.getElement(), "core:confirm");

    const result = await lumine.repositories.executeGit(
      ["log", "-1", "--format=%s"],
      workingDirectory,
    );
    assert.equal(result.stdout.trim(), "Quick update");
  });

  it("uses Side by Side in the commit preview without changing the commit workflow", async () => {
    await lumine.packages.activatePackage("git-panel");
    editor.setText("quick change\n");
    await editor.save();
    await controller.quickCommitCurrentFile({ crumb: "Quick commit" });
    const report = controller.modals.diffReport;
    assert.equal(report.selected, "unstaged");
    assert.equal(report.view.getDiffView(), "unified");
    await report.view.setDiffView("side-by-side");
    assert.equal(report.element.querySelectorAll("lumine-text-editor").length, 2);
    const stagedBefore = await lumine.repositories.executeGit(
      ["diff", "--cached", "--name-only"],
      workingDirectory,
    );
    assert.equal(stagedBefore.stdout, "");

    await controller.modals.inputDialog.setQuery("Visual preview update");
    await lumine.commands.dispatch(controller.modals.inputDialog.getElement(), "core:confirm");
    const result = await lumine.repositories.executeGit(
      ["log", "-1", "--format=%s"],
      workingDirectory,
    );
    assert.equal(result.stdout.trim(), "Visual preview update");
    assert.equal(controller.modals.diffReport, null);
    assert.equal(report.destroyed, true);
  });

  it("creates stashes through the repository operation facade", async () => {
    editor.setText("stash me\n");
    await editor.save();

    controller.stash();
    await controller.modals.confirmInput("Saved work");

    const result = await lumine.repositories.executeGit(["stash", "list"], workingDirectory);
    assert.ok(result.stdout.includes("Saved work"));
    assert.equal(fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n"), "initial\n");
  });

  it("blocks commits on configured protected branches", async () => {
    lumine.config.set("git.protectCommits", true);
    lumine.config.set("git.protectedBranches", ["main"]);
    await controller.commit();
    const previousHead = repository.getStatusSnapshot().head.oid;
    await controller.modals.confirmInput("Blocked commit");
    assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    assert.ok(
      controller.modals.inputDialog.getElement().textContent.includes("protected branch main"),
    );
    assert.equal(repository.getStatusSnapshot().head.oid, previousHead);
  });

  it("keeps the commit dialog open when HEAD changes after its preview", async () => {
    editor.setText("staged for the preview\n");
    await editor.save();
    await repository.getOperations().stageFiles(["example.txt"]);
    await lumine.commands.dispatch(lumine.workspace.getElement(), "git-command:commit");
    assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    await repository.getOperations().commit("Concurrent commit");
    const current = await repository.refreshStatusSnapshot();
    await controller.modals.inputDialog.setQuery("Obsolete preview commit");
    await lumine.commands.dispatch(controller.modals.inputDialog.getElement(), "core:confirm");
    assert.equal(controller.modals.inputDialogHost.isVisible(), true);
    assert.ok(controller.modals.inputDialog.getElement().textContent.includes("HEAD changed"));
    assert.equal(repository.getStatusSnapshot().head.oid, current.head.oid);
    const latest = await repository.getCommit("HEAD");
    assert.equal(latest.subject, "Concurrent commit");
  });

  it("removes its commands when deactivated", async (t) => {
    await lumine.packages.deactivatePackage("git-command");
    t.mock.method(controller, "perform", () => {});

    lumine.commands.dispatch(lumine.workspace.getElement(), "git-command:status");

    assert.equal(controller.perform.mock.callCount(), 0);
  });
});
