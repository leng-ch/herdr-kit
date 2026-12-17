// Stands in for Herdr in main.test.mjs: one module for "gpui-kit", "gpui-base" and
// "herdr". An element takes any builder call and keeps its handlers, its texts and its
// children. After a draw, only what is attached to the root counts: a test can press a
// button by its id only if the button is on screen. Not loaded by Herdr.

export const world = {};

export function reset(overrides = {}) {
  Object.assign(world, {
    props: null, panes: [], focused: null, agents: [], window: { visible: true, active: true },
    gh: async () => ({ code: 0, stdout: "", stderr: "" }),
    calls: [], runs: [], notices: [], overlays: [], closed: [], run: null, read: null, terminals: [], layout: null, files: {}, shared: {}, released: 0, clipboard: null, waiters: [],
    clicks: new Map(), itemClick: null, mouse: {}, zoom: 1, selections: new Map(), keys: null, texts: [], timers: [], waits: [], tasks: [], notified: 0, focusedView: 0,
    storage: world.storage ?? new Map(),
  }, overrides);
}
reset();

globalThis.localStorage = {
  getItem: (key) => (world.storage.has(key) ? world.storage.get(key) : null),
  setItem: (key, value) => { world.storage.set(key, String(value)); },
  removeItem: (key) => { world.storage.delete(key); },
};

// ---- gpui-kit and gpui-base ---------------------------------------------------

const states = new WeakMap();
const POINTER = new Set(["on_mouse_down", "on_window_mouse_move", "on_window_mouse_up", "on_modifiers_changed", "on_mouse_move", "on_hover", "on_scroll_wheel"]);
const HANDLERS = new Set(["on_click", "on_item_click", "on_key_down", "on_selection_change", "on_size_change"]);

const COLOURS = new Set(["bg", "text_color", "border_color"]);

function attach(state, kid) {
  if (typeof kid === "string") { if (/\p{Cs}/u.test(kid)) throw new Error("child() got half of an emoji"); return state.texts.push(kid); }
  const inner = states.get(kid);
  if (!inner) throw new Error("child() needs an element or a string, not " + String(kid));
  inner.placed = true;
  state.kids.push(inner);
}

