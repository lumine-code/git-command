module.exports = function ownsCapturedFile({ editor, path }) {
  return Boolean(editor && !editor.isDestroyed?.() && (editor.getPath?.() || null) === path);
};
