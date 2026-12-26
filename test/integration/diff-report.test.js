const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Git command visual diff snapshots", () => {
  let DiffReport;
  let report;
  let bridge;
  let patches;
  let views;
  let data;

  beforeEach((t) => {
    DiffReport = require("../../lib/diff-report");
    patches = [];
    views = [];
    data = {
      workingDirectory: __dirname,
      sections: [
        { id: "staged", title: "Staged Changes", rawPatch: "-old\n+index\n" },
        { id: "unstaged", title: "Unstaged Changes", rawPatch: "-index\n+worktree\n" },
      ],
    };
    bridge = {
      filterDiff: (rawPatch) => ({ filtered: rawPatch, removed: [] }),
      parseDiff: (rawPatch) => [{ rawPatch }],
      buildPatch: t.mock.fn((snapshot) => {
        const patch = { rawPatch: snapshot.rawPatch, dispose: t.mock.fn() };
        patches.push(patch);
        return patch;
      }),
      ChangesView: class {
        constructor(props) {
          this.props = props;
          this.diffView = props.initialDiffView;
          this.element = document.createElement("div");
          this.element.className = "git-panel-ChangesView";
          this.destroy = t.mock.fn();
          views.push(this);
          props.refPatchController.setter(this);
          this.update(props);
        }

        update(props) {
          this.props = props;
          this.element.textContent = props.multiFilePatch.rawPatch;
          return Promise.resolve();
        }

        getDiffView() {
          return this.diffView;
        }

        setDiffView(diffView) {
          this.diffView = diffView;
          this.props.onDiffViewChange(diffView);
          return Promise.resolve();
        }
      },
    };
  });

  afterEach(() => report?.destroy());

  it("refreshes only the latest algorithm and cancels work when the report closes", async () => {
    const key = "git.diffAlgorithm";
    const previous = lumine.config.get(key);
    const pending = [];
    data.reload = (signal) => {
      const { promise, resolve } = Promise.withResolvers();
      pending.push({ signal, resolve });
      return promise;
    };
    try {
      lumine.config.set(key, "auto");
      data.algorithm = "auto";
      report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
      await report.select("unstaged");
      await report.view.setDiffView("side-by-side");
      lumine.config.set(key, "myers");
      await Promise.resolve();
      lumine.config.set(key, "patience");
      await Promise.resolve();
      assert.equal(pending[0].signal.aborted, true);
      const latest = { ...data, algorithm: "patience" };
      pending[1].resolve(latest);
      await report.ready;
      pending[0].resolve({ ...data, algorithm: "myers" });
      await Promise.resolve();
      assert.equal(report.data, latest);
      assert.equal(report.selected, "unstaged");
      assert.equal(report.view.getDiffView(), "side-by-side");
      lumine.config.set(key, "histogram");
      await Promise.resolve();
      report.destroy();
      assert.equal(pending[2].signal.aborted, true);
      pending[2].resolve(data);
      await report.ready;
      assert.equal(report.data, null);
    } finally {
      lumine.config.set(key, previous);
    }
  });

  it("loads previews only on selection and cancels those that lose their view", async (t) => {
    const requests = [];
    const loadText = t.mock.fn(({ signal }) => {
      const { promise, resolve } = Promise.withResolvers();
      requests.push({ signal, resolve });
      return promise;
    });
    data.sections.push({ id: "untracked", title: "Untracked Files", loadText });
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    assert.equal(loadText.mock.callCount(), 0);

    const first = report.select("untracked");
    await Promise.resolve();
    assert.equal(loadText.mock.callCount(), 1);
    assert.ok(report.body.textContent.includes("Loading"));
    await report.select("staged");
    assert.equal(requests[0].signal.aborted, true);
    requests[0].resolve("obsolete");
    await first;
    assert.ok(report.body.textContent.includes("+index"));
    assert.ok(!report.body.textContent.includes("obsolete"));

    const second = report.select("untracked");
    await Promise.resolve();
    requests[1].resolve("current preview");
    await second;
    assert.equal(report.body.textContent, "current preview");
    await report.select("staged");
    await report.select("untracked");
    assert.equal(report.body.textContent, "current preview");
    assert.equal(loadText.mock.callCount(), 2);
  });

  it("keeps index and worktree snapshots separate for both layouts", async () => {
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    assert.equal(report.view.getDiffView(), "unified");
    for (const mode of ["unified", "side-by-side"]) {
      await report.view.setDiffView(mode);
      await report.select("staged");
      assert.equal(report.view.props.multiFilePatch.rawPatch, "-old\n+index\n");
      await report.select("unstaged");
      assert.equal(report.view.props.multiFilePatch.rawPatch, "-index\n+worktree\n");
      assert.equal(report.view.getDiffView(), mode);
      assert.equal(report.tabs.querySelector(".selected").textContent, "Unstaged Changes");
      assert.equal(report.view.props.readOnly, true);
    }
    assert.equal(patches.length, 2);
    assert.equal(views.length, 1);
  });

  it("hands structured files to the diff provider without reparsing their display patch", (t) => {
    const files = [
      { oldPath: "example.txt", newPath: "example.txt", status: "modified", hunks: [] },
    ];
    data.sections[0].files = files;
    data.sections[0].rawPatch = "An opaque display string rather than parseable Git output";
    const parse = t.mock.method(bridge, "parseDiff", () => {
      throw new Error("Must not reparse structured files");
    });
    const filter = t.mock.method(bridge, "filterDiff", () => {
      throw new Error("Must not filter structured files");
    });
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    assert.equal(bridge.buildPatch.mock.calls.at(-1).arguments[0].files, files);
    assert.equal(parse.mock.callCount(), 0);
    assert.equal(filter.mock.callCount(), 0);
  });

  it("preserves the selected snapshot and layout when refreshing a report", async () => {
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    await report.view.setDiffView("side-by-side");
    await report.select("unstaged");
    const obsolete = [...patches];
    const previousView = report.view;
    await report.update({
      data: { ...data, sections: data.sections.map((section) => ({ ...section })) },
    });
    assert.equal(report.selected, "unstaged");
    assert.equal(report.view.getDiffView(), "side-by-side");
    assert.equal(report.view, previousView);
    assert.equal(previousView.destroy.mock.callCount(), 0);
    for (const patch of obsolete) assert.equal(patch.dispose.mock.callCount(), 1);
  });

  it("keeps snapshot buttons stable so selecting a tab preserves keyboard focus", async () => {
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    globalThis.attachToDOM(report.element);
    const button = report.tabs.children[1];
    button.focus();
    await report.select("unstaged");
    assert.equal(report.tabs.children[1], button);
    assert.equal(document.activeElement, button);
    assert.equal(button.classList.contains("selected"), true);
  });

  it("releases provider-owned state on service loss and recreates it on return", async () => {
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    await report.view.setDiffView("side-by-side");
    const previousView = report.view;
    const previousPatch = patches[0];
    await report.update({ diffService: null });
    assert.equal(previousView.destroy.mock.callCount(), 1);
    assert.equal(previousPatch.dispose.mock.callCount(), 1);
    assert.equal(report.view, null);
    assert.ok(report.body.textContent.includes("Git Panel diff service is inactive"));
    assert.ok(report.body.textContent.includes("+index"));
    await report.update({ diffService: bridge });
    assert.equal(report.view.getDiffView(), "side-by-side");
    assert.notEqual(report.view.props.multiFilePatch, previousPatch);
  });

  it("replaces the diff service while retaining the chosen snapshot and layout", async (t) => {
    const activate = t.mock.method(lumine.packages, "activatePackage", () => {});
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    await report.select("unstaged");
    await report.view.setDiffView("side-by-side");
    const previousView = report.view;
    const previousPatches = [...patches];
    const replacementPatch = {
      rawPatch: "replacement provider",
      dispose: t.mock.fn(),
    };
    const replacement = {
      ...bridge,
      buildPatch: t.mock.fn(
        ((value) => () => {
          return value;
        })(replacementPatch),
      ),
    };
    await report.update({ diffService: replacement });
    assert.equal(previousView.destroy.mock.callCount(), 1);
    for (const patch of previousPatches) assert.equal(patch.dispose.mock.callCount(), 1);
    assert.equal(report.selected, "unstaged");
    assert.equal(report.view.getDiffView(), "side-by-side");
    assert.equal(report.view.props.multiFilePatch, replacementPatch);
    assert.equal(replacement.buildPatch.mock.calls.at(-1).arguments[0], data.sections[1]);
    assert.equal(activate.mock.callCount(), 0);
  });

  it("displays the reason for an older provider without activating another package", (t) => {
    const activate = t.mock.method(lumine.packages, "activatePackage", () => {});
    report = new DiffReport({ data, diffService: {}, title: "Git Diff" });
    assert.ok(report.body.textContent.includes("does not provide this view"));
    assert.ok(report.body.textContent.includes("+index"));
    assert.equal(activate.mock.callCount(), 0);
  });

  it("keeps an untracked text preview and restores the comparison layout afterwards", async () => {
    data.sections.push({
      id: "untracked",
      title: "Untracked Files",
      text: "new.txt\n\nnew contents",
    });
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    await report.view.setDiffView("side-by-side");
    await report.select("untracked");
    assert.ok(report.body.textContent.includes("new contents"));
    assert.equal(report.view, null);
    await report.select("staged");
    assert.equal(report.view.getDiffView(), "side-by-side");
  });

  it("releases every source snapshot once on repeated destruction", async () => {
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    await report.select("unstaged");
    const currentView = report.view;
    report.destroy();
    report.destroy();
    assert.equal(currentView.destroy.mock.callCount(), 1);
    for (const patch of patches) assert.equal(patch.dispose.mock.callCount(), 1);
  });
});

