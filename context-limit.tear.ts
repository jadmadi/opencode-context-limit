// Wildcard and exact rules can coexist. For the exact model, the exact rule
// must win regardless of which was set first.
import { mock } from "bun:test";
import { assert, choice, host, test } from "@anomaly/tear/mbt";

mock.module("@opencode/plugin", () => ({
  Plugin: { define: <T>(value: T): T => value },
}));
const plugin = (await import("./context-limit.ts")).default;

type Act =
  | { op: "set"; text: string }
  | { op: "clear"; target: string }
  | { op: "observe" };
type Reply = { ok: boolean; error?: string };
interface Snap { context: number; output: number }
interface State { wildcard?: number; exact?: number }

const limitHost = host<
  { commands: any[]; ctx: any },
  Act,
  Reply,
  Snap
>({
  async open() {
    const store = new Map<string, unknown>();
    const commands: any[] = [];
    const transforms: any[] = [];
    const base = () => [
      { providerID: "p", id: "m", limit: { context: 1000, output: 1000 } },
      { providerID: "p", id: "n", limit: { context: 1000, output: 1000 } },
    ];
    const rebuild = () => {
      const entries = structuredClone(base());
      const editor = {
        list: () => entries,
        update: (providerID: string, modelID: string, change: (model: any) => void) => {
          const model = entries.find((entry) => entry.providerID === providerID && entry.id === modelID);
          if (model) change(model);
        },
      };
      for (const transform of transforms) transform(editor);
      return entries;
    };
    const ctx: any = {
      storage: {
        get: async (key: string) => {
          await Promise.resolve();
          return store.get(key);
        },
        set: async (key: string, value: unknown) => {
          await Promise.resolve();
          store.set(key, structuredClone(value));
        },
      },
      session: { get: async () => ({ model: { providerID: "p", id: "m" } }) },
      model: {
        transform: async (cb: any) => void transforms.push(cb),
        reload: async () => {},
        list: async () => ({ data: rebuild() }),
      },
      command: { transform: (cb: any) => cb({ add: (definition: any) => commands.push(definition) }) },
    };
    await (plugin as any).setup(ctx);
    return { commands, ctx };
  },
  async act(app, action) {
    const command = app.commands.find((entry) => entry.name === "context-limit");
    const text = action.op === "set" ? action.text : action.op === "clear" ? `${action.target} 0` : "";
    if (action.op === "observe") return { ok: true };
    try {
      await command.execute({ sessionID: "ses_1", prompt: { text } });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  },
  async observe(app) {
    const models = await app.ctx.model.list();
    const exact = models.data.find((entry: any) => entry.providerID === "p" && entry.id === "m");
    const other = models.data.find((entry: any) => entry.providerID === "p" && entry.id === "n");
    return { context: exact.limit.context, output: other.limit.output };
  },
});

export default test<Act, State, { limit: typeof limitHost }>({
  id: "context-limit-precedence",
  description: "exact budget rule wins over equal-length wildcard",
  maxSteps: 10,
  hosts: { limit: limitHost },
  state: () => ({}),
  choices() {
    return [
      choice<Act>({ op: "set", text: "p/* 100" }, 2),
      choice<Act>({ op: "set", text: "p/m 400" }, 2),
      choice<Act>({ op: "clear", target: "p/m" }),
      choice<Act>({ op: "clear", target: "p/*" }),
      choice<Act>({ op: "observe" }),
    ];
  },
  act(w, a) {
    w.hosts.limit.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as Reply;
    assert(r.ok, "command-ok", r.error ?? "");
    if (sent.action.op === "set") {
      if (sent.action.text.startsWith("p/* ")) w.state.wildcard = 100;
      if (sent.action.text.startsWith("p/m ")) w.state.exact = 400;
    }
    if (sent.action.op === "clear") {
      if (sent.action.target === "p/m") w.state.exact = undefined;
      if (sent.action.target === "p/*") w.state.wildcard = undefined;
    }
  },
  check(w) {
    const expected = w.state.exact ?? w.state.wildcard ?? 1000;
    assert(
      w.snapshots.limit.context === expected,
      "exact-rule-wins",
      `exact=${w.state.exact ?? "-"}, wildcard=${w.state.wildcard ?? "-"}, effective=${w.snapshots.limit.context}, expected ${expected}`,
    );
  },
});
