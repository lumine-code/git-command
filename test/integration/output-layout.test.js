const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

function isCloseTo(actual, expected, precision = 2) {
  if (actual === null || expected === null) throw new TypeError("Expected numbers");
  if (Math.abs(expected) === Infinity) return actual === expected;
  const scale = 10 ** (precision + 1);
  return Math.round(Math.abs(expected - actual) * scale) <= (10 ** -precision / 2) * scale;
}
const path = require("path");
const { OutputView } = require("../../lib/output-view");

describe("Git command output layout", () => {
  let container, view, styles;

  const props = {
    uri: "git-command://output/layout",
    title: "Git Diff",
    diffData: {
      workingDirectory: __dirname,
      sections: [{ id: "unstaged", title: "Unstaged Changes", rawPatch: "-old\n+new\n" }],
    },
    diffService: null,
  };

  beforeEach(() => {
    styles = [
      lumine.themes.requireStylesheet(path.join(__dirname, "../..", "styles", "main.css")),
      lumine.themes.requireStylesheet(
        path.join(
          lumine.themes.resourcePath,
          "static",
          "lumine-ui",
          "styles",
          "private",
          "code.css",
        ),
      ),
    ];
    container = document.createElement("div");
    container.style.cssText = "width:1000px;height:600px";
    globalThis.attachToDOM(container);
  });

  afterEach(() => {
    view?.destroy();
    container.remove();
    for (const style of styles) style.dispose();
  });

  function expectDiffFillsContent() {
    const output = view.element.getBoundingClientRect();
    const report = view.diffReport.element.getBoundingClientRect();
    assert.ok(isCloseTo(report.top, output.top, 0));
    assert.ok(isCloseTo(report.height, output.height, 0));
    assert.equal(view.element.querySelector(":scope > header"), null);
  }

  it("keeps a native text report in a neutral pane across switches, resizing and moving", async (t) => {
    const workspace = lumine.workspace;
    const host = workspace.getElement();
    host.style.cssText = "position:fixed;inset:0;width:900px;height:540px";
    globalThis.attachToDOM(host);
    const content = "file-0001.txt\n".repeat(9000) + "long-path/".repeat(300);
    const options = { title: "Git status", uri: "git-command://output/status", content };
    view = new OutputView(options);
    const other = await workspace.open();
    await workspace.open(view);
    const pane = workspace.paneForItem(view);
    const root = lumine.views.getView(view);
    const pre = view.pre,
      node = pre.firstChild;
    const selection = document.getSelection();
    t.after(() => selection.removeAllRanges());
    const copy = t.mock.method(lumine.clipboard, "write", async () => {});
    root.focus();
    assert.equal(document.activeElement, pre);
    assert.equal(root.localName, "div");
    assert.equal(root.hasAttribute("data-retain-pane-layout"), true);
    assert.equal(root.matches("[tabindex],[contenteditable],[role]"), false);
    selection.setBaseAndExtent(node, 70, node, 28);
    pre.scrollTop = 420;
    pre.scrollLeft = 210;
    const top = pre.scrollTop;
    const left = pre.scrollLeft;
    assert.ok(top > 0 && left > 0);
    pane.activateItem(other);
    await new Promise(requestAnimationFrame);
    assert.ok(root.hasAttribute("data-pane-layout-inactive"));
    assert.equal(getComputedStyle(root).contentVisibility, "hidden");
    assert.equal(pre.checkVisibility(), false);
    root.focus();
    view.copyButton.click();
    assert.equal(copy.mock.callCount(), 0);
    assert.ok(!root.contains(document.activeElement));
    assert.ok(!document.elementsFromPoint(200, 150).some((n) => root.contains(n)));
    await view.update({ ...options, subtitle: "main" });
    host.style.width = "640px";
    pane.activateItem(view);
    await new Promise(requestAnimationFrame);
    assert.equal(pre.checkVisibility(), true);
    assert.equal(pre.scrollTop, top);
    assert.equal(pre.scrollLeft, left);
    assert.equal(pre.firstChild, node);
    assert.equal(document.activeElement, pre);
    assert.equal(selection.toString(), content.slice(28, 70));
    assert.equal(selection.anchorOffset, 70);
    assert.equal(selection.focusOffset, 28);
    view.copyButton.click();
    assert.equal(copy.mock.calls.at(-1).arguments[0], content);
    const moved = await workspace.movePaneItem(view, { splitDirection: "right" });
    assert.equal(moved.item, view);
    assert.equal(lumine.views.getView(view), root);
    assert.equal(pre.scrollTop, top);
    assert.equal(pre.scrollLeft, left);
    assert.equal(pre.textContent, content);
    lumine.commands.dispatch(pre, "core:move-to-bottom");
    assert.ok(pre.scrollTop > top);
    await view.update({ ...options, content: "other report" });
    assert.equal(pre.textContent, "other report");
    assert.equal(pre.scrollTop, 0);
    assert.equal(pre.scrollLeft, 0);
    view.copyButton.click();
    assert.equal(copy.mock.calls.at(-1).arguments[0], "other report");
  });

  it("keeps a hidden report inactive across text and diff replacements", async (t) => {
    const workspace = lumine.workspace;
    globalThis.attachToDOM(workspace.getElement());
    const options = { title: "Log", uri: props.uri, content: "unchanged" };
    const copy = t.mock.method(lumine.clipboard, "write", async () => {});
    view = new OutputView(options);
    const other = await workspace.open();
    await workspace.open(view);
    const pane = workspace.paneForItem(view);
    const root = view.getElement();
    pane.activateItem(other);
    await view.update(props);
    assert.equal(root.hasAttribute("data-retain-pane-layout"), false);
    assert.equal(view.diffReport.body.checkVisibility(), false);
    root.focus();
    assert.ok(!root.contains(document.activeElement));
    pane.activateItem(view);
    assert.ok(document.activeElement === view.diffReport.textPort.element);
    pane.activateItem(other);
    await view.update(options);
    assert.equal(root.hasAttribute("data-retain-pane-layout"), true);
    assert.equal(view.pre.checkVisibility(), false);
    view.copyButton.click();
    assert.equal(copy.mock.callCount(), 0);
    pane.activateItem(view);
    assert.ok(document.activeElement === view.pre);
    view.copyButton.click();
    assert.equal(copy.mock.calls[0].arguments[0], options.content);
  });

  it("transfers focus when the active report changes presentation and leaves other controls alone", async () => {
    const options = { title: "Git status", content: "old report", uri: props.uri };
    view = new OutputView(options);
    const root = view.getElement();
    container.append(root);
    root.focus();
    assert.equal(document.activeElement, view.pre);
    await view.update(props);
    assert.ok(document.activeElement === view.diffReport.body.querySelector("pre"));
    assert.equal(root.hasAttribute("data-retain-pane-layout"), false);
    await view.update(options);
    assert.equal(document.activeElement, view.pre);
    assert.equal(root.hasAttribute("data-retain-pane-layout"), true);
    const outside = document.createElement("button");
    container.append(outside);
    outside.focus();
    await view.update(props);
    assert.equal(document.activeElement, outside);
    await view.update(options);
    assert.equal(document.activeElement, outside);
  });

  it("keeps a focused reader on the new diff section without taking focus from a different panel", async () => {
    const diffData = {
      ...props.diffData,
      sections: [
        { id: "staged", title: "Staged", text: "first" },
        { id: "unstaged", title: "Unstaged", text: "second" },
      ],
    };
    view = new OutputView({ ...props, diffData });
    const root = view.getElement();
    container.append(root);
    root.focus();
    const report = view.diffReport;
    assert.ok(document.activeElement === report.textPort.element);
    await report.select("unstaged");
    assert.equal(report.textPort.element.textContent, "second");
    assert.ok(document.activeElement === report.textPort.element);
    const outside = document.createElement("button");
    container.append(outside);
    outside.focus();
    await report.select("staged");
    assert.ok(document.activeElement === outside);
  });

  it("keeps a reader's selection and scroll when the same output is published again", async (t) => {
    const text = "sample output\n".repeat(900);
    const options = { title: "Git Status", content: text, uri: "git-command://output/status" };
    view = new OutputView(options);
    container.append(view.element);
    const pre = view.pre;
    const node = pre.firstChild;
    const selection = document.getSelection();
    t.after(() => selection.removeAllRanges());
    selection.setBaseAndExtent(node, 20, node, 28);
    pre.scrollTop = 320;
    assert.equal(pre.scrollTop, 320);
    const updates = t.mock.fn();
    view.onDidChangeTitle(updates);
    await view.update(options);
    assert.ok(pre.firstChild === node);
    assert.equal(selection.toString(), text.slice(20, 28));
    assert.equal(pre.scrollTop, 320);
    assert.equal(updates.mock.callCount(), 0);
    await view.update({ ...options, subtitle: "main" });
    assert.equal(updates.mock.callCount(), 1);
    assert.equal(selection.toString(), text.slice(20, 28));
    await view.update({ ...options, content: "replacement\n" });
    assert.equal(pre.textContent, "replacement\n");
    assert.equal(pre.scrollTop, 0);
  });

  it("preserves native multiline search, selection and both scroll extents in a long report", (t) => {
    const lines = Array.from({ length: 2500 }, (_, i) =>
      i === 2345 ? "tail-" + "x".repeat(500) : i % 9 === 0 ? "" : `report-${i} ☀️`,
    );
    const content = lines.slice(0, 128).join("\r\n") + "\n" + lines.slice(128).join("\r\n");
    const options = { title: "Log", content };
    view = new OutputView(options);
    container.append(view.getElement());
    const pre = view.pre;
    const selection = document.getSelection();
    t.after(() => selection.removeAllRanges());
    assert.equal(pre.textContent, content);
    assert.equal(pre.innerText, content);
    const height = pre.scrollHeight,
      width = pre.scrollWidth;
    assert.ok(width > pre.clientWidth && height > pre.clientHeight);
    selection.removeAllRanges();
    for (const needle of [lines[127] + "\n" + lines[128], "report-2261", "tail-xxxx"]) {
      const find = window.find(needle, false, false, true, false, false, false);
      assert.ok(find && pre.contains(selection.anchorNode));
      assert.equal(selection.toString(), needle);
      selection.setBaseAndExtent(
        selection.focusNode,
        selection.focusOffset,
        selection.anchorNode,
        selection.anchorOffset,
      );
      assert.equal(selection.toString(), needle);
    }
    selection.removeAllRanges();
    pre.textContent = content;
    assert.equal(pre.scrollHeight, height);
    assert.equal(pre.scrollWidth, width);
  });

  it("routes document navigation to text output and releases it on switching to a diff", async () => {
    view = new OutputView({ title: "Git History", content: "sample output\n".repeat(800) });
    container.append(view.element);
    view.element.focus();
    assert.ok(document.activeElement === view.pre);
    assert.ok(view.pre.scrollHeight > view.pre.clientHeight);
    lumine.commands.dispatch(view.pre, "core:move-to-bottom");
    assert.ok(view.pre.scrollTop > 0);
    lumine.commands.dispatch(view.pre, "core:move-to-top");
    assert.equal(view.pre.scrollTop, 0);
    await view.update(props);
    assert.equal(view.pre.hasAttribute("data-lumine-scroll-navigation"), false);
    assert.equal(view.pre.isConnected, false);
  });

  it("keeps a selected text snapshot and clears it when a report becomes empty", async () => {
    const info = {
      ...props,
      diffData: {
        ...props.diffData,
        sections: [
          { id: "a", title: "First", text: "first\n".repeat(800) },
          { id: "b", title: "Second", text: "second\n".repeat(800) },
        ],
      },
    };
    view = new OutputView(info);
    container.append(view.element);
    const report = view.diffReport;
    const pre = report.body.querySelector("pre");
    pre.scrollTop = 450;
    assert.equal(pre.scrollTop, 450);
    await report.select("a");
    assert.ok(report.body.querySelector("pre") === pre);
    assert.equal(pre.scrollTop, 450);
    await report.select("b");
    assert.ok(report.body.textContent.startsWith("second"));
    assert.equal(report.body.querySelector("pre").scrollTop, 0);
    await report.update({ data: { ...info.diffData, sections: [] } });
    assert.equal(report.body.childElementCount, 0);
    assert.equal(pre.hasAttribute("data-lumine-scroll-navigation"), false);
  });

  it("gives the diff the entire output area with the editor's block-code styles", () => {
    view = new OutputView(props);
    container.append(view.element);
    expectDiffFillsContent();
  });

  it("restores text output and gives the full content area back to a later diff", async () => {
    view = new OutputView(props);
    container.append(view.element);
    await view.update({ title: "Git Status", content: "example.txt" });
    assert.equal(view.diffReport, null);
    const text = view.element.querySelector("pre");
    assert.ok(view.element.querySelector(":scope > header").textContent.includes("Git Status"));
    assert.equal(text.textContent, "example.txt");
    assert.ok(text.getBoundingClientRect().height > 500);
    await view.update(props);
    expectDiffFillsContent();
  });
});