describe("Git command asynchronous diff reports", () => {
  let controller;
  let repository;
  let resolveFirst;

  beforeEach((t) => {
    const Controller = require("../../lib/controller");
    controller = Object.create(Controller.prototype);
    controller.reportRequests = new Map();
    controller.commitRequest = 0;
    controller.outputs = {
      show: t.mock.fn(async () => {}),
      destroy: () => {},
    };
    controller.modals = { destroy: () => {} };
    repository = {
      getWorkingDirectory: () => __dirname,
    };
  });

  it("ignores an older result after a newer request for the same pane", async (t) => {
    const first = new Promise((resolve) => (resolveFirst = resolve));
    const newer = {
      sections: [],
      workingDirectory: __dirname,
    };
    t.mock.method(
      controller,
      "diffData",
      (
        (values) => () =>
          values.shift()
      )([first, Promise.resolve(newer)]),
    );
    const pending = controller.showDiff(repository, "diff", "Git Diff");
    await controller.showDiff(repository, "diff", "Git Diff");
    assert.equal(controller.diffData.mock.calls.at(0).arguments[2].signal.aborted, true);
    resolveFirst({ sections: [], workingDirectory: "obsolete" });
    await pending;
    assert.equal(controller.outputs.show.mock.callCount(), 1);
    assert.equal(controller.outputs.show.mock.calls.at(-1).arguments[1].diffData, newer);
  });

  for (const [action, read, field] of [
    ["logCurrentFile", "getCommits", "commits"],
    ["blameCurrentFile", "getBlame", "lines"],
  ]) {
    it(`abandons ${action} before formatting after its source is retired`, async (t) => {
      const editor = lumine.workspace.buildTextEditor();
      const file = require("node:path").join(lumine.getConfigDirPath(), "report.txt");
      const pending = Promise.withResolvers();
      const mockResult = [];
      const access = t.mock.fn(() => mockResult);
      repository.posixRelativePath = () => "report.txt";
      repository[read] = t.mock.fn(
        ((value) => () => {
          return value;
        })(pending.promise),
      );
      const getForPathResult = repository;
      t.mock.method(lumine.repositories, "getForPath", () => getForPathResult);
      try {
        editor.getBuffer().setPath(file);
        const request = controller[action]({ context: { editor, path: file, repository } });
        const signal = repository[read].mock.calls.at(0).arguments.at(-1).signal;
        if (action === "logCurrentFile") editor.destroy();
        else {
          editor.getBuffer().setPath(file + ".moved");
          editor.getBuffer().setPath(file);
        }
        assert.equal(signal.aborted, true);
        pending.resolve(Object.defineProperty({}, field, { get: access }));
        await request;
        assert.equal(access.mock.callCount(), 0);
        assert.equal(controller.outputs.show.mock.callCount(), 0);
        assert.equal(controller.reportRequests.size, 0);
      } finally {
        editor.destroy();
      }
    });
  }

  it("ignores a pending diff read after controller destruction", async (t) => {
    const diffDataResult = new Promise((resolve) => (resolveFirst = resolve));
    t.mock.method(controller, "diffData", () => diffDataResult);
    const pending = controller.showDiff(repository, "diff", "Git Diff");
    controller.destroy();
    resolveFirst({
      sections: [],
      workingDirectory: __dirname,
    });
    await pending;
    assert.equal(controller.outputs.show.mock.callCount(), 0);
  });

  it("does not replace a newer input workflow with a delayed commit preview", async (t) => {
    controller.modals.inputRevision = 0;
    controller.modals.showInput = t.mock.fn();
    controller.getRepository = () => repository;
    controller.isProtected = () => Promise.resolve(false);
    const diffDataResult2 = new Promise((resolve) => (resolveFirst = resolve));
    t.mock.method(controller, "diffData", () => diffDataResult2);
    const pending = controller.commitDialog({});
    await Promise.resolve();
    controller.modals.inputRevision++;
    resolveFirst({
      sections: [],
      workingDirectory: __dirname,
    });
    await pending;
    assert.equal(controller.modals.showInput.mock.callCount(), 0);
  });
});
