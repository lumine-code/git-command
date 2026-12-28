const isActionAvailable = require("./command-availability");
const { CompositeDisposable } = require("lumine");

const ACTIONS = [
  {
    action: "status",
    label: "Status",
    detail: "Show branch, upstream, and working-tree changes.",
    icon: "icon-list-unordered",
  },
  {
    action: "stage-current-file",
    label: "Stage current file",
    detail: "Add the active file to the index.",
    icon: "icon-plus",
  },
  {
    action: "stage-all",
    label: "Stage all",
    detail: "Add every working-tree change to the index.",
    icon: "icon-plus",
  },
  {
    action: "unstage-current-file",
    label: "Unstage current file",
    detail: "Remove the active file from the index.",
    icon: "icon-dash",
  },
  {
    action: "unstage-all",
    label: "Unstage all",
    detail: "Remove every staged change from the index.",
    icon: "icon-dash",
  },
  {
    action: "commit",
    label: "Commit",
    detail: "Preview and commit staged changes.",
    icon: "icon-git-commit",
    modal: true,
  },
  {
    action: "stage-all-and-commit",
    label: "Stage all and commit",
    detail: "Stage every change, then preview and commit.",
    icon: "icon-git-commit",
    modal: true,
  },
  {
    action: "quick-commit-current-file",
    label: "Quick commit current file",
    detail: "Preview, stage, and commit only the active file.",
    icon: "icon-zap",
    modal: true,
  },
  {
    action: "amend",
    label: "Amend",
    detail: "Preview staged changes and replace the latest commit.",
    icon: "icon-pencil",
    modal: true,
  },
  {
    action: "diff-current-file",
    label: "Diff current file",
    detail: "Show staged and unstaged changes for the active file.",
    icon: "icon-diff",
  },
  {
    action: "diff-all",
    label: "Diff all",
    detail: "Show every staged and unstaged change.",
    icon: "icon-diff",
  },
  {
    action: "log",
    label: "Log",
    detail: "Show recent repository history.",
    icon: "icon-history",
  },
  {
    action: "log-current-file",
    label: "Log current file",
    detail: "Show recent history for the active file.",
    icon: "icon-history",
  },
  {
    action: "blame-current-file",
    label: "Blame current file",
    detail: "Show the commit and author for each line.",
    icon: "icon-person",
  },
  {
    action: "open-changed-files",
    label: "Open changed files",
    detail: "Open every changed path in the active repository.",
    icon: "icon-file-directory",
  },
  {
    action: "restore-current-file",
    label: "Restore current file",
    detail: "Discard staged and unstaged changes to the active file.",
    icon: "icon-discard",
  },
  {
    action: "checkout",
    label: "Checkout branch",
    detail: "Choose a local branch.",
    icon: "icon-git-branch",
    modal: true,
  },
  {
    action: "new-branch",
    label: "New branch",
    detail: "Create and check out a branch.",
    icon: "icon-plus",
    modal: true,
  },
  {
    action: "merge",
    label: "Merge branch",
    detail: "Choose a local branch to merge.",
    icon: "icon-git-merge",
    modal: true,
  },
  {
    action: "rebase",
    label: "Rebase onto branch",
    detail: "Choose a local branch as the new base.",
    icon: "icon-git-compare",
    modal: true,
  },
  {
    action: "cherry-pick",
    label: "Cherry-pick commit",
    detail: "Choose a recent commit to apply.",
    icon: "icon-git-commit",
    modal: true,
  },
  {
    action: "fetch",
    label: "Fetch remote",
    detail: "Choose and prune a remote.",
    icon: "icon-cloud-download",
    modal: true,
  },
  {
    action: "fetch-all",
    label: "Fetch all repositories",
    detail: "Fetch every remote in every open repository.",
    icon: "icon-sync",
  },
  {
    action: "pull",
    label: "Pull",
    detail: "Pull the current branch from its upstream.",
    icon: "icon-move-down",
  },
  {
    action: "push",
    label: "Push",
    detail: "Push the current branch and set its upstream when needed.",
    icon: "icon-move-up",
  },
  {
    action: "stash",
    label: "Stash changes",
    detail: "Create a stash with an optional message.",
    icon: "icon-package",
    modal: true,
  },
  {
    action: "manage-stashes",
    label: "Manage stashes",
    detail: "Apply, pop, or drop an existing stash.",
    icon: "icon-package",
    modal: true,
  },
  {
    action: "run",
    label: "Run Git arguments",
    detail: "Execute an arbitrary argument line after git.",
    icon: "icon-terminal",
    modal: true,
  },
];

