import {
  DEFAULT_READ_ALOUD_SETTINGS,
  type ReadAloudSettings,
  type SpeechSynthesisCatalog,
} from "@t3tools/contracts/readAloud";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** How long a pause ends a turn. Shorter cuts people off while they look for a word. */
const END_PAUSE_MS = 1_400;
/** Sound must last this long to count as speech, so a click or a cough does not. */
const MIN_SPEECH_MS = 250;
/** With no speech at all the microphone closes instead of staying open. */
const GIVE_UP_MS = 12_000;

/**
 * Decides from microphone levels when the user finished talking. What counts as speech follows the
 * room: it must stand clear of the quietest level heard so far.
 */
export function createEndOfSpeech(startedAt: number) {
  let floor = Infinity;
  let peak = 0;
  let spokeMs = 0;
  let lastAt = startedAt;
  let lastSpeechAt: number | null = null;
  return (level: number, now: number): "listening" | "done" | "silence" => {
    const elapsed = Math.min(200, Math.max(0, now - lastAt));
    lastAt = now;
    floor = Math.min(floor, level);
    peak = Math.max(peak * 0.995, level);
    const speaking = level > Math.max(0.02, floor * 3, peak * 0.2);
    if (speaking) {
      spokeMs += elapsed;
      lastSpeechAt = now;
    }
    if (spokeMs >= MIN_SPEECH_MS && lastSpeechAt !== null)
      return now - lastSpeechAt >= END_PAUSE_MS ? "done" : "listening";
    return now - startedAt >= GIVE_UP_MS ? "silence" : "listening";
  };
}

/** Speech starts once this much is written, so the first words are not a lone "Sure." */
const MIN_CHUNK = 24;
/** The rest of a long reply stays on the screen. */
export const MAX_SPOKEN = 700;

/**
 * The end of what can be read now from `from`: whole sentences while the reply is still being
 * written, everything once it is complete. Null when there is nothing to read yet. The first
 * sentence goes out alone, because a short piece of speech is ready soonest.
 */
export function nextSpokenEnd(text: string, from: number, complete: boolean): number | null {
  if (from >= Math.min(text.length, MAX_SPOKEN)) return null;
  const fence = text.indexOf("```", from);
  // An open code block has no closing fence yet; read up to it and wait.
  const closed = fence === -1 || text.indexOf("```", fence + 3) !== -1;
  const readable = closed || complete ? text.length : fence;
  let end = -1;
  for (const match of text.slice(from, readable).matchAll(/[.!?…。！？]["”’)*_]*(?=\s)|\n+/g)) {
    const stop = from + match.index + match[0].length;
    if (stop > MAX_SPOKEN && end !== -1) break;
    end = stop;
    if (from === 0 && end >= MIN_CHUNK) break;
  }
  const first = from === 0 && end >= MIN_CHUNK;
  // The last sentence of a complete reply has no space after it.
  if (complete && !first && (end === -1 || readable <= MAX_SPOKEN)) end = readable;
  if (end <= from || (!complete && end - from < MIN_CHUNK)) return null;
  return text.slice(from, end).trim() ? end : null;
}

/**
 * The voice for talking: Pocket TTS on the thread's machine when it is installed, since it answers
 * fast without a cloud or a GPU. Otherwise the user's read-aloud voice, or null for none.
 */
export function talkVoice(input: {
  readonly catalog: SpeechSynthesisCatalog | null;
  readonly readAloud: ReadAloudSettings;
  readonly environmentId: EnvironmentId;
  readonly languages: ReadonlyArray<string>;
}): { readonly settings: ReadAloudSettings; readonly name: string } | null {
  const { readAloud } = input;
  const installed = (input.catalog?.models ?? []).filter(
    (model) => model.id.startsWith("pocket-tts-") && model.install?.state === "installed",
  );
  const pocket =
    installed.find((model) => model.id === readAloud.model) ??
    installed.find((model) => model.languages?.some((code) => input.languages.includes(code))) ??
    installed[0];
  if (pocket) {
    const voice = pocket.voices.includes(readAloud.voice) ? readAloud.voice : pocket.voices[0];
    return {
      name: pocket.name,
      settings: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider: "local",
        environmentId: input.environmentId,
        model: pocket.id,
        voice: voice ?? "",
        speed: readAloud.speed,
      },
    };
  }
  return readAloud.provider === "off" ? null : { settings: readAloud, name: "" };
}

/** The provider's own fast model for spoken replies, or null when it is off or already chosen. */
export function talkModel(input: {
  readonly fast: string | undefined;
  readonly selected: string;
  readonly available: ReadonlyArray<string>;
}): string | null {
  const { fast } = input;
  return fast !== undefined && fast !== input.selected && input.available.includes(fast)
    ? fast
    : null;
}
