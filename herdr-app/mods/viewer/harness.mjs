// Stands in for Herdr in main.test.mjs: one module for "gpui-kit", "gpui-base" and "herdr".
// The idea is the one of ../pr/harness.mjs: an element takes any builder call and keeps its
// handlers, its texts and its children, and only what is attached to the root is on screen.
// Not loaded by Herdr.

export const world = {};

export function reset(overrides = {}) {
  Object.assign(world, { props: null, panes: [], focused: { tab: "tab" }, shared: {}, files: {}, run: null, runs: [], calls: [], picks: [], focusedOn: null, released: 0, waiters: [], tasks: [], clicks: new Map(), itemClick: null, keys: null, texts: [] }, overrides);
}
reset();

const states = new WeakMap();
const HANDLERS = new Set(["on_click", "on_item_click", "on_key_down"]);

function attach(state, kid) {
  if (typeof kid === "string") { if (/\p{Cs}|[^\P{Cc}]/u.test(kid)) throw new Error("child() got a text that cannot be shown: " + JSON.stringify(kid)); return state.texts.push(kid); }
  const inner = states.get(kid);
  if (!inner) throw new Error("child() needs an element or a string, not " + String(kid));
  state.kids.push(inner); state.texts.push(inner);
}

function element(seed = {}) {
  const state = { id: undefined, handlers: {}, texts: [], kids: [], ...seed };
  const proxy = new Proxy(function () {}, {
    get(_target, name) {
      if (name === "then") return undefined;
      return (...args) => {
        if (name === "id") state.id = args[0];
        else if (HANDLERS.has(name)) state.handlers[name] = args[0];
        else if (name === "when") { if (args[0]) args[1](proxy); }
        else if (name === "hover") args[0](element());
        else if (name === "child") attach(state, args[0]);
        else if (name === "children") for (const kid of args[0]) attach(state, kid);
        return proxy;
      };
    },
  });
  states.set(proxy, state);
  return proxy;
}

function collect(root) {
  world.clicks.clear(); world.itemClick = world.keys = null; world.texts = [];
  const walk = (state) => {
    const { on_click, on_item_click, on_key_down } = state.handlers;
    if (on_click) { if (world.clicks.has(state.id)) throw new Error("two elements with a click have the id " + state.id); world.clicks.set(state.id, on_click); }
    if (on_item_click) world.itemClick = on_item_click;
    if (on_key_down) world.keys = on_key_down;
    for (const part of state.texts) if (typeof part === "string") world.texts.push(part); else walk(part);
  };
  walk(states.get(root));
}

export class View {}
export const div = () => element(), v_flex = () => element(), h_flex = () => element();
export const Scrollbar = { vertical: () => element() };
export const Input = { new: () => element() };
export const InputState = { new: () => {
  let value = ""; const handlers = {};
  const state = { value: () => value, set_value: (next) => { value = next; }, on: (event, handler) => { handlers[event] = handler; return true; }, emit: (event) => handlers[event]?.({}, cx), focus() { moveFocus(state); }, blur() {} };
  return state;
} };
// The keyboard is in one place: the last one gets "blur", as in Herdr.
function moveFocus(to) {
  if (world.focusedOn === to) return;
  const from = world.focusedOn;
  world.focusedOn = to;
  from?.emit?.("blur"); to?.emit?.("focus");
}
// The selection throws as the real one does (facts-platform.md, section 1).
export const EditorState = { new: (options) => {
  let value = options.value, range = { start: 0, end: 0 };
  const state = {
    options, value: () => value, set_value(next) { value = next; range = { start: 0, end: 0 }; }, selected_range: () => range,
    set_selected_range({ start, end }) { if (start > end || end > value.length) throw new Error("token range is outside the document or empty"); range = { start, end }; },
    focus() { moveFocus(state); }, release() { world.released++; return true; },
  };
  return state;
} };
export const Editor = { new: (state) => element({ texts: ["<code>" + state.options.language] }) };
export const VirtualListScrollHandle = { new: () => ({ scrolled: [], scroll_to_item(index) { this.scrolled.push(index); } }) };

export function v_virtual_list(_id, count, _size, getKey, render) {
  const keys = new Set(Array.from({ length: count }, (_x, index) => getKey(index)));
  if (keys.size !== count) throw new Error("duplicate item key");
  const list = element(), drawn = render({ start: 0, end: count });
  const bare = (state) => { if (Object.keys(state.handlers).length) throw new Error("a handler inside a virtual list row"); state.kids.forEach(bare); };
  for (const row of drawn) { bare(states.get(row)); attach(states.get(list), row); }
  return list;
}

export const theme = () => new Proxy({}, { get: () => "#112233" });
export const settings = () => ({ font_size: 14, font_family: "Mono" });
export const props = () => world.props;
export const panes = () => world.panes;
export const focused = () => world.focused;
const copy = (value) => JSON.parse(JSON.stringify(value ?? null));
export const shared = (key) => copy(world.shared[key]);
export const setShared = (key, value) => { world.shared[key] = copy(value); return null; };
export const run = (name, args) => { world.runs.push([name, args]); return null; };
export const checking = () => false;
export const pickFolder = async () => world.picks.shift() ?? null;
export const readTextFile = async (path) => world.files[path] ?? null;
export const exec = async (command, args, options) => { world.calls.push({ command, args, options }); return world.run(command, args, options); };
export const nextCommand = () => new Promise((resolve) => { world.waiters.push(resolve); });

export const cx = {
  notify() {}, stop_propagation() {},
  spawn(task) { const running = Promise.resolve(task(cx)); world.tasks.push(running); return running; },
  focus_handle: () => { const handle = { focus() { moveFocus(handle); } }; return handle; },
};

export async function settle() {
  for (let round = 0; round < 50; round++) {
    const tasks = world.tasks.splice(0).filter((task) => !task.forever);
    if (!tasks.length) return;
    await Promise.all(tasks);
  }
  throw new Error("the view never became idle");
}

export function mount(Viewer) {
  const view = new Viewer();
  view.init(world.props, cx);
  world.tasks[world.tasks.length - 1].forever = true; // The command loop is the last task of init.
  const ui = {
    view,
    draw() { collect(view.render(cx)); return world.texts.join("\n"); },
    // start: the click with no wait for the work that it starts.
    start(id) { ui.draw(); const handler = world.clicks.get(id); if (!handler) throw new Error("no button " + id); handler({}, cx); },
    async click(id) { ui.start(id); await settle(); return ui.draw(); },
    has(id) { ui.draw(); return world.clicks.has(id); },
    async item(index) { ui.draw(); world.itemClick("i" + index, cx); await settle(); return ui.draw(); },
    async key(key) { ui.draw(); world.keys({ key, modifiers: {} }, cx); await settle(); return ui.draw(); },
    send(name) { for (const waiter of world.waiters.splice(0)) waiter(name); return new Promise((resolve) => setTimeout(resolve)); },
    async command(name) { await ui.send(name); await settle(); return ui.draw(); },
    type(input, text) { input.set_value(text); input.emit("change"); return ui.draw(); },
    async submit(input) { input.emit("submit"); await settle(); return ui.draw(); },
    // The person clicks in the code at the first place of a text.
    cursor(text, by = 0) { const state = view.active.state, at = state.value().indexOf(text) + by; state.set_selected_range({ start: at, end: at }); state.focus(); },
  };
  return ui;
}
