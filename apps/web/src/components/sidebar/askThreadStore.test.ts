import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  chatForQuestion,
  tellDispatchMode,
  withAskRule,
  withoutAskRule,
  type AskedChat,
} from "./askThreadStore";

const chat: AskedChat = { threadId: ThreadId.make("side"), readAt: 1, seen: "run-1:running" };

describe("chatForQuestion", () => {
  it("keeps a follow-up in the same chat after the thread moved on", () => {
    expect(chatForQuestion([chat], "run-1:completed", false)).toBe(chat);
  });
  it("starts over for a question about now once the thread moved on", () => {
    expect(chatForQuestion([chat], "run-1:completed", true)).toBeNull();
    expect(chatForQuestion([chat], chat.seen, true)).toBe(chat);
  });
  it("starts the first chat", () => {
    expect(chatForQuestion([], "run-1:running", false)).toBeNull();
  });
});

describe("tellDispatchMode", () => {
  it("never interrupts a working agent", () => {
    expect(tellDispatchMode({ working: true, canSteer: true })).toBe("steer");
    expect(tellDispatchMode({ working: true, canSteer: false })).toBe("queue");
    expect(tellDispatchMode({ working: false, canSteer: true })).toBe("auto");
  });
});

describe("withAskRule", () => {
  it("adds a rule for the agent that the chat does not show", () => {
    const sent = withAskRule("Is it done?");
    expect(sent).toContain("Do not call T3 Code tools");
    expect(withoutAskRule(sent)).toBe("Is it done?");
    expect(withoutAskRule("Is it done?")).toBe("Is it done?");
  });
});
