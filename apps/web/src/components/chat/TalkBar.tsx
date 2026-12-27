import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { getSpeechSynthesisModels } from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react";
import { AudioLinesIcon, MicIcon, SendHorizontalIcon, XIcon, ZapIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { getClientSettings } from "../../hooks/useSettings";
import { preferredSpeechLanguages } from "../../speech/preferredSpeechLanguages";
import { readAloudController, warmReadAloud } from "../../speech/readAloud";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import {
  createEndOfSpeech,
  MAX_SPOKEN,
  nextSpokenEnd,
  talkVoice,
} from "../../speech/talkMode.logic";
import {
  type useEnvironmentSpeechInput,
  useVoiceTranscriptionDestination,
} from "../../speech/useEnvironmentSpeechInput";
import { useRetainedVoiceInputSession } from "../../speech/voiceInputSession";
import { useThreadVisibleTurnItems } from "../../state/entities";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { readPreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerDictationLevel } from "./ComposerSpeechButton";
import { VoiceWaveform } from "./VoiceInputPill";

type TalkPhase = "starting" | "listening" | "sending" | "thinking" | "speaking";

/** Turns with nothing heard before the microphone stays closed. */
const MAX_EMPTY_TURNS = 2;
/** A message the agent never picked up must not leave the talk waiting for good. */
const NO_REPLY_MS = 20_000;

/** Starts and ends talking: the user speaks, the agent's reply is read aloud, and the mic reopens. */
export function TalkButton(props: {
  readonly active: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const label = props.active ? gt`End talk` : gt`Talk with the agent`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={label}
          aria-pressed={props.active}
          disabled={props.disabled && !props.active}
          onClick={props.onToggle}
          className="shrink-0"
        />
      }
      label={label}
    >
      <AudioLinesIcon />
    </SharedTooltipTrigger>
  );
}

/**
 * One talk, mounted while it lasts. The turns alternate, so the microphone never hears the reply:
 * listen, send at a pause, read each finished sentence of the reply, listen again.
 */
