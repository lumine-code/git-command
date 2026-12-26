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
