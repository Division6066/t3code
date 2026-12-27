import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ProjectIconColor } from "@t3tools/contracts/project";
import * as Predicate from "effect/Predicate";

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

export interface ChromeTab {
  readonly id: string;
  readonly title: string;
  readonly url: string;
}

export interface ChromeTabs {
  /** The tab the last tool worked on, when the tool said which. */
  readonly activeId: string | null;
  readonly tabs: ReadonlyArray<ChromeTab>;
}

/** What an agent last did in Chrome. Typed text and form values are left out on purpose. */
export type ChromeAction =
  | { readonly kind: "said"; readonly text: string }
  | { readonly kind: "opened"; readonly host: string }
  | { readonly kind: "looked" | "clicked" | "typed" | "scrolled" | "read" | "other" };

/**
 * A tool that drives Chrome: an extension or server for it, a browser tool, or desktop control
 * while its window is Chrome.
 */
export function isChromeItem(item: { readonly type: string }): item is ToolItem {
  if (item.type !== "dynamic_tool") return false;
  const { toolSource, toolName } = item as ToolItem;
  const server = toolSource?.key ?? /^(mcp__.+?)__/.exec(toolName ?? "")?.[1] ?? "";
  if (/chrome|browser-use|playwright/i.test(server)) return true;
  if (!/cua-driver/i.test(server)) return false;
  const app = field(field((item as ToolItem).output, "structuredContent"), "app_name");
  return /browser|^page$/.test(toolOf(item as ToolItem)) || /chrome/i.test(String(app));
}

const field = (value: unknown, key: string): unknown =>
  Predicate.isObject(value) ? Reflect.get(value, key) : undefined;

const toolOf = (item: ToolItem) => (item.toolName ?? "").split(/__|\./).at(-1) ?? "";

/** Whether the tool asked for a picture of the page, alone or within a batch. */
export function takesScreenshot(item: ToolItem): boolean {
  return (
    /screenshot|get_window_state/i.test(toolOf(item)) ||
    field(item.input, "action") === "screenshot" ||
    (toolOf(item) === "browser_batch" &&
      /"action":"screenshot"/.test(JSON.stringify(item.input) ?? ""))
  );
}

export function chromeAction(item: ToolItem): ChromeAction {
  const summary = field(item.input, "action_summary");
  if (typeof summary === "string" && summary.trim()) return { kind: "said", text: summary.trim() };
  const tool = toolOf(item);
  const action = field(item.input, "action");
  const url = field(item.input, "url");
  if (/navigate|open/.test(tool) && typeof url === "string") {
    try {
      return { kind: "opened", host: new URL(url.includes("://") ? url : `https://${url}`).host };
    } catch {
      return { kind: "other" };
    }
  }
  if (takesScreenshot(item) || action === "zoom") return { kind: "looked" };
  if (typeof action === "string" && action.includes("click")) return { kind: "clicked" };
  if (action === "type" || action === "key" || tool === "form_input") return { kind: "typed" };
  if (typeof action === "string" && action.startsWith("scroll")) return { kind: "scrolled" };
  if (/click/.test(tool)) return { kind: "clicked" };
  if (/type|press_key|hotkey|set_value|fill/.test(tool)) return { kind: "typed" };
  if (/scroll/.test(tool)) return { kind: "scrolled" };
  if (
    /^(read_page|get_page_text|find|get_browser_state|browser_snapshot|take_snapshot)$/.test(tool)
  )
    return { kind: "read" };
  return { kind: "other" };
}

/** Reads the tab list Claude in Chrome adds to its results: `tabId 1: "Title" ("url")`. */
export function readChromeTabs(text: string | null): ChromeTabs | null {
  if (text === null) return null;
  const tabs = new Map<string, ChromeTab>();
  for (const [, id, title, url] of text.matchAll(/tabId (\d+): "(.*)" \("?([^"\n]*?)"?\)\s*$/gm)) {
    tabs.set(id!, { id: id!, title: title!, url: url! });
  }
  if (tabs.size === 0) return null;
  return {
    activeId: /Executed on tabId: (\d+)/.exec(text)?.[1] ?? null,
    tabs: [...tabs.values()],
  };
}

/** Chrome's own tab group colors, so a group here reads like one there. */
const GROUP_COLORS = [
  "blue",
  "green",
  "purple",
  "orange",
  "pink",
  "cyan",
  "red",
  "yellow",
] as const satisfies ReadonlyArray<ProjectIconColor>;

/**
 * A color for each agent, no two alike. Each starts from one its thread picks, so it mostly keeps
 * its color while others come and go.
 */
export function chromeGroupColors(
  threadIds: ReadonlyArray<string>,
): ReadonlyMap<string, ProjectIconColor> {
  const colors = new Map<string, ProjectIconColor>();
  const taken = new Set<number>();
  for (const threadId of threadIds.slice(0, GROUP_COLORS.length)) {
    let index = 0;
    for (const character of threadId) index = (index * 31 + character.charCodeAt(0)) >>> 0;
    index %= GROUP_COLORS.length;
    while (taken.has(index)) index = (index + 1) % GROUP_COLORS.length;
    taken.add(index);
    colors.set(threadId, GROUP_COLORS[index]!);
  }
  return colors;
}

/**
 * The threads to mirror, nearest first: the open one, its subagents, its group, then others at
 * work. Each mounts its history, so the list is capped.
 */
export const MAX_MIRRORED_THREADS = 6;

export function mirroredThreadIds(input: {
  readonly openId: string;
  readonly subagentIds: ReadonlyArray<string>;
  readonly groupIds: ReadonlyArray<string>;
  readonly workingIds: ReadonlyArray<string>;
}): ReadonlyArray<string> {
  return [
    ...new Set([input.openId, ...input.subagentIds, ...input.groupIds, ...input.workingIds]),
  ].slice(0, MAX_MIRRORED_THREADS);
}
