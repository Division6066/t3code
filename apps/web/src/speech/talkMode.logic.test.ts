import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_READ_ALOUD_SETTINGS,
  EMPTY_SPEECH_SYNTHESIS_CATALOG,
} from "@t3tools/contracts/readAloud";
import { describe, expect, it } from "vite-plus/test";

import {
  createEndOfSpeech,
  MAX_SPOKEN,
  nextSpokenEnd,
  talkModel,
  talkVoice,
} from "./talkMode.logic";

/** Feeds 20 levels a second and returns when, in ms, the detector gave its answer. */
function run(levels: ReadonlyArray<readonly [ms: number, level: number]>) {
  const detect = createEndOfSpeech(0);
  let now = 0;
  for (const [ms, level] of levels) {
    for (const until = now + ms; now < until;) {
      now += 50;
      const answer = detect(level, now);
      if (answer !== "listening") return { answer, now };
    }
  }
  return { answer: "listening", now };
}

describe("createEndOfSpeech", () => {
  it("waits through a thinking pause and ends after a real one", () => {
    const result = run([
      [500, 0.005],
      [900, 0.3],
      [1_000, 0.006],
      [800, 0.25],
      [3_000, 0.006],
    ]);
    expect(result.answer).toBe("done");
    expect(result.now).toBeGreaterThan(4_500);
  });
  it("ends in a noisy room too", () => {
    expect(
      run([
        [500, 0.05],
        [1_000, 0.4],
        [2_000, 0.05],
      ]).answer,
    ).toBe("done");
  });
  it("does not take a click for speech, and closes the microphone when nobody talks", () => {
    const result = run([
      [500, 0.005],
      [50, 0.6],
      [20_000, 0.005],
    ]);
    expect(result).toEqual({ answer: "silence", now: 12_000 });
  });
});

describe("nextSpokenEnd", () => {
  it("reads whole sentences while the reply is being written", () => {
    const text = "The payment form is ready. One test fa";
    expect(text.slice(0, nextSpokenEnd(text, 0, false)!)).toBe("The payment form is ready.");
    expect(nextSpokenEnd(text, 26, false)).toBeNull();
    expect(nextSpokenEnd(text, 26, true)).toBe(text.length);
  });
  it("waits for more than a lone word", () => {
    expect(nextSpokenEnd("Sure. I will", 0, false)).toBeNull();
  });
  it("stops before a code block that is still open", () => {
    const text = "Here is the change you asked for.\n```ts\nconst a = 1. \n";
    expect(text.slice(0, nextSpokenEnd(text, 0, false)!)).not.toContain("const");
  });
  it("starts with the first sentence alone, then reads all that is ready", () => {
    const text = "The payment form is ready. One test failed. I am fixing it now. ";
    const first = nextSpokenEnd(text, 0, true)!;
    expect(text.slice(0, first)).toBe("The payment form is ready.");
    expect(nextSpokenEnd(text, first, false)).toBe(text.length - 1);
  });
  it("leaves the rest of a long reply on the screen", () => {
    const text = "This is one sentence of a long reply. ".repeat(60);
    const end = nextSpokenEnd(text, 37, true)!;
    expect(end).toBeLessThanOrEqual(MAX_SPOKEN);
    expect(text.slice(0, end).endsWith(".")).toBe(true);
    expect(nextSpokenEnd(text, MAX_SPOKEN, true)).toBeNull();
  });
});

describe("talkVoice", () => {
  const environmentId = EnvironmentId.make("machine");
  const model = (id: string, code: string, state: "installed" | "downloadable") => ({
    id,
    name: id,
    voices: ["Alba", "Jane"],
    languages: [code],
    install: { state, size: 1 },
  });
  const pick = (models: ReturnType<typeof model>[], readAloud = DEFAULT_READ_ALOUD_SETTINGS) =>
    talkVoice({
      catalog: { ...EMPTY_SPEECH_SYNTHESIS_CATALOG, models },
      readAloud,
      environmentId,
      languages: ["en"],
    });
  it("prefers an installed Pocket TTS in the user's language", () => {
    expect(
      pick([
        model("pocket-tts-french", "fr", "installed"),
        model("pocket-tts-english", "en", "installed"),
      ])?.settings,
    ).toMatchObject({ provider: "local", environmentId, model: "pocket-tts-english" });
  });
  it("falls back to the read-aloud voice, or none", () => {
    const system = { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system" as const };
    expect(pick([model("pocket-tts-english", "en", "downloadable")], system)?.settings).toBe(
      system,
    );
    expect(pick([])).toBeNull();
  });
});

describe("talkModel", () => {
  it("switches only to a fast model the provider offers", () => {
    expect(talkModel({ fast: "small", selected: "big", available: ["big", "small"] })).toBe(
      "small",
    );
    expect(talkModel({ fast: "small", selected: "big", available: ["big"] })).toBeNull();
    expect(talkModel({ fast: "small", selected: "small", available: ["small"] })).toBeNull();
  });
});
