import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  chromeAction,
  chromeGroupColors,
  isChromeItem,
  mirroredThreadIds,
  readChromeTabs,
  takesScreenshot,
} from "./chromeMirror.logic";

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;
const tool = (toolName: string, input: unknown = {}, key?: string) =>
  ({
    type: "dynamic_tool",
    toolName,
    input,
    ...(key ? { toolSource: { key, name: key, kind: "integration" } } : {}),
  }) as unknown as ToolItem;

describe("isChromeItem", () => {
  it("takes tools of a Chrome server and leaves T3's own browser out", () => {
    expect(isChromeItem(tool("mcp__claude-in-chrome__computer"))).toBe(true);
    expect(isChromeItem(tool("take_screenshot", {}, "mcp:chrome-devtools"))).toBe(true);
    expect(isChromeItem(tool("preview_navigate", {}, "mcp:t3"))).toBe(false);
    expect(isChromeItem({ type: "assistant_message" })).toBe(false);
  });
  it("takes browser tools, and desktop control only while it is in Chrome", () => {
    expect(isChromeItem(tool("mcp__plugin_browser-use_browser-use__browser_exec"))).toBe(true);
    expect(isChromeItem(tool("mcp__playwright__browser_navigate"))).toBe(true);
    const click = tool("mcp__cua-driver__click");
    const inApp = (app_name: string) => ({ ...click, output: { structuredContent: { app_name } } });
    expect(isChromeItem(inApp("Google Chrome"))).toBe(true);
    expect(isChromeItem(inApp("Notepad"))).toBe(false);
    expect(isChromeItem(click)).toBe(false);
    expect(isChromeItem(tool("mcp__cua-driver__get_browser_state"))).toBe(true);
  });
});

describe("chromeAction", () => {
  it("prefers the agent's own words", () => {
    expect(
      chromeAction(tool("computer", { action: "left_click", action_summary: "Opens the menu" })),
    ).toEqual({ kind: "said", text: "Opens the menu" });
  });
  it("never repeats typed text or form values", () => {
    const typed = chromeAction(tool("computer", { action: "type", text: "hunter2" }));
    const filled = chromeAction(tool("form_input", { value: "hunter2" }));
    expect(JSON.stringify([typed, filled])).not.toContain("hunter2");
  });
  it("names only the site it opened, not the whole address", () => {
    expect(chromeAction(tool("navigate", { url: "shop.example/cart?token=abc" }))).toEqual({
      kind: "opened",
      host: "shop.example",
    });
  });
});

describe("chromeAction for other browser tools", () => {
  it("reads the tool's name, without what was typed", () => {
    expect(chromeAction(tool("mcp__cua-driver__click"))).toEqual({ kind: "clicked" });
    expect(chromeAction(tool("mcp__cua-driver__type_text", { text: "hunter2" }))).toEqual({
      kind: "typed",
    });
    expect(chromeAction(tool("browser_navigate", { url: "https://shop.example/a" }))).toEqual({
      kind: "opened",
      host: "shop.example",
    });
  });
});

describe("takesScreenshot", () => {
  it("finds one inside a batch", () => {
    expect(
      takesScreenshot(
        tool("mcp__claude-in-chrome__browser_batch", {
          actions: [{ name: "computer", input: { action: "screenshot" } }],
        }),
      ),
    ).toBe(true);
    expect(takesScreenshot(tool("computer", { action: "left_click" }))).toBe(false);
  });
});

describe("readChromeTabs", () => {
  it("reads the tab list Claude in Chrome appends", () => {
    const text = `Clicked\n\nTab Context:\n- Executed on tabId: 12\n- Available tabs:\n  • tabId 11: "New Tab" ("chrome://newtab/")\n  • tabId 12: "Say "hi" (demo)" ("https://shop.example/a")`;
    expect(readChromeTabs(text)).toEqual({
      activeId: "12",
      tabs: [
        { id: "11", title: "New Tab", url: "chrome://newtab/" },
        { id: "12", title: 'Say "hi" (demo)', url: "https://shop.example/a" },
      ],
    });
  });
  it("returns nothing for a result without tabs", () => {
    expect(readChromeTabs("Tab Context:\n- Available tabs:\n")).toBeNull();
  });
});

describe("mirroredThreadIds", () => {
  it("lists each thread once, nearest first, up to the cap", () => {
    expect(
      mirroredThreadIds({
        openId: "a",
        subagentIds: ["b"],
        groupIds: ["a", "c"],
        workingIds: ["d", "e", "f", "g"],
      }),
    ).toEqual(["a", "b", "c", "d", "e", "f"]);
  });
});

describe("chromeGroupColors", () => {
  it("never gives two agents the same color", () => {
    const ids = ["thread-1", "thread-9", "thread-17", "thread-25", "a", "b", "c", "d"];
    expect(new Set(chromeGroupColors(ids).values()).size).toBe(ids.length);
  });
});
