const { Emitter } = require("lumine");
const DiffReport = require("./diff-report");

class OutputView {
  constructor({ uri, title, subtitle, content, diffData, diffService, copyState }) {
    this.uri = uri;
    this.title = title;
    this.subtitle = subtitle;
    this.emitter = new Emitter();
    this.revision = 0;
    this.initialCopyState = copyState;

    this.element = document.createElement("section");
    this.element.className = "git-command-output native-key-bindings";
    this.element.tabIndex = -1;
    this.element.addEventListener("focus", () => this.focus());
    this.element.addEventListener("focusin", (event) => {
      if (event.target !== this.element) this.lastFocus = event.target;
    });

    // Keep the focusable section and native text selection inside a neutral
    // host. Chromium can then reuse the line layout of a long text report.
    this.paneElement = document.createElement("div");
    this.paneElement.className = "git-command-output-host";
    this.paneElement.append(this.element);
    this.paneElement.focus = () => this.focus();

    this.header = document.createElement("header");
    this.heading = document.createElement("strong");
    this.copyButton = document.createElement("button");
    this.copyButton.classList.add("btn", "btn-sm", "icon", lumine.icons.classNameFor("clippy"));
    this.copyButton.textContent = "Copy";
    this.copyButton.addEventListener("click", () => {
      if (!this.destroyed && !this.diffReport && !this.isInactive())
        lumine.clipboard.write(this.copyText);
    });
    this.header.append(this.heading, this.copyButton);

    this.pre = document.createElement("pre");
    this.pre.tabIndex = 0;
    // Native editor focus clears the old DOM selection. Remember its
    // direction without copying a potentially very large report.
    this.pre.addEventListener("blur", () => {
      const selected = this.pre.ownerDocument.getSelection();
      this.selection =
        selected &&
        this.pre.contains(selected.anchorNode) &&
        this.pre.contains(selected.focusNode) &&
        !selected.getRangeAt(0).collapsed
          ? [selected.anchorNode, selected.anchorOffset, selected.focusNode, selected.focusOffset]
          : null;
    });
    this.update({ title, subtitle, content, diffData, diffService });
  }

  update({ title, subtitle, content, diffData, diffService }) {
    if (this.destroyed) return Promise.resolve();
    const changingMode = Boolean(diffData) !== Boolean(this.diffReport);
    const document = this.element.ownerDocument;
    const transferFocus = changingMode && this.element.contains(document.activeElement);
    if (changingMode) this.lastFocus = null;
    // The diff service owns native editors with their own visibility lifecycle.
    this.paneElement.toggleAttribute("data-retain-pane-layout", !diffData);
    const titleChanged = title !== this.title || subtitle !== this.subtitle;
    this.title = title;
    this.subtitle = subtitle;
    if (titleChanged || this.copyText === undefined) {
      this.heading.textContent = this.getLongTitle();
      this.element.setAttribute("aria-label", this.getLongTitle());
    }
    const copyText = diffData ? "" : String(content || "");
    if (this.diffData !== diffData || this.copyText !== copyText) this.revision++;
    this.diffData = diffData;
    this.diffService = diffService;
    if (this.copyText !== copyText) {
      this.navigation?.interrupt();
      this.selection = null;
      this.copyText = copyText;
      this.pre.textContent = copyText;
    }
    let updated;
    if (diffData) {
      // Lumine's block-code styles override the browser's hidden attribute.
      // Keep text-report chrome out of the flex layout while displaying a diff.
      this.navigation?.dispose();
      this.navigation = null;
      this.header.remove();
      this.pre.remove();
      if (this.diffReport) {
        updated = this.diffReport.update({ data: diffData, diffService, title });
      } else {
        this.diffReport = new DiffReport({
          data: diffData,
          diffService,
          title,
          copyState: this.initialCopyState,
          onRefresh: (data) => {
            this.diffData = data;
            this.revision++;
          },
        });
        this.initialCopyState = null;
        this.element.append(this.diffReport.element);
      }
    } else {
      this.diffReport?.destroy();
      this.diffReport = null;
      if (this.pre.parentNode !== this.element) {
        this.element.append(this.header, this.pre);
        this.navigation = lumine.scrollbars.bindNavigation(this.pre, { wheel: true });
      }
    }
    if (transferFocus && document.activeElement === document.body && this.element.isConnected)
      this.focus();
    if (titleChanged) this.emitter.emit("did-change-title");
    return updated;
  }

