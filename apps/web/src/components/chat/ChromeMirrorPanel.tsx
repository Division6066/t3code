import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import {
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
  turnItemOutputImages,
  turnItemOutputText,
} from "@t3tools/client-runtime/work-log/item-detail";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ProjectIconColor } from "@t3tools/contracts/project";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, GlobeIcon } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { cn } from "~/lib/utils";
import { PROJECT_ICON_COLORS } from "../../projectIconColors";
import {
  useDescendantSubagentShells,
  useQuietThreadShell,
  useQuietThreadShells,
  useQuietThreadVisibleTurnItems,
} from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { useTurnItemDetail } from "../../state/queries";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  chromeAction,
  chromeGroupColors,
  isChromeItem,
  mirroredThreadIds,
  readChromeTabs,
  takesScreenshot,
  type ChromeAction,
} from "./chromeMirror.logic";

type ToolItem = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;

/**
 * What agents see and do in the user's own Chrome: one tab group per agent, with its tabs, its
 * last screenshot and its last action. It shows what the agents' tools returned and never touches
 * the browser itself.
 */
export function ChromeMirrorPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const thread = useQuietThreadShell(threadRef);
  const subagents = useDescendantSubagentShells(threadRef);
  const threads = useQuietThreadShells().filter(
    (candidate) => candidate.environmentId === threadRef.environmentId,
  );
  const groupId = thread?.group?.id;
  const ids = mirroredThreadIds({
    openId: threadRef.threadId,
    subagentIds: subagents.map((subagent) => subagent.id),
    groupIds: threads.flatMap((candidate) =>
      groupId !== undefined && candidate.group?.id === groupId ? [candidate.id] : [],
    ),
    workingIds: threads.flatMap((candidate) =>
      resolveThreadListRowStatus(candidate) === "working" ? [candidate.id] : [],
    ),
  });
  const colors = chromeGroupColors(ids);
  return (
    <ScrollArea className="h-full" data-testid="chrome-mirror">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(20rem,100%),1fr))] items-start gap-3 p-3 [counter-reset:chrome-agent]">
        {ids.map((id) => (
          <ChromeAgent
            key={id}
            threadRef={scopeThreadRef(threadRef.environmentId, ThreadId.make(id))}
            isOpen={id === threadRef.threadId}
            color={colors.get(id)}
          />
        ))}
        <p className="hidden px-6 py-16 text-center text-sm text-muted-foreground only:block">
          <T>
            No agent has used your Chrome yet. When one does, its tab group and last screenshot show
            here.
          </T>
        </p>
      </div>
    </ScrollArea>
  );
}

function useToolDetail(environmentId: EnvironmentId, item: ToolItem | null): ToolItem | null {
  const detail = useTurnItemDetail(
    item !== null && turnItemNeedsDetailFetch(item)
      ? {
          environmentId,
          threadId: item.threadId,
          itemId: item.id,
          revision: turnItemDetailRevision(item),
        }
      : null,
  );
  const fetched = detail.data?.item;
  return fetched?.type === "dynamic_tool" ? fetched : null;
}

