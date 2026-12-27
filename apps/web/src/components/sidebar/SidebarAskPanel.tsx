import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import {
  resolveThreadProviderSession,
  threadCanSteer,
} from "@t3tools/client-runtime/state/thread-workflows";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpIcon, MessageCircleQuestionIcon, PanelRightIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { newMessageId, randomUUID } from "~/lib/utils";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  useQuietThreadShell,
  useThreadProjection,
  useThreadVisibleTurnItems,
} from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { textDirection } from "../../textDirection";
import ChatMarkdown from "../ChatMarkdown";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { useSideChat } from "../chat/useSideChat";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import {
  chatForQuestion,
  tellDispatchMode,
  useAskThreadStore,
  withAskRule,
  withoutAskRule,
  type AskedChat,
} from "./askThreadStore";

const NO_CHATS: ReadonlyArray<AskedChat> = [];
// Asking only reads the thread, so anything the answer would change waits for approval.
const ASK_RUNTIME_MODE = "approval-required" as const;

/** One-press questions. The chat shows the short label; the agent reads the full question. */
function useStarters() {
  const gt = useGT();
  return [
    {
      label: gt`Summary`,
      question: gt`Summarize this thread in three short sentences: the goal, what is done, and what is left.`,
    },
    {
      label: gt`Right now?`,
      question: gt`In two short sentences, what is the agent in this thread doing right now, and why?`,
    },
    {
      label: gt`Need me?`,
      question: gt`Does this thread need anything from me? Answer yes or no first, then the one thing to do.`,
    },
  ];
}