export function TalkBar(props: {
  readonly threadRef: ScopedThreadRef;
  readonly ownerKey: string;
  readonly speech: ReturnType<typeof useEnvironmentSpeechInput>;
  /** The agent has a turn under way. */
  readonly running: boolean;
  /** A question or an approval that needs the screen. */
  readonly needsScreen: boolean;
  readonly modelName: string;
  /** Replies come from the provider's fast model; the user's own model returns at the end. */
  readonly fast: boolean;
  readonly canBeFast: boolean;
  readonly onFastChange: (fast: boolean) => void;
  readonly send: () => void;
  readonly onEnd: () => void;
}) {
  const gt = useGT();
  const { speech, running, threadRef } = props;
  const { environmentId } = threadRef;
  const items = useThreadVisibleTurnItems(threadRef);
  const { session } = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  const [phase, setPhase] = useState<TalkPhase>("starting");
  const [voice, setVoice] = useState<ReturnType<typeof talkVoice>>(null);
  const [level, setLevel] = useState(0);
  const emptyTurns = useRef(0);
  /** How much of each reply was read. Replies from before a message count as read. */
  const readTo = useRef(new Map<string, number>());
  const pumping = useRef(false);
  const ended = useRef(false);
  const mounted = useRef(false);
  const sentDuringRun = useRef(0);
  const sawWork = useRef(false);

  const replies = items.flatMap(({ item, visibility }) =>
    visibility === "local" && item.type === "assistant_message" ? [item] : [],
  );
  const end = useStableCallback((notice?: string) => {
    if (ended.current) return;
    ended.current = true;
    speech.cancel();
    readAloudController.stop();
    if (notice) toastManager.add({ type: "info", title: notice });
    props.onEnd();
  });
  const listen = useStableCallback(() => {
    if (ended.current) return;
    readAloudController.stop();
    setPhase("listening");
    void speech.start();
  });
  const markRead = () => {
    for (const reply of replies) readTo.current.set(reply.id, Infinity);
  };
  const finishTurn = useStableCallback(() => {
    if (phase !== "listening") return;
    // Only what the agent says from here on answers this message.
    markRead();
    sawWork.current = false;
    // The turn under way ends first, and the queued message starts another.
    sentDuringRun.current = running ? 2_000 : 150;
    setPhase("sending");
    props.send();
  });
  const heardNothing = useStableCallback(() => {
    emptyTurns.current += 1;
    if (emptyTurns.current >= MAX_EMPTY_TURNS) end(gt`I heard nothing, so I stopped listening.`);
    else listen();
  });

  const begin = useStableCallback((isCurrent: () => boolean) => {
    markRead();
    void loadVoice(environmentId).then((loaded) => {
      if (!isCurrent()) return;
      if (loaded === null) {
        end(gt`Choose a voice in Settings → Voice → Read aloud. Pocket TTS is a fast one.`);
        return;
      }
      warmReadAloud(loaded.settings);
      setVoice(loaded);
      listen();
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a talk lasts as long as its bar: mounting picks the voice and opens the microphone, unmounting closes both
  useEffect(() => {
    let current = true;
    mounted.current = true;
    begin(() => current);
    return () => {
      current = false;
      mounted.current = false;
      // Strict mode remounts at once; only a bar that stays away ends the talk.
      window.setTimeout(() => {
        if (!mounted.current) end();
      });
    };
  }, [begin, end]);

  const speechPhase = speech.state.phase;
  const onPause = useStableCallback((heard: boolean) => {
    if (heard) return finishTurn();
    speech.cancel();
    heardNothing();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- microphone levels arrive outside React and decide when the user finished
  useEffect(() => {
    if (phase !== "listening" || session === null || speechPhase !== "recording") return;
    const detect = createEndOfSpeech(performance.now());
    let answered = false;
    return session.subscribeLevel(() => {
      if (answered) return;
      const answer = detect(session.getLevelHistory().at(-1) ?? 0, performance.now());
      if (answer === "listening") return;
      answered = true;
      onPause(answer === "done");
    });
  }, [phase, session, speechPhase, onPause]);

  const onSpeechPhase = useStableCallback((next: typeof speechPhase, during: TalkPhase) => {
    if (during !== "sending" && during !== "listening") return;
    if (next === "error") {
      if (speech.state.errorCode === "no-speech") {
        speech.cancel();
        heardNothing();
      } else end(speech.state.error ?? gt`Voice input failed`);
    } else if (during === "sending" && next === "idle") {
      emptyTurns.current = 0;
      setPhase("thinking");
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the dictation session, which reports its result only through its state
  useEffect(() => onSpeechPhase(speechPhase, phase), [onSpeechPhase, speechPhase, phase]);

  const nextChunk = useStableCallback(() => {
    for (const reply of replies) {
      const from = readTo.current.get(reply.id) ?? 0;
      const to = nextSpokenEnd(reply.text, from, !reply.streaming);
      if (to === null) continue;
      readTo.current.set(reply.id, to);
      return { id: `talk:${reply.id}:${from}`, text: reply.text.slice(from, to), reply, to };
    }
    return null;
  });
  const pump = useStableCallback(async (settings: ReadAloudSettings) => {
    if (pumping.current) return;
    pumping.current = true;
    try {
      for (let chunk = nextChunk(); chunk !== null && !ended.current; chunk = nextChunk()) {
        setPhase("speaking");
        sawWork.current = true;
        const { reply, to } = chunk;
        const cut = !reply.streaming && to < reply.text.trimEnd().length && to >= MAX_SPOKEN / 2;
        if (cut) readTo.current.set(reply.id, Infinity);
        await readAloudController.start(
          chunk.id,
          cut ? `${chunk.text}\n\n${gt`The rest is on the screen.`}` : chunk.text,
          settings,
        );
        const result = readAloudController.getSnapshot();
        if (result.status === "error" && result.id === chunk.id) {
          end(result.error ?? gt`Could not read aloud`);
          return;
        }
      }
    } finally {
      pumping.current = false;
    }
    if (!ended.current) setPhase((current) => (current === "speaking" ? "thinking" : current));
  });

  const advance = useStableCallback(
    async (now: {
      phase: TalkPhase;
      voice: typeof voice;
      running: boolean;
      screen: boolean;
      /** Each new sentence arrives as new replies, which is what starts the pump again. */
      replies: typeof replies;
    }) => {
      if (now.voice === null || (now.phase !== "thinking" && now.phase !== "speaking")) return;
      if (now.running) sawWork.current = true;
      await pump(now.voice.settings);
      if (ended.current || pumping.current || now.phase !== "thinking") return;
      if (now.screen) {
        const text = gt`I need you on the screen.`;
        await readAloudController.start("talk:needs-screen", text, now.voice.settings);
        end();
      }
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- playback runs outside React, and new sentences start it
  useEffect(() => {
    void advance({ phase, voice, running, screen: props.needsScreen, replies });
  }, [advance, phase, voice, running, props.needsScreen, replies]);
  const replying = running || replies.some((reply) => reply.streaming);
  const reopen = useStableCallback(() => {
    if (phase === "thinking" && !pumping.current && !props.needsScreen) listen();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer reopens the microphone once the agent has finished, or when no turn started for the message
  useEffect(() => {
    if (phase !== "thinking" || replying) return;
    const timer = window.setTimeout(reopen, sawWork.current ? sentDuringRun.current : NO_REPLY_MS);
    return () => window.clearTimeout(timer);
  }, [phase, replying, reopen]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the playing audio's loudness, which only the player reports
  useEffect(
    () => (phase === "speaking" ? readAloudController.subscribeLevel(setLevel) : undefined),
    [phase],
  );
  const playback = useSyncExternalStore(
    readAloudController.subscribe,
    () => readAloudController.getSnapshot().status,
  );

  const label =
    phase === "starting"
      ? gt`Getting ready`
      : phase === "listening"
        ? speech.state.phase === "recording"
          ? gt`Listening`
          : gt`Opening the microphone`
        : phase === "speaking" && playback === "playing"
          ? gt`Speaking`
          : phase === "sending"
            ? gt`Sending`
            : gt`Thinking`;
  const busy = phase !== "speaking" && phase !== "listening";
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root role="toolbar" aria-label={gt`Talk`} data-testid="talk-bar">
        <ComposerBanner.Row>
          <ComposerBanner.Content className="gap-2">
            {busy ? <Spinner size="sm" aria-hidden /> : <AudioLinesIcon aria-hidden />}
            <span role="status" className="min-w-0 truncate font-medium">
              {label}
            </span>
            <span className="min-w-0 truncate text-muted-foreground">
              {[props.modelName, voice?.name].filter(Boolean).join(" · ")}
            </span>
          </ComposerBanner.Content>
          <ComposerBanner.Actions className="flex-nowrap">
            {props.canBeFast ? (
              <Toggle
                size="xs"
                pressed={props.fast}
                onPressedChange={props.onFastChange}
                aria-label={gt`Fast model`}
              >
                <ZapIcon />
                {gt`Fast`}
              </Toggle>
            ) : null}
            {phase === "listening" ? (
              <div className="flex w-24 items-center">
                <ComposerDictationLevel size="compact" ownerKey={props.ownerKey} live />
              </div>
            ) : (
              <div className="flex w-12 items-center">
                <VoiceWaveform level={phase === "speaking" ? level : 0} />
              </div>
            )}
            {phase === "listening" ? (
              <Button size="xs" variant="outline" onClick={finishTurn}>
                <SendHorizontalIcon />
                {gt`Send now`}
              </Button>
            ) : phase === "speaking" || phase === "thinking" ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  markRead();
                  listen();
                }}
              >
                <MicIcon />
                {gt`My turn`}
              </Button>
            ) : null}
            <Button size="icon-xs" variant="ghost" aria-label={gt`End talk`} onClick={() => end()}>
              <XIcon />
            </Button>
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

/** Pocket TTS on this machine first: a busy or slow remote one would keep the user waiting. */
async function loadVoice(threadEnvironmentId: EnvironmentId) {
  const primary = readPrimaryEnvironmentId();
  if (primary !== null && primary !== threadEnvironmentId) {
    const local = await loadVoiceOn(primary);
    if (local?.settings.provider === "local" && local.settings.environmentId === primary)
      return local;
  }
  return loadVoiceOn(threadEnvironmentId);
}

async function loadVoiceOn(environmentId: EnvironmentId) {
  const prepared = readPreparedConnection(environmentId);
  const catalog =
    prepared === null
      ? null
      : await runEnvironmentSpeech(getSpeechSynthesisModels(prepared, "local")).catch(() => null);
  return talkVoice({
    catalog,
    readAloud: getClientSettings().readAloud,
    environmentId,
    languages: preferredSpeechLanguages(),
  });
}