function ChromeAgent(props: {
  readonly threadRef: ScopedThreadRef;
  readonly isOpen: boolean;
  readonly color: ProjectIconColor | undefined;
}) {
  const { threadRef } = props;
  const { environmentId } = threadRef;
  const gt = useGT();
  const navigate = useNavigate();
  const thread = useQuietThreadShell(threadRef);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId);
  const items = useQuietThreadVisibleTurnItems(threadRef);
  const steps = items.flatMap(({ item, visibility }) =>
    visibility === "local" && isChromeItem(item as OrchestrationV2TurnItem)
      ? [item as ToolItem]
      : [],
  );
  const last = steps.at(-1) ?? null;
  const done = steps.filter((step) => step.status === "completed");
  const lastDone = done.at(-1) ?? null;
  const shot = done.findLast(takesScreenshot) ?? null;
  const lastDetail = useToolDetail(environmentId, lastDone);
  const shotDetail = useToolDetail(environmentId, shot);
  if (last === null || thread === null) return null;

  const tabs =
    readChromeTabs(lastDetail && turnItemOutputText(lastDetail)) ??
    readChromeTabs(shotDetail && turnItemOutputText(shotDetail));
  const activeTab = tabs?.tabs.find((tab) => tab.id === tabs.activeId) ?? tabs?.tabs[0];
  const image = shotDetail === null ? undefined : turnItemOutputImages(shotDetail).at(-1);
  const working = resolveThreadListRowStatus(thread) === "working";
  const provider = providers?.find((entry) => entry.instanceId === thread.providerInstanceId);
  const agent =
    provider?.displayName ?? (provider && PROVIDER_DISPLAY_NAMES[provider.driver]) ?? gt`Agent`;
  const color = PROJECT_ICON_COLORS.find((entry) => entry.value === props.color);
  return (
    <section
      data-testid="chrome-mirror-agent"
      aria-label={gt`${{ agent }} in Chrome: ${{ title: thread.title }}`}
      className="overflow-hidden rounded-lg border border-border bg-card [counter-increment:chrome-agent]"
    >
      <header className="flex items-center gap-2 px-2.5 py-2">
        <span
          aria-hidden
          className={cn("size-2.5 shrink-0 rounded-full", color?.swatchClassName)}
        />
        <h3
          className="min-w-0 flex-1 truncate text-sm font-medium"
          dir={textDirection(thread.title)}
        >
          <span className="after:content-['_W'_counter(chrome-agent)_'_–_']">{agent}</span>
          {thread.title}
        </h3>
        <span
          className={cn(
            "shrink-0 text-xs",
            working ? "text-info-foreground" : "text-muted-foreground",
          )}
        >
          {working ? <T>In use</T> : <T>Finished</T>}
        </span>
        {props.isOpen ? null : (
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Open this thread`}
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(threadRef),
                  })
                }
              >
                <ArrowUpRightIcon />
              </Button>
            }
            label={gt`Open this thread`}
          />
        )}
      </header>
      {tabs === null ? null : (
        <ul className="flex gap-1 overflow-x-auto border-t border-border/60 bg-muted/40 px-2 pt-1.5">
          {tabs.tabs.map((tab) => (
            <li
              key={tab.id}
              aria-current={tab.id === activeTab?.id || undefined}
              className={cn(
                "max-w-44 min-w-0 truncate rounded-t-md px-2 py-1 text-xs",
                tab.id === activeTab?.id
                  ? "bg-card font-medium text-foreground"
                  : "text-muted-foreground",
              )}
              dir={textDirection(tab.title)}
            >
              {tab.title}
            </li>
          ))}
        </ul>
      )}
      {activeTab === undefined ? null : (
        <p className="flex items-center gap-1.5 border-b border-border/60 px-2.5 py-1 text-xs text-muted-foreground">
          <GlobeIcon aria-hidden className="size-3 shrink-0" />
          <span className="min-w-0 truncate" dir="ltr">
            {shownAddress(activeTab.url)}
          </span>
        </p>
      )}
      {image === undefined ? (
        <p className="border-t border-border/60 px-2.5 py-6 text-center text-xs text-muted-foreground">
          <T>No screenshot yet</T>
        </p>
      ) : (
        <ChromeScreenshot environmentId={environmentId} resource={image} />
      )}
      <footer className="flex items-center gap-2 border-t border-border/60 px-2.5 py-1.5 text-xs">
        <span className="min-w-0 flex-1 truncate" dir="auto">
          <ActionLabel action={chromeAction(last)} />
        </span>
        {shot === null ? null : (
          <span className="shrink-0 text-muted-foreground">
            <T>Screenshot</T> <RelativeTime timestamp={DateTime.formatIso(shot.updatedAt)} />
          </span>
        )}
      </footer>
    </section>
  );
}

/** The agent's last picture of the page. The one before stays up until the next has a URL. */
function ChromeScreenshot(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: ReturnType<typeof turnItemOutputImages>[number];
}) {
  const gt = useGT();
  const state = useAssetUrlState(props.environmentId, props.resource);
  const [shown, setShown] = useState<string | null>(null);
  if (state._tag === "Success" && state.url !== shown) setShown(state.url);
  if (shown === null) return <div className="aspect-video bg-muted/40" />;
  return (
    <img src={shown} alt={gt`The page as the agent last saw it`} className="block h-auto w-full" />
  );
}

/** Site and path only: queries can carry tokens, and this panel gets screen-shared. */
function shownAddress(url: string): string {
  try {
    const { host, pathname, protocol } = new URL(url);
    return protocol.startsWith("http") ? `${host}${pathname === "/" ? "" : pathname}` : url;
  } catch {
    return url;
  }
}

function ActionLabel({ action }: { readonly action: ChromeAction }) {
  const gt = useGT();
  switch (action.kind) {
    case "said":
      return action.text;
    case "opened":
      return gt`Opened ${{ host: action.host }}`;
    case "looked":
      return gt`Looked at the page`;
    case "clicked":
      return gt`Clicked on the page`;
    case "typed":
      return gt`Typed on the page`;
    case "scrolled":
      return gt`Scrolled the page`;
    case "read":
      return gt`Read the page`;
    case "other":
      return gt`Used Chrome`;
  }
}
