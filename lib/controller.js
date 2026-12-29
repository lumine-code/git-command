const fs = require("fs/promises");
const path = require("path");

const { parseCommandLine } = require("./command-line");
const {
  formatBlame,
  formatCommits,
  formatStatus,
  parseStashes,
  repositoryName,
} = require("./formatters");
const ModalManager = require("./modal-manager");
const { OutputManager } = require("./output-view");
const { MAX_UNTRACKED_PREVIEW_FILES, readUntrackedPreviews } = require("./file-preview");

const ACTION_METHODS = {
  status: "showStatus",
  "stage-current-file": "stageCurrentFile",
  "stage-all": "stageAll",
  "unstage-current-file": "unstageCurrentFile",
  "unstage-all": "unstageAll",
  commit: "commit",
  "stage-all-and-commit": "stageAllAndCommit",
  "quick-commit-current-file": "quickCommitCurrentFile",
  amend: "amend",
  "diff-current-file": "diffCurrentFile",
  "diff-all": "diffAll",
  log: "log",
  "log-current-file": "logCurrentFile",
  "blame-current-file": "blameCurrentFile",
  "open-changed-files": "openChangedFiles",
  "restore-current-file": "restoreCurrentFile",
  checkout: "checkout",
  "new-branch": "newBranch",
  merge: "merge",
  rebase: "rebase",
  "cherry-pick": "cherryPick",
  fetch: "fetch",
  "fetch-all": "fetchAll",
  pull: "pull",
  push: "push",
  stash: "stash",
  "manage-stashes": "manageStashes",
  run: "run",
};
const FILE_ACTIONS = require("./action-scope");
const captureFileTarget = require("./command-context");

