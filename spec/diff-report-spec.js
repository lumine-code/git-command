describe("Git command visual diff snapshots", () => {
  let DiffReport;
  let report;
  let bridge;
  let patches;
  let views;
  let data;

  beforeEach(() => {
    DiffReport = require("../lib/diff-report");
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
      buildPatch: jasmine.createSpy("buildPatch").and.callFake((snapshot) => {
        const patch = { rawPatch: snapshot.rawPatch, dispose: jasmine.createSpy("dispose patch") };
        patches.push(patch);
        return patch;
      }),
      ChangesView: class {
        constructor(props) {
          this.props = props;
          this.diffView = props.initialDiffView;
          this.element = document.createElement("div");
          this.element.className = "git-panel-ChangesView";
          this.destroy = jasmine.createSpy("destroy view");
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
      expect(pending[0].signal.aborted).toBeTrue();
      const latest = { ...data, algorithm: "patience" };
      pending[1].resolve(latest);
      await report.ready;
      pending[0].resolve({ ...data, algorithm: "myers" });
      await Promise.resolve();
      expect(report.data).toBe(latest);
      expect(report.selected).toBe("unstaged");
      expect(report.view.getDiffView()).toBe("side-by-side");
      lumine.config.set(key, "histogram");
      await Promise.resolve();
      report.destroy();
      expect(pending[2].signal.aborted).toBeTrue();
      pending[2].resolve(data);
      await report.ready;
      expect(report.data).toBeNull();
    } finally {
      lumine.config.set(key, previous);
    }
  });

  it("loads previews only on selection and cancels those that lose their view", async () => {
    const requests = [];
    const loadText = jasmine.createSpy("load preview").and.callFake(({ signal }) => {
      const { promise, resolve } = Promise.withResolvers();
      requests.push({ signal, resolve });
      return promise;
    });
    data.sections.push({ id: "untracked", title: "Untracked Files", loadText });
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    expect(loadText).not.toHaveBeenCalled();

    const first = report.select("untracked");
    await Promise.resolve();
    expect(loadText).toHaveBeenCalledTimes(1);
    expect(report.body.textContent).toContain("Loading");
    await report.select("staged");
    expect(requests[0].signal.aborted).toBeTrue();
    requests[0].resolve("obsolete");
    await first;
    expect(report.body.textContent).toContain("+index");
    expect(report.body.textContent).not.toContain("obsolete");

    const second = report.select("untracked");
    await Promise.resolve();
    requests[1].resolve("current preview");
    await second;
    expect(report.body.textContent).toBe("current preview");
    await report.select("staged");
    await report.select("untracked");
    expect(report.body.textContent).toBe("current preview");
    expect(loadText).toHaveBeenCalledTimes(2);
  });

  it("keeps index and worktree snapshots separate for both layouts", async () => {
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    expect(report.view.getDiffView()).toBe("unified");
    for (const mode of ["unified", "side-by-side"]) {
      await report.view.setDiffView(mode);
      await report.select("staged");
      expect(report.view.props.multiFilePatch.rawPatch).toBe("-old\n+index\n");
      await report.select("unstaged");
      expect(report.view.props.multiFilePatch.rawPatch).toBe("-index\n+worktree\n");
      expect(report.view.getDiffView()).toBe(mode);
      expect(report.tabs.querySelector(".selected").textContent).toBe("Unstaged Changes");
      expect(report.view.props.readOnly).toBe(true);
    }
    expect(patches.length).toBe(2);
    expect(views.length).toBe(1);
  });

  it("hands structured files to the diff provider without reparsing their display patch", () => {
    const files = [
      { oldPath: "example.txt", newPath: "example.txt", status: "modified", hunks: [] },
    ];
    data.sections[0].files = files;
    data.sections[0].rawPatch = "An opaque display string rather than parseable Git output";
    const parse = spyOn(bridge, "parseDiff").and.throwError("Must not reparse structured files");
    const filter = spyOn(bridge, "filterDiff").and.throwError("Must not filter structured files");
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    expect(bridge.buildPatch.calls.mostRecent().args[0].files).toBe(files);
    expect(parse).not.toHaveBeenCalled();
    expect(filter).not.toHaveBeenCalled();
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
    expect(report.selected).toBe("unstaged");
    expect(report.view.getDiffView()).toBe("side-by-side");
    expect(report.view).toBe(previousView);
    expect(previousView.destroy).not.toHaveBeenCalled();
    for (const patch of obsolete) expect(patch.dispose).toHaveBeenCalledTimes(1);
  });

  it("keeps snapshot buttons stable so selecting a tab preserves keyboard focus", async () => {
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    jasmine.attachToDOM(report.element);
    const button = report.tabs.children[1];
    button.focus();
    await report.select("unstaged");
    expect(report.tabs.children[1]).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button.classList.contains("selected")).toBe(true);
  });

  it("releases provider-owned state on service loss and recreates it on return", async () => {
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    await report.view.setDiffView("side-by-side");
    const previousView = report.view;
    const previousPatch = patches[0];
    await report.update({ diffService: null });
    expect(previousView.destroy).toHaveBeenCalledTimes(1);
    expect(previousPatch.dispose).toHaveBeenCalledTimes(1);
    expect(report.view).toBeNull();
    expect(report.body.textContent).toContain("Git Panel diff service is inactive");
    expect(report.body.textContent).toContain("+index");
    await report.update({ diffService: bridge });
    expect(report.view.getDiffView()).toBe("side-by-side");
    expect(report.view.props.multiFilePatch).not.toBe(previousPatch);
  });

  it("replaces the diff service while retaining the chosen snapshot and layout", async () => {
    const activate = spyOn(lumine.packages, "activatePackage");
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    await report.select("unstaged");
    await report.view.setDiffView("side-by-side");
    const previousView = report.view;
    const previousPatches = [...patches];
    const replacementPatch = {
      rawPatch: "replacement provider",
      dispose: jasmine.createSpy("dispose replacement"),
    };
    const replacement = {
      ...bridge,
      buildPatch: jasmine.createSpy("replacement patch").and.returnValue(replacementPatch),
    };
    await report.update({ diffService: replacement });
    expect(previousView.destroy).toHaveBeenCalledTimes(1);
    for (const patch of previousPatches) expect(patch.dispose).toHaveBeenCalledTimes(1);
    expect(report.selected).toBe("unstaged");
    expect(report.view.getDiffView()).toBe("side-by-side");
    expect(report.view.props.multiFilePatch).toBe(replacementPatch);
    expect(replacement.buildPatch.calls.mostRecent().args[0]).toBe(data.sections[1]);
    expect(activate).not.toHaveBeenCalled();
  });

  it("displays the reason for an older provider without activating another package", () => {
    const activate = spyOn(lumine.packages, "activatePackage");
    report = new DiffReport({ data, diffService: {}, title: "Git Diff" });
    expect(report.body.textContent).toContain("does not provide this view");
    expect(report.body.textContent).toContain("+index");
    expect(activate).not.toHaveBeenCalled();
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
    expect(report.body.textContent).toContain("new contents");
    expect(report.view).toBeNull();
    await report.select("staged");
    expect(report.view.getDiffView()).toBe("side-by-side");
  });

  it("releases every source snapshot once on repeated destruction", async () => {
    report = new DiffReport({ data, diffService: bridge, title: "Git Diff" });
    await report.select("unstaged");
    const currentView = report.view;
    report.destroy();
    report.destroy();
    expect(currentView.destroy).toHaveBeenCalledTimes(1);
    for (const patch of patches) expect(patch.dispose).toHaveBeenCalledTimes(1);
  });
});