  setDiffService(diffService) {
    if (this.diffService !== diffService) this.revision++;
    this.diffService = diffService;
    return this.diffReport?.update({ diffService });
  }

  canCopy() {
    return false;
  }

  getSingletonKey() {
    return this.getURI();
  }

  isInactive() {
    // A hidden report can change between the two pane hiding strategies.
    return (
      this.paneElement.hasAttribute("data-pane-layout-inactive") ||
      this.paneElement.style.display === "none"
    );
  }

  focus() {
    if (this.destroyed || this.isInactive()) return;
    const saved = this.selection;
    this.selection = null;
    if (this.lastFocus?.isConnected && this.element.contains(this.lastFocus))
      this.lastFocus.focus({ preventScroll: true });
    else if (this.diffReport) this.diffReport.focus();
    else this.pre.focus({ preventScroll: true });
    if (!saved) return;
    const selection = this.pre.ownerDocument.getSelection();
    if (
      selection &&
      (!selection.rangeCount || selection.getRangeAt(0).collapsed) &&
      this.pre.ownerDocument.activeElement === this.pre &&
      this.pre.contains(saved[0]) &&
      this.pre.contains(saved[2])
    )
      selection.setBaseAndExtent(...saved);
  }

  getPaneItemRevision() {
    return this.revision;
  }

  isDestroyed() {
    return this.destroyed === true;
  }

  getElement() {
    return this.paneElement;
  }

  getURI() {
    return this.uri;
  }

  getTitle() {
    return this.title;
  }

  getLongTitle() {
    return this.subtitle ? `${this.title} — ${this.subtitle}` : this.title;
  }

  getIconName() {
    return "terminal";
  }

  // Deliberately no serialize(): command output can contain arbitrary,
  // sensitive, and very large stdout. It is a session-only snapshot and must
  // not be copied into the persisted window state.

  onDidChangeTitle(callback) {
    return this.emitter.on("did-change-title", callback);
  }

  onDidDestroy(callback) {
    return this.emitter.on("did-destroy", callback);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.navigation?.dispose();
    this.navigation = null;
    this.lastFocus = null;
    this.selection = null;
    this.diffReport?.destroy();
    this.diffReport = null;
    this.diffData = null;
    this.copyText = "";
    this.pre.textContent = "";
    this.paneElement.remove();
    this.element.remove();
    this.emitter.emit("did-destroy");
    this.emitter.dispose();
  }
}

class OutputManager {
  constructor({ diffService = null } = {}) {
    this.diffService = diffService;
    this.views = new Map();
    this.allViews = new Set();
    this.pending = new Map();
    this.opener = lumine.workspace.addOpener((uri) => this.open(uri));
  }

  open(uri) {
    if (this.destroyed) return undefined;
    if (!String(uri).startsWith("git-command://output/")) return undefined;
    const existing = this.views.get(uri);
    if (existing) return existing;
    const props = this.pending.get(uri);
    if (!props) return undefined;

    const view = this.createView({ uri, ...props, diffService: this.diffService });
    this.views.set(uri, view);
    return view;
  }

  createView(props) {
    if (this.destroyed) throw new Error("The command output provider is unavailable.");
    const view = new OutputView(props);
    this.allViews.add(view);
    view.onDidDestroy(() => {
      this.allViews.delete(view);
      if (this.views.get(view.uri) === view) this.views.delete(view.uri);
    });
    return view;
  }

  async show(key, props, { window } = {}) {
    if (window) key = `${window.persistentId}:${key}`;
    if (this.destroyed) return undefined;
    const uri = `git-command://output/${encodeURIComponent(key)}/${require("node:crypto").randomUUID()}`;
    this.pending.set(uri, props);
    try {
      const view = this.open(uri);
      return window
        ? await lumine.workspace.open(view, { pane: window.getEditorContainer().getActivePane() })
        : await lumine.workspace.open(view);
    } finally {
      if (this.pending.get(uri) === props) this.pending.delete(uri);
    }
  }

  setDiffService(diffService) {
    this.diffService = diffService;
    for (const view of this.allViews) view.setDiffService(diffService);
  }

  destroy() {
    this.destroyed = true;
    this.diffService = null;
    this.opener.dispose();
    for (const view of Array.from(this.allViews)) {
      const pane = lumine.workspace.paneForItem(view);
      if (pane) pane.destroyItem(view, true);
      else view.destroy();
    }
    this.views.clear();
    this.allViews.clear();
    this.pending.clear();
  }
}

module.exports = { OutputManager, OutputView };
