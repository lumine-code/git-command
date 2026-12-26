const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const isActionAvailable = require("../../lib/command-availability");

describe("Git Command availability", () => {
  let repository, status, refs, entry, context, operations;
  beforeEach((t) => {
    status = {
      initialized: true,
      head: { oid: "commit" },
      counts: { total: 0, staged: 0, unstaged: 0, conflicted: 0 },
    };
    refs = { initialized: true, remotes: [], branches: [{ isHead: true, name: "main" }] };
    operations = { isAvailable: t.mock.fn(() => true) };
    repository = {
      isDestroyed: () => false,
      getStatusSnapshot: () => status,
      getRefsSnapshot: () => refs,
      getStatusEntry: () => entry,
      getOperations: () => operations,
    };
    context = { repository, editor: { isDestroyed: () => false }, path: "/project/file" };
    t.mock.method(lumine.repositories, "getCommandContext", () => context);
    t.mock.method(lumine.repositories, "getRepositories", () => (repository ? [repository] : []));
  });
  afterEach(() => {
    lumine.repositories.getCommandContext.mock?.restore();
    lumine.repositories.getRepositories.mock.restore();
    if (typeof lumine.repositories.getForPath?.mock?.callCount === "function")
      lumine.repositories.getForPath.mock.restore();
  });

  it("disables repository and file actions without a repository", () => {
    context.repository = null;
    repository = null;
    for (const action of [
      "status",
      "commit",
      "stage-all",
      "stage-current-file",
      "fetch",
      "fetch-all",
      "run",
    ])
      assert.equal(isActionAvailable(action, {}), false, action);
  });

  it("distinguishes clean, unstaged, staged and conflicting changes", () => {
    assert.equal(isActionAvailable("status", {}), true);
    assert.equal(isActionAvailable("commit", {}), false);
    assert.equal(isActionAvailable("stage-all", {}), false);
    status.counts = { total: 1, staged: 0, unstaged: 1, conflicted: 0 };
    assert.equal(isActionAvailable("stage-all", {}), true);
    assert.equal(isActionAvailable("commit", {}), false);
    status.counts = { total: 1, staged: 1, unstaged: 0, conflicted: 0 };
    assert.equal(isActionAvailable("commit", {}), true);
    status.counts.conflicted = 1;
    assert.equal(isActionAvailable("commit", {}), false);
  });

  it("uses file state and provider capability for operations on the current file", () => {
    entry = { unstaged: true, staged: false };
    assert.equal(isActionAvailable("stage-current-file", {}), true);
    assert.equal(isActionAvailable("unstage-current-file", {}), false);
    operations.isAvailable.mock.mockImplementation(() => false);
    assert.equal(isActionAvailable("stage-current-file", {}), false);
    operations.isAvailable.mock.mockImplementation(() => true);
    context.path = null;
    assert.equal(isActionAvailable("stage-current-file", {}), false);
  });

  it("does not treat ignored-only files or excluded untracked files as actionable changes", () => {
    const { parseStatusSnapshot } = require(
      require("node:path").join(
        lumine.application.getResourcePath(),
        "src/repository-status-snapshot",
      ),
    );
    const head = `# branch.oid ${"a".repeat(40)}\0# branch.head main\0`;
    status = parseStatusSnapshot(`${head}! build/\0`, { includesIgnored: true });
    for (const action of ["stage-all-and-commit", "diff-all", "open-changed-files", "stash"])
      assert.equal(isActionAvailable(action, {}), false, action);
    status = parseStatusSnapshot(`${head}? new-file.txt\0`, { includesIgnored: true });
    lumine.config.set("git-command.stashIncludeUntracked", false);
    assert.equal(isActionAvailable("stash", {}), false);
    lumine.config.set("git-command.stashIncludeUntracked", true);
    assert.equal(isActionAvailable("stash", {}), true);
  });

  it("refreshes an open stash menu when untracked-file policy changes", async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    status.counts = { staged: 0, unstaged: 1, conflicted: 0, untracked: 1 };
    lumine.config.set("git-command.stashIncludeUntracked", false);
    await lumine.packages.activatePackage("git-command");
    const popup = lumine.contextMenu.show(lumine.workspace.getElement(), [
      { label: "Stash", command: "git-command:stash" },
    ]);
    try {
      assert.equal(popup.element.querySelector(".menu-item").getAttribute("aria-disabled"), "true");
      lumine.config.set("git-command.stashIncludeUntracked", true);
      assert.equal(
        lumine.commands.canDispatch(lumine.workspace.getElement(), "git-command:stash"),
        true,
      );
      await globalThis.flushMicrotasks();
      assert.equal(popup.element.querySelector(".menu-item").getAttribute("aria-disabled"), null);
    } finally {
      popup.close();
      await lumine.packages.deactivatePackage("git-command");
    }
  });

  it("requires known remotes but leaves uninitialized caches loadable", () => {
    assert.equal(isActionAvailable("fetch", {}), false);
    refs.remotes = [{ name: "origin" }];
    assert.equal(isActionAvailable("fetch", {}), true);
    status.head.oid = null;
    assert.equal(isActionAvailable("push", {}), false);
    status.initialized = false;
    refs.initialized = false;
    assert.equal(isActionAvailable("push", {}), true);
  });

  it("does not restore paths absent from HEAD or partially commit while other files conflict", () => {
    entry = { staged: false, unstaged: true };
    assert.equal(isActionAvailable("restore-current-file", {}), true);
    entry = { ignored: true };
    assert.equal(isActionAvailable("blame-current-file", {}), false);
    entry.untracked = true;
    assert.equal(isActionAvailable("restore-current-file", {}), false);
    entry = { staged: true, indexStatus: "A" };
    assert.equal(isActionAvailable("restore-current-file", {}), false);
    entry = { staged: true, indexStatus: "R", originalPath: "old-name.txt" };
    assert.equal(isActionAvailable("restore-current-file", {}), false);
    entry = { unstaged: true };
    assert.equal(isActionAvailable("quick-commit-current-file", {}), true);
    status.counts.conflicted = 1;
    assert.equal(isActionAvailable("quick-commit-current-file", {}), false);
  });

  it("requires an active branch and upstream for pull but allows the push remote picker", () => {
    refs.remotes = [{ name: "first" }, { name: "second" }];
    assert.equal(isActionAvailable("fetch", {}), true);
    assert.equal(isActionAvailable("pull", {}), false);
    assert.equal(isActionAvailable("push", {}), true);
    refs.branches[0].upstream = { ref: "refs/remotes/second/main" };
    assert.equal(isActionAvailable("pull", {}), true);
    refs.remotes = [];
    refs.branches[0].upstream = { ref: "refs/heads/local" };
    assert.equal(isActionAvailable("pull", {}), true);
    assert.equal(isActionAvailable("push", {}), true);
    refs.branches = [];
    assert.equal(isActionAvailable("pull", {}), false);
    assert.equal(isActionAvailable("push", {}), false);
  });

  it("uses the backing document for whole-file operations in an embedded editor", (t) => {
    const fileEditor = { getPath: () => "/project/notebook.ipynb", isDestroyed: () => false };
    const embeddedEditor = { getPath: () => "/project/notebook-cell.py" };
    lumine.repositories.getCommandContext.mock?.restore();
    entry = { unstaged: true };
    t.mock.method(lumine.repositories, "getForPath", (path) =>
      path === fileEditor.getPath() ? repository : null,
    );
    assert.equal(
      isActionAvailable("stage-current-file", { context: { fileEditor, embeddedEditor } }),
      true,
    );
    assert.ok(
      lumine.repositories.getForPath.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, ["/project/notebook.ipynb"]),
      ),
    );
  });
});

