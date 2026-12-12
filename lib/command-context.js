// A modal or a lazy import can span a rename away from and back to the
// original path. File actions target the saved file, not transient edits.
module.exports = function captureFileTarget({ editor, path }) {
  const buffer = editor?.getBuffer?.();
  const revision = buffer?.getPathRevision();
  return () =>
    Boolean(
      editor &&
      !editor.isDestroyed?.() &&
      (editor.getPath?.() || null) === path &&
      editor.getBuffer?.() === buffer &&
      buffer?.getPathRevision() === revision,
    );
};