module.exports = class Controller {
  constructor({ diffService = null, sorting } = {}) {
    this.sorting = sorting;
    this.diffService = diffService;
    this.modals = new ModalManager({ diffService });
    this.outputs = new OutputManager({ diffService });
    this.reportRequests = new Map();
    this.commitRequest = 0;
    this.windowScopes = new Map();
  }

  setDiffService(diffService) {
    this.diffService = diffService;
    this.modals.setDiffService(diffService);
    for (const scope of this.windowScopes.values()) scope.modals.setDiffService(diffService);
    this.outputs.setDiffService(diffService);
  }

  async perform(action, options = {}) {
    const method = ACTION_METHODS[action];
    if (!method || typeof this[method] !== "function") {
      return Promise.reject(new Error(`Unknown Git action: ${action}`));
    }
    try {
      const scope = FILE_ACTIONS.has(action) ? "file" : "repository";
      const window =
        options.window ??
        options.event?.context?.window ??
        lumine.workspace.getWindowForElement(options.event?.target) ??
        lumine.workspace.getMainWindow();
      let context =
        options.context ?? lumine.repositories.getCommandContext(options.event, { scope });
      const ownsFile = scope === "file" && captureFileTarget(context);
      const isCurrent = () =>
        !this.destroyed && !window.isDestroyed?.() && (!ownsFile || ownsFile());
      if (!isCurrent()) return;
      if (scope === "file" && !context.path) {
        lumine.notifications.addWarning("Save the active file before running this Git action.");
        return;
      }
      if (scope === "file" && context.path && !context.repository) {
        context = {
          ...context,
          repository: await lumine.repositories.resolveForPath(context.path),
        };
        if (!isCurrent()) return;
      }
      const scopeController = this.forWindow(window);
      return await scopeController[method]({ ...options, context, window });
    } catch (error) {
      return this.reportError(action, error);
    }
  }

  forWindow(window) {
    if (window.isMain()) return this;
    let scope = this.windowScopes.get(window);
    if (!scope) {
      scope = Object.create(this);
      scope.commitRequest = 0;
      scope.reportRequests = new Map();
      scope.modals = new ModalManager({ diffService: this.diffService, window });
      scope.outputs = Object.create(this.outputs);
      scope.outputs.show = (key, props) => this.outputs.show(key, props, { window });
      scope.lease = window.onWillDestroy(() => {
        this.windowScopes.delete(window);
        scope.destroyed = true;
        scope.cancelReports();
        scope.lease.dispose();
        scope.modals.destroy();
      });
      this.windowScopes.set(window, scope);
    }
    return scope;
  }

  getRepository(context) {
    const repository = context ? context.repository : lumine.repositories.getActiveRepository();
    if (!repository) {
      lumine.notifications.addInfo("No Git repository is open.");
      return null;
    }
    return repository;
  }

  getOperations(repository, operationName, { silent = false } = {}) {
    const operations = repository?.getOperations?.();
    if (!operations?.isAvailable(operationName)) {
      if (!silent) {
        lumine.notifications.addError(`Git ${operationName} is unavailable`, {
          description: "The active repository has no provider for this operation.",
          persistent: true,
        });
      }
      return null;
    }
    return operations;
  }

  getCurrentFile(repository, context) {
    const capture = context ?? lumine.repositories.getCommandContext(undefined, { scope: "file" });
    const { editor, path: filePath } = capture;
    const ownsFile = captureFileTarget(capture);
    const isCurrent = () =>
      !this.destroyed &&
      !repository.isDestroyed?.() &&
      ownsFile() &&
      lumine.repositories.getForPath(filePath) === repository;
    if (!filePath || !isCurrent()) {
      lumine.notifications.addInfo("The active editor is not a file in this repository.");
      return null;
    }
    return {
      editor,
      absolute: filePath,
      relative: repository.posixRelativePath(filePath),
      isCurrent,
    };
  }

  async runRaw(repository, args, options = {}) {
    const result = await repository
      .getOperations()
      .executeGit(args, { readOnly: true, ...options });
    if (result.exitCode !== 0 && !options.allowedExitCodes?.includes(result.exitCode)) {
      const error = new Error(
        result.stderr.trim() || `git ${args[0]} exited with code ${result.exitCode}`,
      );
      error.stderr = result.stderr;
      error.stdout = result.stdout;
      error.exitCode = result.exitCode;
      throw error;
    }
    return result;
  }

  async runOperation(
    repository,
    operationName,
    callback,
    successMessage,
    isCurrent = () => !this.destroyed,
  ) {
    const operations = this.getOperations(repository, operationName);
    if (!operations) return false;
    await callback(operations);
    if (successMessage && isCurrent()) {
      lumine.notifications.addSuccess(
        typeof successMessage === "function" ? successMessage() : successMessage,
      );
    }
    return true;
  }

  async showOutput(repository, key, title, content) {
    return this.outputs.show(`${repository.getWorkingDirectory()}:${key}`, {
      title,
      subtitle: repositoryName(repository),
      content,
    });
  }

  async showStatus({ context } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    return this.readReport(
      repository,
      "status",
      null,
      async (signal) => {
        const snapshot = await repository.ensureStatusSnapshot();
        const service = this.sorting?.current;
        if (!service) return formatStatus(snapshot, repository);
        const changed = snapshot.files.filter((file) => !file.ignored);
        let files = changed;
        if (changed.length > 1) {
          try {
            files = await service.sortPaths(changed, { getPath: (file) => file.path, signal });
          } catch (error) {
            if (signal.aborted) throw error;
            console.error("Unable to sort Git status", error);
          }
        }
        return formatStatus(snapshot, repository, files);
      },
      (content) => this.showOutput(repository, "status", "Git Status", content),
    );
  }

  async stageCurrentFile({ context } = {}) {
    const repository = this.getRepository(context);
    const file = repository && this.getCurrentFile(repository, context);
    if (!file) return;
    const { editor } = file;
    await this.runOperation(
      repository,
      "stageFiles",
      (operations) => operations.stageFiles([file.relative]),
      () =>
        editor &&
        !editor.isDestroyed() &&
        editor.getPath() === file.absolute &&
        editor.getFileState() === "modified"
          ? `Staged saved version of ${file.relative}; unsaved editor changes were excluded`
          : `Staged ${file.relative}`,
    );
  }

  async stageAll({ context } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    await this.runOperation(
      repository,
      "stageFiles",
      (operations) => operations.stageFiles(["."]),
      "Staged all changes",
    );
  }

  async unstageCurrentFile({ context } = {}) {
    const repository = this.getRepository(context);
    const file = repository && this.getCurrentFile(repository, context);
    if (!file) return;
    await this.runOperation(
      repository,
      "unstageFiles",
      (operations) => operations.unstageFiles([file.relative]),
      `Unstaged ${file.relative}`,
    );
  }

  async unstageAll({ context } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    await this.runOperation(
      repository,
      "unstageFiles",
      (operations) => operations.unstageFiles(["."]),
      "Unstaged all changes",
    );
  }

  async diffData(repository, paths = [], { signal } = {}) {
    const algorithm = lumine.config.get("git.diffAlgorithm");
    const requestOptions = signal ? { signal } : {};
    const snapshot = await repository.ensureStatusSnapshot(requestOptions);
    signal?.throwIfAborted();
    const stagedBase =
      !snapshot.head || snapshot.head.unborn
        ? { type: "empty" }
        : { type: "commit", revision: "HEAD" };
    const [staged, unstaged] = await Promise.all([
      repository.getDiff({
        from: stagedBase,
        to: { type: "index" },
        paths,
        format: "both",
        ...requestOptions,
      }),
      repository.getDiff({ paths, format: "both", ...requestOptions }),
    ]);
    signal?.throwIfAborted();
    const sections = [
      { id: "staged", title: "Staged Changes", rawPatch: staged.rawPatch, files: staged.files },
      {
        id: "unstaged",
        title: "Unstaged Changes",
        rawPatch: unstaged.rawPatch,
        files: unstaged.files,
      },
    ];
    const workingDirectory = repository.getWorkingDirectory?.() || "";
    const pathSet = new Set(paths);
    const untracked = [];
    let untrackedCount = 0;
    for (const entry of snapshot.files) {
      if (!entry.untracked || (pathSet.size > 0 && !pathSet.has(entry.path))) continue;
      untrackedCount++;
      if (untracked.length < MAX_UNTRACKED_PREVIEW_FILES) untracked.push(entry.path);
    }
    if (untracked.length) {
      sections.push({
        id: "untracked",
        title: "Untracked Files",
        loadText: (options) =>
          readUntrackedPreviews(workingDirectory, untracked, untrackedCount, options),
      });
    }
    return {
      sections,
      workingDirectory,
      algorithm,
      reload: (signal) => {
        if (this.destroyed || repository.isDestroyed?.()) return null;
        return this.diffData(repository, paths, { signal });
      },
    };
  }

  // Kept for callers that need a copyable text report rather than a rendered pane.
  async diffText(repository, paths = []) {
    const { sections } = await this.diffData(repository, paths);
    const texts = await Promise.all(
      sections.map(async ({ title, rawPatch, text, loadText }) => {
        const content = loadText ? await loadText() : (text ?? rawPatch);
        if (!loadText && text === undefined && !content.trim()) return "";
        return `${title.replace(" Changes", " changes")}\n${"=".repeat(title.length)}\n\n${content}`;
      }),
    );
    return texts.filter(Boolean).join("\n\n") || "No changes.";
  }

  async readReport(repository, key, file, read, publish) {
    const reportKey = `${repository.getWorkingDirectory()}:${key}`;
    const request = new AbortController();
    const previous = this.reportRequests.get(reportKey);
    this.reportRequests.set(reportKey, request);
    previous?.abort();
    const isCurrent = () =>
      !request.signal.aborted &&
      !this.destroyed &&
      !repository.isDestroyed?.() &&
      (!file || file.isCurrent());
    let closed, moved;
    try {
      if (!isCurrent()) return;
      if (file) {
        closed = file.editor.onDidDestroy(() => request.abort());
        moved = file.editor.onDidChangePath(() => {
          if (!file.isCurrent()) request.abort();
        });
      }
      const result = await read(request.signal);
      if (isCurrent()) return publish(result, reportKey);
    } catch (error) {
      if (isCurrent()) throw error;
    } finally {
      closed?.dispose();
      moved?.dispose();
      if (this.reportRequests.get(reportKey) === request) this.reportRequests.delete(reportKey);
    }
  }

  cancelReports() {
    for (const request of this.reportRequests.values()) request.abort();
    this.reportRequests.clear();
  }

  showDiff(repository, key, title, paths = [], file) {
    return this.readReport(
      repository,
      key,
      file,
      (signal) => this.diffData(repository, paths, { signal }),
      (diffData, reportKey) =>
        this.outputs.show(reportKey, {
          title,
          subtitle: repositoryName(repository),
          diffData,
        }),
    );
  }

  async diffCurrentFile({ context } = {}) {
    const repository = this.getRepository(context);
    const file = repository && this.getCurrentFile(repository, context);
    if (!file) return;
    await this.showDiff(
      repository,
      `diff:${file.relative}`,
      `Diff: ${file.relative}`,
      [file.relative],
      file,
    );
  }

  async diffAll({ context } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    await this.showDiff(repository, "diff", "Git Diff");
  }

  async log({ context } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    const page = await repository.getCommits({ limit: lumine.config.get("git-command.logLimit") });
    await this.showOutput(repository, "log", "Git Log", formatCommits(page.commits));
  }

  async logCurrentFile({ context } = {}) {
    const repository = this.getRepository(context);
    const file = repository && this.getCurrentFile(repository, context);
    if (!file) return;
    const key = `log:${file.relative}`;
    await this.readReport(
      repository,
      key,
      file,
      (signal) =>
        repository.getCommits({
          path: file.relative,
          limit: lumine.config.get("git-command.logLimit"),
          signal,
        }),
      (page) =>
        this.showOutput(repository, key, `History: ${file.relative}`, formatCommits(page.commits)),
    );
  }

  async blameCurrentFile({ context } = {}) {
    const repository = this.getRepository(context);
    const file = repository && this.getCurrentFile(repository, context);
    if (!file) return;
    const key = `blame:${file.relative}`;
    await this.readReport(
      repository,
      key,
      file,
      (signal) => repository.getBlame(file.relative, { signal }),
      (blame) => this.showOutput(repository, key, `Blame: ${file.relative}`, formatBlame(blame)),
    );
  }

  async openChangedFiles({ context } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    const snapshot = await repository.ensureStatusSnapshot();
    let opened = 0;
    for (const entry of snapshot.files) {
      if (entry.ignored) continue;
      const filePath = path.join(repository.getWorkingDirectory(), entry.path);
      // Status includes ignored directories, removed paths, and dirty submodules.
      // Only existing files can become editor tabs. Open them in sequence so a
      // large status snapshot does not start thousands of buffer loads at once.
      let stat;
      try {
        stat = await fs.stat(filePath);
      } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
        throw error;
      }
      if (!stat.isFile()) continue;
      await lumine.workspace.open(filePath, { activatePane: false });
      opened++;
    }
    lumine.notifications.addSuccess(`Opened ${opened} changed ${opened === 1 ? "file" : "files"}`);
  }

  async restoreCurrentFile({ context, window = lumine.workspace.getMainWindow() } = {}) {
    const repository = this.getRepository(context);
    const file = repository && this.getCurrentFile(repository, context);
    if (!file) return;
    const answer = await window.confirm({
      message: `Restore ${file.relative}?`,
      detail: "This discards both staged and unstaged changes to the file.",
      buttons: ["Restore", "Cancel"],
    });
    if (answer !== 0 || window.isDestroyed?.() || !file.isCurrent()) return;
    await this.runOperation(
      repository,
      "checkoutFiles",
      (operations) => operations.checkoutFiles([file.relative], "HEAD"),
      `Restored ${file.relative}`,
    );
  }

  async commitDialog({ context, crumb, stageAll = false, currentFile = null, amend = false }) {
    const request = ++this.commitRequest;
    const inputRevision = this.modals.inputRevision;
    const repository = this.getRepository(context);
    if (!repository) return;
    const paths = currentFile ? [currentFile.relative] : [];
    const previewData = await this.diffData(repository, paths);
    let query = "";
    if (amend) {
      const previous = await repository.getCommit("HEAD");
      query = previous ? [previous.subject, previous.body].filter(Boolean).join("\n\n") : "";
    }

    if (
      this.destroyed ||
      request !== this.commitRequest ||
      inputRevision !== this.modals.inputRevision ||
      (currentFile && !currentFile.isCurrent())
    )
      return;
    const expectedHead = { ...repository.getStatusSnapshot().head };
    this.modals.showInput({
      crumb,
      query,
      previewData,
      infoMessage: amend ? "Edit the amended commit message" : "Enter a commit message",
      onConfirm: async (message, dialog, isCurrent) => {
        const ownsFile = () => !currentFile || (isCurrent() && currentFile.isCurrent());
        if (!ownsFile()) return true;
        const operations = this.getOperations(repository, "commit");
        if (!operations) return false;
        await dialog.update({ loadingMessage: "Creating commit…" });
        if (!ownsFile()) return true;
        try {
          const result = await operations.runWorkflow(
            "commit",
            async (direct) => {
              if (!ownsFile()) return false;
              if (stageAll) await direct.stageFiles(["."]);
              if (currentFile) {
                await direct.executeGit(["--literal-pathspecs", "add", "--", currentFile.relative]);
                await direct.executeGit(
                  [
                    "--literal-pathspecs",
                    "commit",
                    "--only",
                    "--file=-",
                    "--",
                    currentFile.relative,
                  ],
                  { stdin: message },
                );
              } else {
                await direct.commit(message, { amend });
              }
            },
            { guards: ["commit"], expectedHead },
          );
          if (result === false) return true;
          if (isCurrent())
            lumine.notifications.addSuccess(amend ? "Amended the latest commit" : "Created commit");
          return true;
        } catch (error) {
          await dialog.update({
            loadingMessage: null,
            status: { type: "error", message: this.errorMessage(error) },
          });
          return false;
        }
      },
    });
  }

  commit({ crumb, context } = {}) {
    return this.commitDialog({ crumb, context });
  }

  stageAllAndCommit({ crumb, context } = {}) {
    return this.commitDialog({ crumb, context, stageAll: true });
  }

  quickCommitCurrentFile({ context, crumb } = {}) {
    const repository = this.getRepository(context);
    const currentFile = repository && this.getCurrentFile(repository, context);
    if (!currentFile) return undefined;
    return this.commitDialog({ crumb, context, currentFile });
  }

  amend({ crumb, context } = {}) {
    return this.commitDialog({ crumb, context, amend: true });
  }

  async prepareSelection(options, loadItems) {
    const pending = await this.modals.showSelection(options);
    if (!pending || this.destroyed) return;
    try {
      const items = await loadItems();
      if (this.destroyed || this.modals.pendingSelection !== pending) return;
      await this.modals.updateSelection(items, pending);
    } catch (error) {
      if (!this.destroyed && this.modals.pendingSelection === pending) throw error;
    }
  }

  async branchSelection(operationName, crumb, context) {
    const repository = this.getRepository(context);
    if (!repository) return;
    const loadItems = async () => {
      const refs = await repository.ensureRefsSnapshot();
      return refs.branches
        .filter((branch) => !branch.isHead)
        .map((branch) => ({
          branch: branch.name,
          label: branch.name,
          detail: branch.upstream?.name || "Local branch",
          icon: "icon-git-branch",
          searchText: `${branch.name} ${branch.upstream?.name || ""}`,
        }));
    };
    return this.prepareSelection(
      {
        items: [],
        loadingMessage: "Loading branches…",
        emptyMessage: "No other local branches",
        crumb,
        onConfirm: async (item, isCurrent, actionContext) => {
          const succeeded = await this.runOperation(
            repository,
            operationName,
            (operations) => {
              if (operationName === "checkout") return operations.checkout(item.branch);
              return operations[operationName](item.branch);
            },
            `${operationName === "checkout" ? "Checked out" : `${operationName}d`} ${item.branch}`,
            isCurrent,
          );
          if (succeeded && actionContext.keepOpen && isCurrent()) {
            const pending = this.modals.pendingSelection;
            const items = await loadItems();
            if (isCurrent()) await this.modals.updateSelection(items, pending);
          }
          return succeeded;
        },
      },
      loadItems,
    );
  }

  checkout({ crumb, context } = {}) {
    return this.branchSelection("checkout", crumb, context);
  }

  merge({ crumb, context } = {}) {
    return this.branchSelection("merge", crumb, context);
  }

  rebase({ crumb, context } = {}) {
    return this.branchSelection("rebase", crumb, context);
  }

  newBranch({ context, crumb } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    this.modals.showInput({
      crumb,
      infoMessage: "Create a branch from the current HEAD",
      onConfirm: (name, _dialog, isCurrent) =>
        this.runOperation(
          repository,
          "checkout",
          (operations) => operations.checkout(name, { createNew: true }),
          `Created and checked out ${name}`,
          isCurrent,
        ),
    });
  }

  async cherryPick({ context, crumb } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    return this.prepareSelection(
      {
        items: [],
        loadingMessage: "Loading commits…",
        emptyMessage: "No commits available",
        crumb,
        onConfirm: (item, isCurrent) =>
          this.runOperation(
            repository,
            "cherryPick",
            (operations) => operations.cherryPick(item.sha),
            `Cherry-picked ${item.sha.slice(0, 8)}`,
            isCurrent,
          ),
      },
      async () => {
        const page = await repository.getCommits({
          allRefs: true,
          limit: lumine.config.get("git-command.logLimit"),
        });
        return page.commits.map((commit) => ({
          sha: commit.sha,
          label: commit.subject,
          detail: `${commit.sha.slice(0, 8)} · ${commit.author.name}`,
          icon: "icon-git-commit",
          searchText: `${commit.sha} ${commit.subject} ${commit.author.name}`,
        }));
      },
    );
  }

  async fetch({ context, crumb } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    return this.prepareSelection(
      {
        items: [],
        loadingMessage: "Loading remotes…",
        emptyMessage: "No remotes configured",
        crumb,
        onConfirm: (item, isCurrent) =>
          this.runOperation(
            repository,
            "fetch",
            (operations) => operations.fetch(item.remote, null, { prune: true }),
            `Fetched ${item.remote}`,
            isCurrent,
          ),
      },
      async () => {
        const refs = await repository.ensureRefsSnapshot();
        return refs.remotes.map((remote) => ({
          remote: remote.name,
          label: remote.name,
          detail: remote.fetchUrl,
          icon: "icon-cloud-download",
          searchText: `${remote.name} ${remote.fetchUrl || ""}`,
        }));
      },
    );
  }

  async fetchAll() {
    const repositories = lumine.repositories.getRepositories();
    let fetched = 0;
    for (const repository of repositories) {
      const operations = this.getOperations(repository, "fetch");
      if (!operations) continue;
      const refs = await repository.ensureRefsSnapshot();
      for (const remote of refs.remotes) {
        await operations.fetch(remote.name, null, { prune: true });
        fetched++;
      }
    }
    lumine.notifications.addSuccess(`Fetched ${fetched} ${fetched === 1 ? "remote" : "remotes"}`);
  }

  async pull({ context } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    await this.runOperation(
      repository,
      "pull",
      (operations) => operations.pullCurrent(),
      "Pulled the current branch",
    );
  }

  async push({ context, crumb } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    const operations = this.getOperations(repository, "push");
    if (!operations) return;
    try {
      await operations.pushCurrent();
      lumine.notifications.addSuccess("Pushed the current branch");
    } catch (error) {
      if (error.code !== "ERR_GIT_REMOTE_CONTEXT") throw error;
      const refs = await repository.ensureRefsSnapshot();
      const branch = refs.branches.find((entry) => entry.isHead);
      if (!branch || refs.remotes.length === 0) throw error;
      await this.modals.showSelection({
        crumb,
        items: refs.remotes.map((remote) => ({
          remote: remote.name,
          label: remote.name,
          detail: remote.pushUrl || remote.fetchUrl,
          icon: "icon-cloud-upload",
          searchText: remote.name,
        })),
        onConfirm: (item, isCurrent) =>
          this.pushTo(repository, branch.name, item.remote, true, isCurrent),
      });
    }
  }

  pushTo(repository, branch, remote, setUpstream, isCurrent) {
    return this.runOperation(
      repository,
      "push",
      (operations) => operations.push(remote, branch, { setUpstream }),
      `Pushed ${branch} to ${remote}`,
      isCurrent,
    );
  }

  stash({ context, crumb } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    this.modals.showInput({
      crumb,
      allowEmpty: true,
      infoMessage: "Enter an optional stash message",
      onConfirm: (message, _dialog, isCurrent) => {
        const includeUntracked = lumine.config.get("git-command.stashIncludeUntracked");
        return this.runOperation(
          repository,
          "stashPush",
          (operations) =>
            operations.stashPush({
              message: message || undefined,
              includeUntracked,
            }),
          "Stashed working-tree changes",
          isCurrent,
        );
      },
    });
  }

  async manageStashes({ context, crumb } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    return this.prepareSelection(
      {
        items: [],
        supportsKeepOpen: false,
        loadingMessage: "Loading stashes…",
        emptyMessage: "No stashes",
        crumb,
        onConfirm: async (stash) => {
          await this.modals.showSecondarySelection({
            crumb: stash.reference,
            items: [
              {
                action: "stashApply",
                label: "Apply",
                past: "Applied",
                detail: "Apply and keep this stash.",
                icon: "icon-check",
              },
              {
                action: "stashPop",
                label: "Pop",
                past: "Popped",
                detail: "Apply and remove this stash.",
                icon: "icon-move-down",
              },
              {
                action: "stashDrop",
                label: "Drop",
                past: "Dropped",
                detail: "Permanently remove this stash.",
                icon: "icon-trashcan",
              },
            ],
            onConfirm: (action, isCurrent) =>
              this.runOperation(
                repository,
                action.action,
                (operations) => operations[action.action](stash.reference),
                `${action.past} ${stash.reference}`,
                isCurrent,
              ),
          });
          return false;
        },
      },
      async () => {
        const result = await this.runRaw(repository, [
          "stash",
          "list",
          "--format=%gd%x00%cr%x00%s",
        ]);
        return parseStashes(result.stdout);
      },
    );
  }

  run({ context, crumb } = {}) {
    const repository = this.getRepository(context);
    if (!repository) return;
    this.modals.showInput({
      crumb,
      infoMessage: "Enter arguments after git",
      placeholderText: "Example: status --short",
      onConfirm: async (input, dialog, isCurrent) => {
        let args;
        try {
          args = parseCommandLine(input);
          if (args[0]?.toLowerCase() === "git") args.shift();
          if (args.length === 0) throw new Error("Enter at least one Git argument.");
        } catch (error) {
          await dialog.update({ status: { type: "error", message: error.message } });
          return false;
        }

        await dialog.update({ loadingMessage: "Running Git…" });
        let result;
        let failure;
        try {
          result = await repository.getOperations().executeGit(args);
        } catch (error) {
          if (typeof error.exitCode !== "number") throw error;
          failure = error;
          result = { stdout: error.stdout, stderr: error.stderr, exitCode: error.exitCode };
        }
        if (!isCurrent()) return false;
        const content = [result.stdout, result.stderr].filter(Boolean).join("\n");
        await this.showOutput(
          repository,
          `run:${args.join(" ")}`,
          `git ${args.join(" ")}`,
          content || `Process exited with code ${result.exitCode}.`,
        );
        if (failure || result.exitCode !== 0) {
          await dialog.update({
            loadingMessage: null,
            status: { type: "error", message: `Git exited with code ${result.exitCode}.` },
          });
          return false;
        }
        return true;
      },
    });
  }

  errorMessage(error) {
    const detail = String(error?.stderr || error?.message || error || "Unknown Git error").trim();
    return error?.outcome === "unknown"
      ? `The write outcome is unknown. Refresh the repository before repeating it. ${detail}`
      : detail;
  }

  reportError(action, error) {
    lumine.notifications.addError(`Git ${action} failed`, {
      detail: this.errorMessage(error),
      persistent: true,
    });
    return false;
  }

  destroy() {
    this.destroyed = true;
    for (const scope of this.windowScopes?.values() ?? []) {
      scope.destroyed = true;
      scope.cancelReports();
      scope.lease.dispose();
      scope.modals.destroy();
    }
    this.windowScopes?.clear();
    this.cancelReports();
    this.commitRequest++;
    this.diffService = null;
    this.modals.destroy();
    this.outputs.destroy();
  }
};