describe("Git Command picker availability after repositories close", () => {
  let main;
  beforeEach(async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("git-command")).mainModule;
    const getRepositoriesResult = [];
    t.mock.method(lumine.repositories, "getRepositories", () => getRepositoriesResult);
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("git-command");
    await lumine.workspace.discardEditorWindows();
  });

  it("can close its existing list without a repository or document", async (t) => {
    const target = lumine.workspace.getElement();
    const name = "git-command:show-command-list";
    const load = t.mock.method(main, "loadController", () => {
      throw new Error("availability must remain passive");
    });
    assert.equal(lumine.workspace.getActiveTextEditor(), undefined);
    assert.equal(lumine.commands.canDispatch(target, name), false);
    assert.ok(main.commandLists.size === 0);
    const list = main.ensureCommandList();
    list.toggle();
    assert.equal(lumine.commands.canDispatch(target, name), true);
    assert.equal(load.mock.callCount(), 0);
    const invalidate = t.mock.method(lumine.commands, "invalidateAvailability");
    await lumine.commands.dispatch(target, name);
    assert.equal(list.selectListHost.isVisible(), false);
    assert.ok(invalidate.mock.callCount() > 0);
    assert.equal(lumine.commands.canDispatch(target, name), false);
  });

  it("keeps the visible-list exception inside its own window", async () => {
    main.ensureCommandList().toggle();
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    assert.equal(
      lumine.commands.canDispatch(extra.getElement(), "git-command:show-command-list"),
      false,
    );
    assert.equal(
      lumine.commands.canDispatch(lumine.workspace.getElement(), "git-command:show-command-list"),
      true,
    );
  });
});