function element(seed = {}) {
  const state = { id: undefined, handlers: {}, texts: [], kids: [], ...seed };
  const proxy = new Proxy(function () {}, {
    get(_target, name) {
      if (name === "then") return undefined;
      return (...args) => {
        if (state.placed) throw new Error(name + "() on an element that is in another one already"); // Herdr does not draw the view.
        if (COLOURS.has(name) && !/^#/.test(args[0])) throw new Error(name + "() needs a colour, not " + String(args[0])); // Herdr does not draw the view.
        if (name === "id") state.id = args[0];
        else if (HANDLERS.has(name)) state.handlers[name] = args[0];
        else if (name === "on_mouse_down" && args[0] === "right") state.handlers.on_right = args[1];
        else if (name === "on_item_secondary_click") state.handlers.on_item_right = args[0];
        else if (POINTER.has(name)) state.handlers[name] = args[args.length - 1];
        else if (name === "when") { if (args[0]) args[1](proxy); }
        else if (name === "hover") args[0](element());
        else if (name === "whitespace_nowrap") state.nowrap = true;
        else if (name === "child") attach(state, args[0]);
        else if (name === "children") { if (!Array.isArray(args[0])) throw new Error("children() needs an array"); for (const kid of args[0]) attach(state, kid); }
        return proxy;
      };
    },
  });
  states.set(proxy, state);
  return proxy;
}

// What is on screen: the texts and the handlers of the root and of everything attached to it.
export function collect(root) {
  world.clicks.clear(); world.selections.clear(); world.itemClick = null; world.keys = null; world.texts = []; world.nowrap = []; world.popup = null; world.mouse = {}; world.rights = new Map(); world.itemRight = null; world.sizes = new Map();
  const walk = (state) => {
    world.texts.push(...state.texts); if (state.nowrap) world.nowrap.push(...state.texts);
    const { on_click, on_item_click, on_key_down, on_selection_change } = state.handlers;
    if (on_click) { if (world.clicks.has(state.id)) throw new Error("two elements with a click have the id " + state.id); world.clicks.set(state.id, on_click); }
    if (state.handlers.on_size_change) world.sizes.set(state.id, state.handlers.on_size_change);
    if (on_selection_change) world.selections.set(state.id, on_selection_change);
    if (on_item_click) world.itemClick = on_item_click;
    if (on_key_down) world.keys = on_key_down;
    if (state.handlers.on_right) world.rights.set(state.id, state.handlers.on_right);
    if (state.handlers.on_item_right) world.itemRight = state.handlers.on_item_right;
    if (state.id === "pr-peek") world.popup = state.handlers;
    if (state.id === "pr-diff-x") world.mouse = { down: state.handlers.on_mouse_down, move: state.handlers.on_window_mouse_move, up: state.handlers.on_window_mouse_up, over: state.handlers.on_mouse_move, hover: state.handlers.on_hover, wheel: state.handlers.on_scroll_wheel };
    if (state.handlers.on_modifiers_changed) world.modifiers = state.handlers.on_modifiers_changed;
    state.kids.forEach(walk);
  };
  walk(states.get(root));
}

export class View {}
export const div = () => element(), v_flex = () => element(), h_flex = () => element();
export const Scrollbar = { vertical: () => element() };
export const TextView = { markdown: (id, text) => { if (typeof text !== "string") throw new Error("markdown needs text"); return element({ id, texts: [text] }); } };
export const Textarea = { new: () => element() };
export const Editor = { new: (state) => element({ texts: [state.value] }) };
export const EditorState = { new: (options) => ({ value: options.value, language: options.language, release() { world.released = (world.released ?? 0) + 1; } }) };
export const TextareaState = { new: () => {
  let value = ""; const handlers = {};
  return { focused: 0, focus() { this.focused++; }, blur() {}, set_rows() {}, value: () => value, set_value: (next) => { if (typeof next !== "string") throw new Error("set_value needs text"); value = next; }, on: (event, handler) => { handlers[event] = handler; return true; }, emit: (event, cx) => handlers[event]?.({}, cx) };
} };
export const Input = { new: () => element() };
export const InputState = { new: () => {
  let value = ""; const handlers = {};
  return { focused: 0, focus() { this.focused++; }, blur() {}, value: () => value, set_value: (next) => { value = next; }, on: (event, handler) => { handlers[event] = handler; return true; }, emit: (event, cx) => handlers[event]?.({}, cx) };
} };
export const ScrollHandle = { new: () => ({ scrolled: [], at: 0, scroll_to_item(index) { this.scrolled.push(index); }, offset() { return { x: this.at, y: 0 }; } }) };
export const VirtualListScrollHandle = { new: () => ({ scrolled: [], at: 0, view: 0, scroll_to_item(index) { this.scrolled.push(index); }, offset() { return { x: 0, y: this.at }; }, viewport_size() { return { width: 0, height: this.view }; } }) };

// Draws every item, as a list with a very tall window does, and checks the keys.
export function v_virtual_list(_id, count, sizes, getKey, render) {
  if (Array.isArray(sizes) ? sizes.length !== count || sizes.some((size) => !(size > 0)) : !(sizes > 0)) throw new Error("each item of a list needs a height");
  const keys = new Set();
  for (let index = 0; index < count; index++) { const key = getKey(index); if (keys.has(key)) throw new Error("duplicate item key " + key); keys.add(key); }
  const drawn = render({ start: 0, end: count });
  if (drawn.length !== count) throw new Error("the list drew " + drawn.length + " of " + count + " items");
  // A handler in a row throws in Herdr (the rows are built again each frame).
  const bare = (state) => { if (Object.keys(state.handlers).length) throw new Error("a handler inside a virtual list row"); state.kids.forEach(bare); };
  const list = element();
  for (const row of drawn) { bare(states.get(row)); attach(states.get(list), row); }
  return list;
}

// ---- herdr --------------------------------------------------------------------

export const theme = () => new Proxy({}, { get: () => "#112233" });
export const settings = () => ({ font_size: 14, font_family: "Mono", zoom: world.zoom });
export const props = () => world.props;
export const panes = () => world.panes;
export const focused = () => world.focused;
export const agents = () => world.agents;
export const terminals = () => world.terminals ?? [];
export const layout = () => world.layout ?? null;
export const home = () => "/home/me";
export const appHome = () => "/app";
export const readTextFile = async (path) => (world.read ? world.read(path) : world.files?.[path] ?? null);
// As Herdr does: a key that is missing gives null, and each side has its own copy.
const copy = (value) => JSON.parse(JSON.stringify(value ?? null));
export const shared = (key) => copy(world.shared?.[key]);
export const setShared = (key, value) => { (world.shared ??= {})[key] = copy(value); return null; };
export const window = () => world.window;
export const checking = () => false;
export const run = (name, args) => { world.runs.push([name, args]); return null; };
export const openOverlay = (spec) => { world.overlays.push(spec); return "o" + world.overlays.length; };
export const closeOverlay = (id) => { world.closed.push(id); return null; };
export const notify = (notice) => { world.notices.push(notice); return "n"; };
export const exec = async (command, args, options) => { world.calls.push({ command, args, options }); return world.run ? world.run(command, args, options) : world.gh(args, options, command); };
export const nextCommand = () => new Promise((resolve) => { world.waiters.push(resolve); });

// ---- What a test does ---------------------------------------------------------

export const cx = {
  notify() { world.notified++; },
  spawn(task) { const running = Promise.resolve(task(cx)); world.tasks.push(running); return running; },
  timer: { every(_ms, tick) { world.timers.push(tick); }, after(ms, done) { world.waits.push({ ms, done }); } },
  focus_handle: () => ({ focus() { world.focusedView++; } }),
  write_to_clipboard(text) { world.clipboard = text; },
  stop_propagation() {},
};

// Waits for the work that the view started (the command loop never ends, so it is left out).
export async function settle() {
  for (let round = 0; round < 50; round++) {
    const tasks = world.tasks.splice(0).filter((task) => !task.forever);
    if (!tasks.length) return;
    await Promise.all(tasks);
  }
  throw new Error("the view never became idle");
}

export function mount(View, { buttonsOf, cardBox } = {}) {
  const view = new View();
  view.init(world.props, cx);
  world.tasks[world.tasks.length - 1].forever = true; // init starts the command loop last
  const ui = {
    view,
    // Draws the view and returns every text it showed, as one string.
    draw() { collect(view.render(cx)); return world.texts.join("\n"); },
    async click(id) { ui.draw(); const handler = world.clicks.get(id); if (!handler) throw new Error("no button " + id); handler({}, cx); await settle(); return ui.draw(); },
    has(id) { ui.draw(); return world.clicks.has(id); },
    async item(key) { ui.draw(); world.itemClick(key, cx); await settle(); return ui.draw(); },
    async pick(id, text) { ui.draw(); world.selections.get(id)(text === null ? null : { text }, cx); return ui.draw(); },
    async key(key, modifiers = {}) { ui.draw(); world.keys({ key, modifiers: { shift: false, control: false, alt: false, platform: false, ...modifiers } }, cx); await settle(); return ui.draw(); },
    // A command goes to every view, as "herdr-app do pr.<name>" does.
    async command(name) { for (const waiter of world.waiters.splice(0)) waiter(name); await new Promise((resolve) => setTimeout(resolve)); await settle(); return ui.draw(); },
    async tick() { for (const tick of world.timers) tick(cx); await settle(); return ui.draw(); },
    // The pointer on the diff: index is the item of layout.items under it.
    // at is the place in the row, in px from its left top.
    point(index, { at = { x: 50, y: 3 }, ...extra } = {}) { const row = Math.ceil(13 * 1.45), zoom = world.zoom; return { local_position: { x: (at.x - view.side.at) * zoom, y: ((view.tops[index] ?? index * row) - view.scroll.at + at.y) * zoom }, bounds: { x: 0, y: 0, width: 800 * zoom, height: 400 * zoom }, modifiers: { shift: false }, pressed_button: "left", ...extra }; },
    // A press and a click at one place of a row, as the pointer does it.
    async tap(key, at) { const index = view.layout.at.get(key); if (index === undefined) throw new Error("no row " + key); ui.draw(); if (view.tops[index] < view.scroll.at || view.tops[index + 1] > view.scroll.at + 400) view.scroll.at = view.tops[index]; ui.press(index, { at }); ui.release(); return ui.item(key); },
    // A press on a button that is drawn in a row of the diff (buttonsOf in cards.js).
    async press_button(key, id) { const index = view.layout.at.get(key), button = buttonsOf(view, view.layout.items[index], cardBox(view, 13)).find((one) => one.id === id); if (!button) throw new Error("no button " + id + " in " + key); return ui.tap(key, { x: button.x + 4, y: button.y + 4 }); },
    answer(text) { view.replyInput.set_value(text); view.replyInput.emit("change", cx); },
    // What the layout says about the size of each text that the view measures.
    async measured(height) { for (let round = 0; round < 20; round++) { ui.draw(); const waits = [...world.sizes].filter(([id]) => id?.startsWith("pr-measure-")); if (!waits.length) return; for (const [, told] of waits) told({ width: 100, height: height * world.zoom }, cx); } throw new Error("the texts are never measured"); },
    press(index, extra) { ui.draw(); world.mouse.down(ui.point(index, extra), cx); },
    drag(index, extra) { ui.draw(); world.mouse.move(ui.point(index, extra), cx); },
    // The pointer with no button down, and the end of the wait that it started.
    over(index, extra) { ui.draw(); world.mouse.over(ui.point(index, { pressed_button: undefined, ...extra }), cx); },
    wait() { for (const wait of world.waits.splice(0)) wait.done(cx); return ui.draw(); },
    async right(id) { ui.draw(); const handler = world.rights.get(id); if (!handler) throw new Error("no right click on " + id); handler({}, cx); await settle(); return ui.draw(); },
    async itemRight(key) { ui.draw(); world.itemRight(key, {}, cx); await settle(); return ui.draw(); },
    release() { ui.draw(); world.mouse.up({}, cx); },
    type(text) { view.input.set_value(text); view.input.emit("change", cx); },
    find(text) { view.search.set_value(text); view.search.emit("change", cx); return ui.draw(); },
  };
  return ui;
}