describe("Git command asynchronous diff reports", () => {
  let controller;
  let repository;
  let resolveFirst;

  beforeEach(() => {
    const Controller = require("../lib/controller");
    controller = Object.create(Controller.prototype);
    controller.reportRequests = new Map();
    controller.commitRequest = 0;
    controller.outputs = {
      show: jasmine.createSpy("show output").and.resolveTo(),
      destroy: () => {},
    };
    controller.modals = { destroy: () => {} };
    repository = { getWorkingDirectory: () => __dirname };
  });

  it("ignores an older result after a newer request for the same pane", async () => {
    const first = new Promise((resolve) => (resolveFirst = resolve));
    const newer = { sections: [], workingDirectory: __dirname };
    spyOn(controller, "diffData").and.returnValues(first, Promise.resolve(newer));
    const pending = controller.showDiff(repository, "diff", "Git Diff");
    await controller.showDiff(repository, "diff", "Git Diff");
    expect(controller.diffData.calls.first().args[2].signal.aborted).toBeTrue();
    resolveFirst({ sections: [], workingDirectory: "obsolete" });
    await pending;
    expect(controller.outputs.show).toHaveBeenCalledTimes(1);
    expect(controller.outputs.show.calls.mostRecent().args[1].diffData).toBe(newer);
  });

  for (const [action, read, field] of [
    ["logCurrentFile", "getCommits", "commits"],
    ["blameCurrentFile", "getBlame", "lines"],
  ]) {
    it(`abandons ${action} before formatting after its source is retired`, async () => {
      const editor = lumine.workspace.buildTextEditor();
      const file = require("node:path").join(lumine.getConfigDirPath(), "report.txt");
      const pending = Promise.withResolvers();
      const access = jasmine.createSpy("format report").and.returnValue([]);
      repository.posixRelativePath = () => "report.txt";
      repository[read] = jasmine.createSpy(read).and.returnValue(pending.promise);
      spyOn(lumine.repositories, "getForPath").and.returnValue(repository);
      try {
        editor.getBuffer().setPath(file);
        const request = controller[action]({ context: { editor, path: file, repository } });
        const signal = repository[read].calls.first().args.at(-1).signal;
        if (action === "logCurrentFile") editor.destroy();
        else {
          editor.getBuffer().setPath(file + ".moved");
          editor.getBuffer().setPath(file);
        }
        expect(signal.aborted).toBeTrue();
        pending.resolve(Object.defineProperty({}, field, { get: access }));
        await request;
        expect(access).not.toHaveBeenCalled();
        expect(controller.outputs.show).not.toHaveBeenCalled();
        expect(controller.reportRequests.size).toBe(0);
      } finally {
        editor.destroy();
      }
    });
  }

  it("ignores a pending diff read after controller destruction", async () => {
    spyOn(controller, "diffData").and.returnValue(
      new Promise((resolve) => (resolveFirst = resolve)),
    );
    const pending = controller.showDiff(repository, "diff", "Git Diff");
    controller.destroy();
    resolveFirst({ sections: [], workingDirectory: __dirname });
    await pending;
    expect(controller.outputs.show).not.toHaveBeenCalled();
  });

  it("does not replace a newer input workflow with a delayed commit preview", async () => {
    controller.modals.inputRevision = 0;
    controller.modals.showInput = jasmine.createSpy("show commit dialog");
    controller.getRepository = () => repository;
    controller.isProtected = () => Promise.resolve(false);
    spyOn(controller, "diffData").and.returnValue(
      new Promise((resolve) => (resolveFirst = resolve)),
    );
    const pending = controller.commitDialog({});
    await Promise.resolve();
    controller.modals.inputRevision++;
    resolveFirst({ sections: [], workingDirectory: __dirname });
    await pending;
    expect(controller.modals.showInput).not.toHaveBeenCalled();
  });
});
