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

    this.header = document.createElement("header");
    this.heading = document.createElement("strong");
    this.copyButton = document.createElement("button");
    this.copyButton.className = "btn btn-sm icon icon-clippy";
    this.copyButton.textContent = "Copy";
    this.copyButton.addEventListener("click", () => lumine.clipboard.write(this.copyText));
    this.header.append(this.heading, this.copyButton);

    this.pre = document.createElement("pre");
    this.pre.tabIndex = 0;
    this.update({ title, subtitle, content, diffData, diffService });
  }

  update({ title, subtitle, content, diffData, diffService }) {
    if (this.destroyed) return Promise.resolve();
    const titleChanged = title !== this.title || subtitle !== this.subtitle;
    this.title = title;
    this.subtitle = subtitle;
    if (titleChanged || this.copyText === undefined) this.heading.textContent = this.getLongTitle();
    const copyText = diffData ? "" : String(content || "");
    if (this.diffData !== diffData || this.copyText !== copyText) this.revision++;
    this.diffData = diffData;
    this.diffService = diffService;
    if (this.copyText !== copyText) {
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

  focus() {
    if (this.destroyed) return;
    if (this.lastFocus?.isConnected && this.element.contains(this.lastFocus))
      this.lastFocus.focus({ preventScroll: true });
    else if (this.diffReport) this.diffReport.focus();
    else this.pre.focus({ preventScroll: true });
  }

  getPaneItemRevision() {
    return this.revision;
  }

  isDestroyed() {
    return this.destroyed === true;
  }

  getElement() {
    return this.element;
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
    this.diffReport?.destroy();
    this.diffReport = null;
    this.diffData = null;
    this.copyText = "";
    this.pre.textContent = "";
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