/** The sidebar's chat about one thread. It stays put while the main view shows something else. */
export function SidebarAskPanel(props: {
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const target = useAskThreadStore((state) => state.target);
  if (target === null) return null;
  return (
    <AskPanel key={scopedThreadKey(target)} target={target} onOpenThread={props.onOpenThread} />
  );
}

function AskPanel({
  target,
  onOpenThread,
}: {
  readonly target: ScopedThreadRef;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const close = useAskThreadStore((state) => state.close);
  const chats = useAskThreadStore(
    (state) => state.chatsByThread[scopedThreadKey(target)] ?? NO_CHATS,
  );
  const thread = useQuietThreadShell(target);
  const projection = useThreadProjection(target)?.projection ?? null;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"ask" | "tell" | null>(null);
  const [notice, setNotice] = useState<{ readonly text: string; readonly error?: boolean } | null>(
    null,
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const status = thread === null ? "ready" : resolveThreadListRowStatus(thread);
  const working = status === "working" || status === "waiting" || status === "preparing";
  const seen = `${thread?.latestRun?.runId ?? ""}:${status}:${thread?.updatedAt ?? ""}`;
  const fail = (message: string) => setNotice({ text: message, error: true });

  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const sideChat = useSideChat({
    threadRef: thread === null ? null : target,
    readSettings: () => ({
      runtimeMode: ASK_RUNTIME_MODE,
      modelSelection: thread?.modelSelection,
    }),
    show: (parentRef, threadId) =>
      useAskThreadStore.getState().addChat(parentRef, { threadId, readAt: Date.now(), seen }),
    onError: fail,
  });
  const send = async (
    ref: ScopedThreadRef,
    message: string,
    dispatchMode: "auto" | "steer" | "queue",
    runtimeMode: typeof ASK_RUNTIME_MODE | NonNullable<typeof thread>["runtimeMode"],
  ) => {
    const result = await startTurn({
      environmentId: ref.environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        threadId: ref.threadId,
        message: { messageId: newMessageId(), role: "user", text: message, attachments: [] },
        runtimeMode,
        interactionMode: "default",
        createdAt: new Date().toISOString(),
        dispatchMode,
      },
    });
    if (result._tag !== "Failure") return true;
    if (!isAtomCommandInterrupted(result))
      fail(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Could not send the message.`,
      );
    return false;
  };
  const ask = useStableCallback(async (question: string, aboutNow: boolean) => {
    if (busy !== null || question.length === 0 || thread === null) return;
    setBusy("ask");
    setNotice(null);
    const chat = chatForQuestion(chats, seen, aboutNow);
    const sent =
      chat === null
        ? await sideChat.open({
            text: withAskRule(question),
            attachments: [],
            titleSeed: question,
            draftAttachments: [],
          })
        : await send(
            scopeThreadRef(target.environmentId, chat.threadId),
            withAskRule(question),
            "auto",
            ASK_RUNTIME_MODE,
          );
    setBusy(null);
    if (sent && !aboutNow) setText("");
  });
  const tell = useStableCallback(async () => {
    const message = text.trim();
    if (busy !== null || message.length === 0 || thread === null) return;
    const dispatchMode = tellDispatchMode({
      working,
      canSteer:
        // Providers without live steering restart the turn for a steer, which stops the agent.
        projection !== null &&
        resolveThreadProviderSession(projection)?.capabilities.turns.supportsActiveSteering ===
          true &&
        threadCanSteer(projection, {
          compactCommandIsActive: false,
          compactionRunning: false,
          activeRunId: thread.runtime?.activeRunId,
        }),
    });
    setBusy("tell");
    setNotice(null);
    const sent = await send(target, message, dispatchMode, thread.runtimeMode);
    setBusy(null);
    if (!sent) return;
    setText("");
    setNotice({
      text:
        dispatchMode === "steer"
          ? gt`Sent to the agent. It keeps working.`
          : dispatchMode === "queue"
            ? gt`Queued. The agent reads it when this turn ends.`
            : gt`Sent to the agent.`,
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening the chat from a row is a request to type in it
  useEffect(() => inputRef.current?.focus({ preventScroll: true }), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the newest answer in view as it streams into the short panel
  useEffect(() => {
    const list = scrollRef.current;
    if (!list?.firstElementChild) return;
    return observeResize(list.firstElementChild, () => list.scrollTo({ top: list.scrollHeight }));
  }, []);

  const title = thread?.title ?? gt`Thread unavailable`;
  const starters = useStarters();
  return (
    <section
      aria-label={gt`Chat about ${{ title }}`}
      data-testid="sidebar-ask-panel"
      className="mx-2 mb-1 flex max-h-[55%] shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // Unhandled, Escape would go on to stop the open thread's agent.
        event.preventDefault();
        close();
      }}
    >
      <header className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border/60 pr-1 pl-2.5">
        <MessageCircleQuestionIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
        <button
          type="button"
          className="min-w-0 flex-1 cursor-pointer truncate text-left text-xs font-medium"
          dir={textDirection(title)}
          onClick={() => onOpenThread(target)}
        >
          {title}
        </button>
        {working ? <Spinner size="xs" aria-label={gt`The agent is working`} /> : null}
        <Button variant="ghost-muted" size="icon-xs" aria-label={gt`Close chat`} onClick={close}>
          <XIcon />
        </Button>
      </header>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="flex flex-col gap-2 px-2.5 py-2">
          {chats.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>Ask about this thread. The agent keeps working and does not see your question.</T>
            </p>
          ) : (
            chats.map((chat) => (
              <AskedChatMessages
                key={chat.threadId}
                parentRef={target}
                chat={chat}
                onOpenThread={onOpenThread}
              />
            ))
          )}
          {notice ? (
            <p
              role="status"
              className={
                notice.error ? "text-xs text-destructive" : "text-xs text-success-foreground"
              }
            >
              {notice.text}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 border-t border-border/60 p-2">
        <div className="flex gap-1">
          {starters.map((starter) => (
            <Button
              key={starter.label}
              size="xs"
              variant="outline"
              className="min-w-0 flex-1"
              disabled={busy !== null || thread === null}
              onClick={() => void ask(starter.question, true)}
            >
              {starter.label}
            </Button>
          ))}
        </div>
        <Textarea
          ref={inputRef}
          size="sm"
          rows={2}
          value={text}
          aria-label={gt`Message`}
          placeholder={gt`Ask a question, or tell the agent something`}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void ask(text.trim(), false);
          }}
        />
        <div className="flex items-center gap-1">
          <SharedTooltipTrigger
            render={
              <Button
                size="xs"
                variant="ghost"
                disabled={busy !== null || text.trim().length === 0}
                onClick={() => void tell()}
              >
                <T>Tell the agent</T>
              </Button>
            }
            label={gt`Sends this to the agent without stopping it.`}
          />
          <Button
            size="xs"
            className="ml-auto"
            disabled={busy !== null || text.trim().length === 0}
            onClick={() => void ask(text.trim(), false)}
          >
            {busy === "ask" ? <Spinner size="xs" aria-hidden /> : <ArrowUpIcon />}
            <T>Ask</T>
          </Button>
        </div>
      </div>
    </section>
  );
}

function AskedChatMessages(props: {
  readonly parentRef: ScopedThreadRef;
  readonly chat: AskedChat;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const starters = useStarters();
  const { chat, parentRef } = props;
  const chatRef = scopeThreadRef(parentRef.environmentId, chat.threadId);
  const shell = useQuietThreadShell(chatRef);
  const items = useThreadVisibleTurnItems(chatRef);
  const chatProjection = useThreadProjection(chatRef)?.projection ?? null;
  const approvals =
    chatProjection === null ? [] : derivePendingThreadRequests(chatProjection).approvals;
  // The side chat also lists the thread it started from; only its own messages belong here.
  const messages = items.flatMap(({ item, visibility }) =>
    visibility === "local" &&
    ((item.type === "user_message" && item.createdBy === "user") ||
      item.type === "assistant_message") &&
    item.text.trim().length > 0
      ? [item]
      : [],
  );
  const openChat = () => {
    props.onOpenThread(parentRef);
    useRightPanelStore.getState().openThread(parentRef, chat.threadId);
  };
  const status = shell === null ? "ready" : resolveThreadListRowStatus(shell);
  const needsUser = status === "approval" || status === "input";
  // Until the first words arrive, however long the side chat takes to start.
  const reading =
    status === "working" ||
    (!needsUser && status !== "failed" && messages.at(-1)?.type !== "assistant_message");
  const readAt = new Date(chat.readAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <>
      {messages.map((message) =>
        message.type === "user_message" ? (
          <p
            key={message.id}
            dir="auto"
            className="ml-4 self-end rounded-md bg-muted px-2 py-1 text-xs wrap-anywhere"
          >
            {starters.find((starter) => starter.question === withoutAskRule(message.text))?.label ??
              withoutAskRule(message.text)}
          </p>
        ) : (
          <ChatMarkdown
            key={message.id}
            className="text-sm"
            text={message.text}
            cwd={undefined}
            isStreaming={message.streaming}
          />
        ),
      )}
      {shell === null
        ? null
        : approvals.map((approval) => (
            <ChildApproval
              key={approval.requestId}
              entry={{ thread: chatRef, title: shell.title, approval }}
              onOpenThread={openChat}
            />
          ))}
      {reading ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner size="xs" aria-hidden />
          <T>Reading the thread…</T>
        </p>
      ) : null}
      <p className="flex items-center gap-1 text-2xs text-muted-foreground">
        {gt`Read the thread at ${{ time: readAt }}`}
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-micro"
              aria-label={gt`Open as side chat`}
              onClick={openChat}
            >
              <PanelRightIcon />
            </Button>
          }
          label={needsUser ? gt`This answer needs your approval. Open it.` : gt`Open as side chat`}
        />
        {needsUser ? (
          <span className="text-warning-foreground">
            <T>Needs approval</T>
          </span>
        ) : null}
      </p>
    </>
  );
}
