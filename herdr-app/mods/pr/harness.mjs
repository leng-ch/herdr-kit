// Stands in for Herdr in main.test.mjs: one module for "gpui-kit", "gpui-base" and
// "herdr". An element takes any builder call and keeps the handlers given to it, so a
// test can press a button by its id. Not loaded by Herdr.

export const world = {};

export function reset(overrides = {}) {
  Object.assign(world, {
    props: null, panes: [], focused: null, agents: [], window: { visible: true, active: true },
    gh: async () => ({ code: 0, stdout: "", stderr: "" }),
    calls: [], runs: [], notices: [], clipboard: null, commands: [], waiting: null,
    clicks: new Map(), itemClick: null, selections: new Map(), keys: null, texts: [], timers: [], tasks: [], notified: 0, focusedView: 0,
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

function element(state = {}) {
  const proxy = new Proxy(function () {}, {
    get(_target, name) {
      if (name === "then") return undefined;
      return (...args) => {
        if (name === "id") state.id = args[0];
        else if (name === "on_click") world.clicks.set(state.id, args[0]);
        else if (name === "on_item_click") world.itemClick = args[0];
        else if (name === "on_key_down") world.keys = args[0];
        else if (name === "on_selection_change") world.selections.set(state.id, args[0]);
        else if (name === "when") { if (args[0]) args[1](proxy); }
        else if (name === "hover") args[0](element());
        else if (name === "child" && typeof args[0] === "string") world.texts.push(args[0]);
        else if (name === "children" && !Array.isArray(args[0])) throw new Error("children() needs an array");
        return proxy;
      };
    },
  });
  return proxy;
}

export class View {}
export const div = () => element(), v_flex = () => element(), h_flex = () => element();
export const Scrollbar = { vertical: () => element() };
export const TextView = { markdown: (id, text) => { if (typeof text !== "string") throw new Error("markdown needs text"); world.texts.push(text); return element({ id }); } };
export const Textarea = { new: () => element() };
export const TextareaState = { new: () => {
  let value = ""; const handlers = {};
  return { value: () => value, set_value: (next) => { value = next; }, on: (event, handler) => { handlers[event] = handler; return true; }, emit: (event, cx) => handlers[event]?.({}, cx) };
} };
export const VirtualListScrollHandle = { new: () => ({ scrolled: [], scroll_to_item(index) { this.scrolled.push(index); }, offset: () => ({ x: 0, y: 0 }), viewport_size: () => ({ width: 0, height: 0 }) }) };

// Draws every item, as a list with a very tall window does, and checks the keys.
export function v_virtual_list(_id, count, _size, getKey, render) {
  const keys = new Set();
  for (let index = 0; index < count; index++) { const key = getKey(index); if (keys.has(key)) throw new Error("duplicate item key " + key); keys.add(key); }
  const drawn = render({ start: 0, end: count });
  if (drawn.length !== count) throw new Error("the list drew " + drawn.length + " of " + count + " items");
  return element();
}

// ---- herdr --------------------------------------------------------------------

export const theme = () => new Proxy({}, { get: () => "#112233" });
export const settings = () => ({ font_size: 14, font_family: "Mono", zoom: 1 });
export const props = () => world.props;
export const panes = () => world.panes;
export const focused = () => world.focused;
export const agents = () => world.agents;
export const window = () => world.window;
export const checking = () => false;
export const run = (name, args) => { world.runs.push([name, args]); return null; };
export const notify = (notice) => { world.notices.push(notice); return "n"; };
export const exec = async (command, args, options) => { world.calls.push({ command, args, options }); return world.gh(args, options); };
export const nextCommand = () => new Promise((resolve) => { if (world.commands.length) resolve(world.commands.shift()); else world.waiting = resolve; });

// ---- What a test does ---------------------------------------------------------

export const cx = {
  notify() { world.notified++; },
  spawn(task) { const running = Promise.resolve(task(cx)); world.tasks.push(running); return running; },
  timer: { every(_ms, tick) { world.timers.push(tick); } },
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

export function mount(View) {
  const view = new View();
  const before = world.tasks.length;
  view.init(world.props, cx);
  world.tasks[before + 1].forever = true; // init starts load, then the command loop
  const ui = {
    view,
    // Draws the view and returns every text it showed, as one string.
    draw() { world.clicks.clear(); world.selections.clear(); world.itemClick = null; world.texts = []; view.render(cx); return world.texts.join("\n"); },
    async click(id) { ui.draw(); const handler = world.clicks.get(id); if (!handler) throw new Error("no button " + id); handler({}, cx); await settle(); return ui.draw(); },
    has(id) { ui.draw(); return world.clicks.has(id); },
    async item(key) { ui.draw(); world.itemClick(key, cx); await settle(); return ui.draw(); },
    async pick(id, text) { ui.draw(); world.selections.get(id)(text === null ? null : { text }, cx); return ui.draw(); },
    async key(key, modifiers = {}) { ui.draw(); world.keys({ key, modifiers: { shift: false, control: false, alt: false, platform: false, ...modifiers } }, cx); await settle(); return ui.draw(); },
    async command(name) { const waiting = world.waiting; world.waiting = null; if (waiting) waiting(name); else world.commands.push(name); await new Promise((resolve) => setTimeout(resolve)); await settle(); return ui.draw(); },
    async tick() { for (const tick of world.timers) tick(cx); await settle(); return ui.draw(); },
    type(text) { view.input.set_value(text); },
  };
  return ui;
}
