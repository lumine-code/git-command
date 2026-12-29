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
