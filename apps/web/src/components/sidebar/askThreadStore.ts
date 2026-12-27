import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

/** One side chat the panel asked in, and when it read the thread. */
export interface AskedChat {
  readonly threadId: ThreadId;
  readonly readAt: number;
  /** What the thread looked like then, so a question about now can tell that it moved on. */
  readonly seen: string;
}

interface AskThreadState {
  /** The thread the sidebar chat is about, or null while the chat is closed. */
  readonly target: ScopedThreadRef | null;
  readonly chatsByThread: Readonly<Record<string, ReadonlyArray<AskedChat>>>;
  readonly open: (target: ScopedThreadRef) => void;
  readonly close: () => void;
  readonly addChat: (target: ScopedThreadRef, chat: AskedChat) => void;
}

export const useAskThreadStore = create<AskThreadState>((set) => ({
  target: null,
  chatsByThread: {},
  open: (target) => set({ target }),
  close: () => set({ target: null }),
  addChat: (target, chat) =>
    set((state) => {
      const key = scopedThreadKey(target);
      const chats = state.chatsByThread[key] ?? [];
      return { chatsByThread: { ...state.chatsByThread, [key]: [...chats, chat] } };
    }),
}));

/**
 * The side chat a question goes to, or null to start a new one. A side chat knows its thread only
 * up to the moment it started, so a question about the present starts over once the thread moved.
 */
export function chatForQuestion(
  chats: ReadonlyArray<AskedChat>,
  seen: string,
  aboutNow: boolean,
): AskedChat | null {
  const last = chats.at(-1) ?? null;
  return last !== null && aboutNow && last.seen !== seen ? null : last;
}

/** How a message reaches the agent without stopping it. */
export function tellDispatchMode(input: {
  readonly working: boolean;
  readonly canSteer: boolean;
}): "auto" | "steer" | "queue" {
  if (!input.working) return "auto";
  return input.canSteer ? "steer" : "queue";
}

/**
 * Goes with every question. The side chat already holds the whole thread, but some agents first
 * look it up with T3 Code's own tools, which wait for an approval nobody sees in the sidebar.
 */
const ASK_RULE =
  "\n\n(Answer from this conversation. You may read files. Do not call T3 Code tools or change anything.)";

export const withAskRule = (question: string) => question + ASK_RULE;

/** The question as the user asked it. */
export const withoutAskRule = (message: string) =>
  message.endsWith(ASK_RULE) ? message.slice(0, -ASK_RULE.length) : message;
