// Everything that the viewer knows about the place in an Editor. The Editor has no call to
// go to a line and no cursor event: a selection at the start of the line is the only way,
// and nobody has proved in a window that it scrolls. A change after a live test is here only.
// Offsets are indexes of the text that the Editor has, and a wrong one throws.

export function goToLine(state, line) {
  // No loop over the lines: Herdr stops a script that takes long.
  const before = state.value().split("\n", Math.max(1, line));
  const start = before.join("\n").length - before[before.length - 1].length;
  try { state.set_selected_range({ start, end: start }); } catch { return false; }
  state.focus();
  return true;
}

export const selection = (state) => ({ text: state.value(), ...state.selected_range() });

export function lineOf(state) {
  const { text, start } = selection(state);
  return text.slice(0, start).split("\n").length;
}
