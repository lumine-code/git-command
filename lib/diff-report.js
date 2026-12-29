// Each tab owns an independent patch: the same path may have different index
// and worktree contents. Never combine these snapshots by filename.
module.exports = class DiffReport {
  constructor({ data, diffService, title, copyState, onRefresh }) {
    this.onRefresh = onRefresh;
    this.element = document.createElement("div");
    this.element.className = "git-command-diff-report";
    this.tabs = document.createElement("div");
    this.tabs.className = "git-command-diff-tabs btn-group native-key-bindings";
    this.tabs.setAttribute("aria-label", "Changes to compare");
    this.tabs.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    this.buttons = new Map();
    this.body = document.createElement("div");
    this.body.className = "git-command-diff-body";
    this.element.append(this.tabs, this.body);
    this.selected = copyState?.selected || "staged";
    this.diffView = copyState?.diffView || "unified";
    this.presentationState = copyState?.presentationState;
    this.presentationSection = copyState?.presentationSection ?? copyState?.selected;
    this.pendingCopySnapshot = copyState?.copySnapshot;
    this.initialized = Boolean(copyState);
    this.title = title;
    try {
      this.ready = this.update({ data, diffService, title });
      this.algorithmSubscription = lumine.config.onDidChange("git.diffAlgorithm", () =>
        this.refresh(),
      );
      // An initial read may have started before the settings change.
      if (data.reload && data.algorithm !== lumine.config.get("git.diffAlgorithm")) this.refresh();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  refresh() {
    this.refreshRequest?.abort();
    const data = this.data;
    if (!data?.reload || data.algorithm === lumine.config.get("git.diffAlgorithm")) return;
    const request = new AbortController();
    this.refreshRequest = request;
    this.ready = Promise.resolve()
      .then(async () => {
        if (request.signal.aborted) return;
        const next = await data.reload(request.signal);
        if (!next || request.signal.aborted || this.data !== data) return;
        this.refreshRequest = null;
        this.onRefresh?.(next);
        await this.update({ data: next });
      })
      .catch((error) => {
        if (!request.signal.aborted && !this.destroyed && error.name !== "AbortError") {
          lumine.notifications.addError("Unable to refresh Git diff", { detail: error.message });
        }
      })
      .finally(() => {
        if (this.refreshRequest === request) this.refreshRequest = null;
      });
  }

  update({ data = this.data, diffService = this.diffService, title = this.title }) {
    if (this.destroyed) return Promise.resolve();
    const hadFocus = this.element.contains(this.element.ownerDocument.activeElement);
    const changed = data !== this.data || diffService !== this.diffService;
    this.title = title;
    if (changed) {
      if (data !== this.data) {
        this.refreshRequest?.abort();
        this.cancelPreview();
        this.loadedPreview = null;
      }
      if (diffService !== this.diffService) this.clearView();
      this.disposePatches();
      this.data = data;
      this.diffService = diffService;
      this.sections = data.sections;
      if (!this.sections.some(({ id }) => id === this.selected)) {
        this.selected = this.sections[0]?.id;
      }
      // Start on actual changes, while keeping empty snapshots available.
      if (!this.initialized) {
        this.selected =
          this.sections.find(
            ({ files, rawPatch, loadText }) => files?.length || rawPatch?.trim() || loadText,
          )?.id || this.selected;
        this.initialized = true;
      }
    }
    return this.renderSelection(hadFocus);
  }

  renderTabs() {
    this.tabs.hidden = this.sections.length < 2;
    const currentIds = new Set(this.sections.map(({ id }) => id));
    for (const [id, button] of this.buttons) {
      if (currentIds.has(id)) continue;
      button.remove();
      this.buttons.delete(id);
    }
    for (const [index, section] of this.sections.entries()) {
      let button = this.buttons.get(section.id);
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.addEventListener("click", () => this.select(section.id));
        this.buttons.set(section.id, button);
      }
      button.className = `btn btn-sm${this.selected === section.id ? " selected" : ""}`;
      button.textContent = section.title;
      button.setAttribute("aria-pressed", String(this.selected === section.id));
      if (this.tabs.children[index] !== button) {
        this.tabs.insertBefore(button, this.tabs.children[index] || null);
      }
    }
  }

  select(id) {
    if (this.destroyed || !this.sections.some((section) => section.id === id)) {
      return Promise.resolve();
    }
    this.selected = id;
    return this.renderSelection(this.element.contains(this.element.ownerDocument.activeElement));
  }

  renderSelection(hadFocus) {
    this.renderTabs();
    const updated = this.showSelected();
    // A replacement can synchronously remove the focused preview and leave
    // focus on body. Keep it with the reader only if nobody took it meanwhile.
    const document = this.element.ownerDocument;
    if (hadFocus && this.element.isConnected && document.activeElement === document.body)
      this.focus();
    return updated;
  }

  captureCopyState() {
    return {
      selected: this.selected,
      diffView: this.view?.getDiffView() || this.diffView,
      presentationState: this.view?.capturePresentationState?.() ?? this.presentationState,
      presentationSection: this.view ? this.selected : this.presentationSection,
      copySnapshot: this.view?.captureCopySnapshot?.(),
    };
  }

  focus() {
    if (this.view?.focus) this.view.focus();
    else if (this.textPort) this.textPort.element.focus({ preventScroll: true });
    else this.buttons.get(this.selected)?.focus();
  }

  showText(section, text, notice) {
    // Refreshing a service or selecting the active tab must not discard
    // the user's text selection or the current scroll position.
    const port = this.textPort;
    if (port?.section === section && port.notice === notice && port.text === text)
      return port.element;
    this.clearText();
    this.clearView();
    const fragment = this.body.ownerDocument.createDocumentFragment();
    if (notice) {
      const message = this.body.ownerDocument.createElement("p");
      message.className = "git-command-diff-unavailable text-subtle";
      message.textContent = notice;
      fragment.append(message);
    }
    const element = this.body.ownerDocument.createElement("pre");
    element.tabIndex = 0;
    element.textContent = text;
    fragment.append(element);
    this.body.replaceChildren(fragment);
    const navigation = lumine.scrollbars.bindNavigation(element, { wheel: true });
    this.textPort = { section, text, notice, element, navigation };
    return element;
  }

  clearText() {
    this.textPort?.navigation.dispose();
    this.textPort = null;
  }

  showSelected() {
    if (this.destroyed) return Promise.resolve();
    const section = this.sections.find(({ id }) => id === this.selected);
    if (!section) {
      this.cancelPreview();
      this.clearText();
      this.clearView();
      this.body.replaceChildren();
      return Promise.resolve();
    }
    if (section.loadText) return this.showPreview(section);
    this.cancelPreview();
    if (section.text !== undefined || !this.diffService?.ChangesView) {
      let notice;
      if (section.text === undefined) {
        notice = this.diffService
          ? "Visual diff is unavailable because the Git Panel diff service does not provide this view."
          : "Visual diff is unavailable because the Git Panel diff service is inactive.";
      }
      this.showText(section, (section.text ?? section.rawPatch.trim()) || "No changes.", notice);
      return Promise.resolve();
    }

    let patch = this.patches?.get(section.id);
    if (!patch) {
      patch = this.pendingCopySnapshot?.isAvailable()
        ? this.pendingCopySnapshot.takePatch()
        : this.diffService.buildPatch(section, { preserveOriginal: true });
      this.pendingCopySnapshot?.dispose();
      this.pendingCopySnapshot = null;
      this.patches ||= new Map();
      this.patches.set(section.id, patch);
    }
    const props = {
      title: `${this.title} — ${section.title}`,
      multiFilePatch: patch,
      readOnly: true,
      initialDiffView: this.diffView,
      presentationState:
        this.presentationSection === section.id ? this.presentationState : undefined,
      onDiffViewChange: (diffView) => (this.diffView = diffView),
      workspace: lumine.workspace,
      commands: lumine.commands,
      config: lumine.config,
      keymaps: lumine.keymaps,
      tooltips: lumine.tooltips,
      repository: { getWorkingDirectoryPath: () => this.data.workingDirectory },
      surface: () => {},
      refPatchController: { setter: (controller) => (this.patchController = controller) },
    };
    this.renderedSection = section.id;
    if (this.view) return this.view.update(props);
    this.view = new this.diffService.ChangesView(props);
    this.clearText();
    this.body.replaceChildren(this.view.element);
    return Promise.resolve();
  }

  showPreview(section) {
    if (this.previewRequest?.section === section) return this.previewRequest.promise;
    this.cancelPreview();
    if (this.loadedPreview?.section === section) {
      this.showText(section, this.loadedPreview.text);
      return Promise.resolve();
    }

    const pre = this.showText(section, "Loading untracked previews…");
    const request = { section, controller: new AbortController() };
    this.previewRequest = request;
    request.promise = Promise.resolve()
      .then(() => {
        request.controller.signal.throwIfAborted();
        return section.loadText({ signal: request.controller.signal });
      })
      .then((text) => {
        if (this.previewRequest !== request) return;
        this.loadedPreview = { section, text };
        this.textPort.text = text;
        pre.textContent = text;
      })
      .catch(() => {
        if (this.previewRequest !== request) return;
        this.textPort.text = "Unable to load untracked previews.";
        pre.textContent = this.textPort.text;
      })
      .finally(() => {
        if (this.previewRequest === request) this.previewRequest = null;
      });
    return request.promise;
  }

  cancelPreview() {
    this.previewRequest?.controller.abort();
    this.previewRequest = null;
  }

  clearView() {
    if (!this.view) return;
    const view = this.view;
    this.diffView = view.getDiffView() || this.diffView;
    this.presentationState = view.capturePresentationState?.();
    this.presentationSection = this.renderedSection;
    this.view = null;
    view.element.remove();
    view.destroy();
  }

  clearPatch() {
    this.clearView();
    this.disposePatches();
  }

  disposePatches() {
    for (const patch of this.patches?.values() || []) patch.dispose();
    this.patches = null;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.algorithmSubscription?.dispose();
    this.refreshRequest?.abort();
    this.onRefresh = null;
    this.cancelPreview();
    this.loadedPreview = null;
    this.clearText();
    this.clearPatch();
    this.pendingCopySnapshot?.dispose();
    this.pendingCopySnapshot = null;
    this.diffService = null;
    this.data = null;
    this.sections = [];
    this.patchController = null;
    this.buttons.clear();
    this.tabs.replaceChildren();
    this.body.replaceChildren();
    this.element.remove();
  }
};