const ACTION_GROUPS = {
  overview: ["status"],
  changes: [
    "stage-current-file",
    "stage-all",
    "unstage-current-file",
    "unstage-all",
    "diff-current-file",
    "diff-all",
    "open-changed-files",
    "restore-current-file",
  ],
  commits: [
    "commit",
    "stage-all-and-commit",
    "quick-commit-current-file",
    "amend",
    "log",
    "log-current-file",
    "blame-current-file",
    "cherry-pick",
  ],
  branches: ["checkout", "new-branch", "merge", "rebase"],
  remotes: ["fetch", "fetch-all", "pull", "push"],
  stashes: ["stash", "manage-stashes"],
  advanced: ["run"],
};

const actionById = new Map(ACTIONS.map((item) => [item.action, item]));
const ACTION_SECTIONS = Object.entries(ACTION_GROUPS).map(([id, actionIds]) => ({
  id,
  items: actionIds.map((actionId) => actionById.get(actionId)),
}));

class CommandList {
  constructor(controller, window = lumine.workspace.getMainWindow()) {
    this.window = window;
    this.controller = controller;
    this.selectListHost = lumine.workspace.addSelectList(
      {
        sections: ACTION_SECTIONS,
        emptyMessage: "No matching Git actions",
        getItemId: (item) => item.action,
        search: {
          scoringProfile: "command",
          getPrimaryText: (item) => item.label,
          getFilterText: (item) => `${item.label} ${item.detail}`,
        },
        renderItem: (item, { highlight }) => ({
          className: "git-command-action",
          icon: [item.icon],
          primary: highlight(item.label),
          secondary: item.detail,
        }),
        commands: {
          "git-command:perform-and-close": {
            description: "Run the selected Git action.",
            isAvailable: (event) =>
              Boolean(event.detail?.item && isActionAvailable(event.detail.item.action, event)),
            didDispatch: (event) => this.perform(event.detail.item, event),
          },
          "git-command:perform-and-push": {
            description: "Continue the selected Git action in another modal step.",
            isAvailable: (event) =>
              Boolean(event.detail?.item && isActionAvailable(event.detail.item.action, event)),
            didDispatch: (event) => this.perform(event.detail.item, event),
          },
        },
        actions: [
          {
            command: "git-command:perform-and-close",
            context: "item",
            when: ({ item }) => !item.modal,
            primary: true,
            disposition: "close",
            dispatch: "local",
          },
          {
            command: "git-command:perform-and-push",
            context: "item",
            when: ({ item }) => Boolean(item.modal),
            primary: true,
            disposition: "push",
            dispatch: "local",
          },
        ],
      },
      {
        window,
        className: "git-command-list",
        crumb: "Git command",
      },
    );
    this.selectList = this.selectListHost.getModel();
    const invalidate = () => lumine.commands.invalidateAvailability();
    this.subscriptions = new CompositeDisposable(
      this.selectListHost.onDidOpen(invalidate),
      this.selectListHost.onDidHide(invalidate),
    );
  }

  perform(item, event) {
    return this.controller.perform(item.action, {
      crumb: item.label,
      event: event ?? { context: lumine.workspace.resolveCommandContext(this.window.getElement()) },
    });
  }

  toggle() {
    if (this.selectListHost.isVisible()) {
      this.hide();
      return;
    }
    this.selectListHost.show();
  }

  hide() {
    this.selectListHost.hide();
  }

  destroy() {
    this.subscriptions.dispose();
    return this.selectListHost.destroy();
  }
}

module.exports = { ACTIONS, CommandList };
