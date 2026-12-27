import { Fragment, useState, type ReactNode, type Ref } from 'react';
import { Menu, Popover, Text } from 'react-aria-components';
import { ChevronDownIcon } from 'lucide-react';
import {
  useApp,
  useAppState,
  useContexts,
  usePodContexts,
  useSdkLocale,
  type ContextFilter,
  type PodContextChoice,
  type PodContextGroup,
} from '@sempods/app-sdk/react';
import { Badge } from '../components/badge.js';
import { Button } from '../components/button.js';
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/dropdown-menu.js';
import { useAdapterTexts, type AdapterTexts } from './texts.js';

/**
 * The app's own wording, already in its current language. Each one replaces
 * a generic message that says "context", so an app can name its Contexts
 * ("Liste", "Listen") with the gender and plural its language needs; an
 * omitted one keeps the adapter's English or German default.
 */
export interface ContextSwitchTexts {
  /** Sharing on a Pod that shares no readable Context, e.g. "Share lists …". */
  readonly shareContexts?: string;
  /** The trigger's second line while nothing is selected. */
  readonly chooseContext?: string;
  /** With `filter`: the first entry, and the trigger while it is chosen. */
  readonly allContexts?: string;
  /** With `filter`: the chosen Context cannot be read; all show again. */
  readonly contextGone?: string;
  /** A Pod whose Contexts are still loading. */
  readonly contextsLoading?: string;
  /** A Pod whose Contexts could not be loaded. */
  readonly contextsFailed?: string;
  /** A ready Pod that shares no readable Context. */
  readonly contextsEmpty?: string;
  /** A retained Context that cannot be selected now. */
  readonly switchUnavailable?: string;
  /** A sharing or sign-in action that did not complete. */
  readonly actionNotCompleted?: string;
  /** The menu without any connected Pod. */
  readonly noPods?: string;
}

export interface ContextSwitchProps {
  /** App name; kept as an h1 for screen readers when a Context is selected. */
  readonly title: string;
  /** The app's word for a Context, for example "List". Defaults to "Context". */
  readonly label?: string;
  /** Decorative app icon beside the Context name. */
  readonly icon?: ReactNode;
  /**
   * Optional configured Pod names, keyed by exact Pod URL; no extra requests.
   * With `filter`, pass them to `useContextFilter` instead.
   */
  readonly podNames?: Readonly<Record<string, string>>;
  /**
   * A view-only choice from `useContextFilter`: adds **All** as the first entry
   * and only filters the view. Without it, the chooser selects the Context the
   * app works in. Keep it given or omitted for the component's lifetime.
   */
  readonly filter?: ContextFilter;
  /**
   * The app's word for its Contexts in the adapter's messages; recovery and
   * Pod feedback stay the adapter's.
   */
  readonly texts?: ContextSwitchTexts;
  /**
   * Opens the app's management of Pods and access, usually by setting `open`
   * of `AppAccess`. Adds the menu's last entry, named by the SDK's
   * `controls.dataAccess`, whatever the Pods' state; it does nothing else.
   * Leave the same entry out of the app's `HeaderMenu` then.
   */
  readonly onManage?: () => void;
  /**
   * The chooser's button. With `onManage`, pass the same ref as `focusTarget`
   * to `AppAccess`: the entry is gone by the time management closes, so focus
   * needs the button to return to.
   */
  readonly ref?: Ref<HTMLButtonElement>;
}

/**
 * The standard chooser for an app working in one Context at a time. Mount it
 * outside TargetScreen, alongside AppAccess, which owns changing what is
 * shared, connecting Pods and signing out. It groups by Pod, marks read-only
 * Contexts, keeps the selection's check separate, offers each Pod's own
 * recovery and sharing only where that Pod shares nothing readable, and uses
 * the SDK's guarded actions. With `onManage` its menu ends with the way to
 * management. Like useContexts, it initially selects the active
 * Pod's first writable, else readable Context when none was remembered or
 * configured.
 * It reads no data beyond the hooks' bounded catalogue/label demand.
 *
 * With `filter` it is the same chooser for a view that combines Contexts: all
 * of them or one. It then selects no Context and no Pod.
 */
export function ContextSwitch({
  filter,
  podNames,
  ...props
}: ContextSwitchProps) {
  return filter ? (
    <FilterSwitch {...props} filter={filter} />
  ) : (
    <TargetSwitch {...props} {...(podNames ? { podNames } : {})} />
  );
}

type Look = Omit<ContextSwitchProps, 'podNames' | 'filter'>;

/** Selects the Context the app works in, under the SDK's leave guards. */
function TargetSwitch({
  podNames,
  ...look
}: Look & Pick<ContextSwitchProps, 'podNames'>) {
  const lists = usePodContexts(podNames ? { podNames } : {});
  // Selects the first writable, else readable Context when none is known.
  useContexts();
  const t = withTexts(useAdapterTexts(), look.texts);
  const { selected } = lists;
  return (
    <SwitchMenu
      {...look}
      pods={lists.pods}
      selected={selected}
      idle={{ name: look.title, line: t.chooseContext }}
      choose={async (choice) => {
        const result = await lists.select(choice);
        if (result.kind === 'blocked') return t.switchBlocked;
        if (result.kind === 'unavailable') return t.switchUnavailable;
        return null;
      }}
    />
  );
}

/** Filters a combined view; the write target and the active Pod stay. */
function FilterSwitch({
  filter,
  ...look
}: Look & { readonly filter: ContextFilter }) {
  const t = withTexts(useAdapterTexts(), look.texts);
  return (
    <SwitchMenu
      {...look}
      pods={filter.sources.pods}
      selected={filter.chosen}
      idle={
        filter.waiting
          ? { name: look.title, line: t.contextsLoading }
          : { name: t.allContexts }
      }
      all={{
        label: t.allContexts,
        chosen: !filter.waiting && !filter.chosen,
        choose: () => filter.choose(null),
      }}
      choose={(choice) => {
        filter.choose(choice);
        return Promise.resolve(null);
      }}
      status={filter.gone ? t.contextGone : ''}
    />
  );
}

/** The trigger and its menu, whatever a choice does. */
function SwitchMenu({
  title,
  label,
  icon,
  texts,
  onManage,
  ref,
  pods,
  selected,
  idle,
  all,
  choose,
  status: announced,
}: Look & {
  readonly pods: readonly PodContextGroup[];
  readonly selected: PodContextChoice | null;
  /** The trigger without a selected Context. */
  readonly idle: { readonly name: string; readonly line?: string };
  /** A first entry apart from the Pods; every listed Context can be chosen. */
  readonly all?: {
    readonly label: string;
    readonly chosen: boolean;
    readonly choose: () => void;
  };
  /** Resolves with why nothing was chosen, or `null`. */
  readonly choose: (choice: PodContextChoice) => Promise<string | null>;
  /** A polite announcement under the trigger; `''` for none now. */
  readonly status?: string;
}) {
  const actions = useApp();
  const { signIn } = useAppState();
  const { messages, error } = useSdkLocale();
  const t = withTexts(useAdapterTexts(), texts);
  const noun = label ?? t.context;
  // With one Pod its name says nothing to choose between; the accessible name
  // keeps it.
  const subtitle = selected
    ? pods.length > 1
      ? selected.podLabel
      : undefined
    : idle.line;
  const shareLabel = t.shareContexts;
  // Loading or failure is not an empty grant: only a loaded Pod offers it.
  const shareEmpty = (pod: PodContextGroup) =>
    signIn !== 'none' && pod.status === 'ready' && pod.choices.length === 0;
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (action: () => Promise<void>) => {
    setProblem(null);
    try {
      await action();
    } catch (cause) {
      setProblem(error(cause));
    }
  };
  const select = (choice: PodContextChoice) =>
    void run(async () => setProblem(await choose(choice)));
  // A filter can show what a selection cannot take right now.
  const available = (choice: PodContextChoice) =>
    all !== undefined || choice.selectable;
  const status = (pod: PodContextGroup) => {
    switch (pod.status) {
      case 'failed':
        return t.contextsFailed;
      case 'unknown':
      case 'loading':
        return t.contextsLoading;
      case 'restoring':
        return t.podRestoring;
      case 'leaving':
        return t.podLeaving;
      case 'signed-out':
      case 'ended':
        return t.podSignedOut;
      case 'ready':
        return pod.choices.length === 0 ? t.contextsEmpty : null;
    }
  };
  const shareItem = (pod: PodContextGroup) => (
    <DropdownMenuItem
      key={`share:${pod.connectionId}`}
      id={`share:${pod.connectionId}`}
      textValue={`${shareLabel}: ${pod.label}`}
      aria-label={`${shareLabel}: ${pod.label}`}
      className="min-h-11 px-4 py-2"
      onAction={() =>
        void run(async () => {
          // The Pod shows its consent page even when it could reuse the grant.
          if (
            !(await actions.authorize(pod.connectionId, {
              intent: 'change-sharing',
            }))
          )
            setProblem(t.actionNotCompleted);
        })
      }
    >
      <Text
        slot="label"
        className="sr-only"
      >{`${shareLabel}: ${pod.label}`}</Text>
      <span aria-hidden="true" className="min-w-0 wrap-anywhere">
        {shareLabel}
      </span>
    </DropdownMenuItem>
  );
  // The qualifier tells equal names within one Pod apart, more quietly.
  const contextText = (choice: PodContextChoice) =>
    choice.qualifier ? (
      <>
        {choice.contextLabel}
        <span className="font-normal text-muted-foreground">
          {` · ${choice.qualifier}`}
        </span>
      </>
    ) : (
      choice.contextLabel
    );
  const permission = (writable: boolean) =>
    writable ? messages.controls.canChange : messages.controls.canRead;
  return (
    <div className="grid min-w-0 max-w-full gap-1" data-slot="context-switch">
      <h1 className="sr-only">{title}</h1>
      <DropdownMenuTrigger>
        <Button
          ref={ref}
          variant="ghost"
          className="h-16 w-fit min-w-11 max-w-full justify-start gap-2 rounded-xl px-4 text-start whitespace-normal"
          aria-label={
            selected
              ? `${noun}: ${selected.label} · ${selected.podLabel}`
              : `${noun}: ${idle.name}`
          }
        >
          {icon && (
            <span
              aria-hidden="true"
              className={`flex size-10 shrink-0 items-center justify-center overflow-hidden text-4xl/none [&_svg]:size-full! [&_img]:size-full [&_img]:object-contain ${subtitle ? 'translate-y-[2px]' : ''}`}
            >
              {icon}
            </span>
          )}
          <span className="grid min-w-0">
            <span className="flex min-w-0 items-center gap-1">
              <span className="truncate text-lg font-semibold">
                {selected ? contextText(selected) : idle.name}
              </span>
              <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0" />
            </span>
            {subtitle && (
              <span className="truncate text-xs font-normal text-muted-foreground">
                {subtitle}
              </span>
            )}
          </span>
        </Button>
        <Popover
          placement="bottom start"
          offset={6}
          className="z-50 w-88 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl bg-popover p-2 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none"
        >
          <Menu aria-label={noun} className="outline-none">
            {all && pods.length > 0 && (
              <DropdownMenuGroup
                aria-label={noun}
                selectionMode="single"
                selectedKeys={all.chosen ? ['all'] : []}
              >
                <DropdownMenuItem
                  id="all"
                  textValue={all.label}
                  onAction={() => {
                    setProblem(null);
                    all.choose();
                  }}
                  className={`${choiceClass} px-2`}
                >
                  <Text slot="label" className="min-w-0 flex-1 wrap-anywhere">
                    {all.label}
                  </Text>
                </DropdownMenuItem>
              </DropdownMenuGroup>
            )}
            {pods.map((pod) => (
              <Fragment key={pod.connectionId}>
                {pod.choices.length > 0 && (
                  <DropdownMenuGroup
                    className="mt-2 first:mt-0"
                    selectionMode="single"
                    selectedKeys={
                      selected?.connectionId === pod.connectionId
                        ? [selected.key]
                        : []
                    }
                  >
                    <DropdownMenuLabel className="px-2 py-1 wrap-anywhere">
                      {pod.label}
                    </DropdownMenuLabel>
                    {pod.choices.map((choice) => (
                      <DropdownMenuItem
                        key={choice.key}
                        id={choice.key}
                        textValue={choice.label}
                        isDisabled={!available(choice)}
                        onAction={() => select(choice)}
                        className={`${choiceClass} px-4`}
                      >
                        <Text
                          slot="label"
                          className="min-w-0 flex-1 wrap-anywhere"
                        >
                          {contextText(choice)}
                        </Text>
                        {/* Editable needs no marker; the description says
                            both to assistive technology. */}
                        {!choice.writable && (
                          <Badge variant="secondary" aria-hidden="true">
                            {permission(false)}
                          </Badge>
                        )}
                        <Text
                          slot="description"
                          className="sr-only"
                        >{`${pod.label} · ${permission(choice.writable)}${available(choice) ? '' : ` · ${t.switchUnavailable}`}`}</Text>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                )}
                {(status(pod) || pod.restorable) && (
                  <DropdownMenuGroup
                    className={
                      pod.choices.length === 0 ? 'mt-2 first:mt-0' : undefined
                    }
                    aria-label={
                      pod.choices.length > 0
                        ? `${pod.label}: ${t.podActions}`
                        : undefined
                    }
                  >
                    {pod.choices.length === 0 && (
                      <DropdownMenuLabel className="px-2 py-1 wrap-anywhere">
                        {pod.label}
                      </DropdownMenuLabel>
                    )}
                    {status(pod) && (
                      <DropdownMenuItem
                        id={`status:${pod.connectionId}`}
                        textValue={status(pod)!}
                        isDisabled
                        className="min-h-11 px-4 py-2 whitespace-normal"
                      >
                        {status(pod)}
                      </DropdownMenuItem>
                    )}
                    {(pod.status === 'failed' || pod.restorable) && (
                      <DropdownMenuItem
                        id={`retry:${pod.connectionId}`}
                        textValue={`${messages.controls.retry}: ${pod.label}`}
                        aria-label={`${messages.controls.retry}: ${pod.label}`}
                        shouldCloseOnSelect={false}
                        className="min-h-11 px-4"
                        onAction={() => void run(() => pod.retry())}
                      >
                        {messages.controls.retry}
                      </DropdownMenuItem>
                    )}
                    {(pod.status === 'signed-out' || pod.status === 'ended') &&
                      !pod.restorable &&
                      signIn !== 'none' && (
                        <DropdownMenuItem
                          id={`signin:${pod.connectionId}`}
                          textValue={`${t.signInPod}: ${pod.label}`}
                          aria-label={`${t.signInPod}: ${pod.label}`}
                          className="min-h-11 px-4"
                          onAction={() =>
                            void run(async () => {
                              if (!(await actions.authorize(pod.connectionId)))
                                setProblem(t.actionNotCompleted);
                            })
                          }
                        >
                          {t.signInPod}
                        </DropdownMenuItem>
                      )}
                    {shareEmpty(pod) && shareItem(pod)}
                  </DropdownMenuGroup>
                )}
              </Fragment>
            ))}
            {pods.length === 0 && (
              <DropdownMenuItem id="empty" isDisabled className="min-h-11 px-4">
                {t.noPods}
              </DropdownMenuItem>
            )}
            {onManage && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  id="manage"
                  textValue={messages.controls.dataAccess}
                  className="min-h-11 px-2"
                  onAction={() => {
                    setProblem(null);
                    onManage();
                  }}
                >
                  {messages.controls.dataAccess}
                </DropdownMenuItem>
              </>
            )}
          </Menu>
        </Popover>
      </DropdownMenuTrigger>
      {/* Mounted before it has a text, so that the text is announced. */}
      {announced !== undefined && (
        <p
          role="status"
          className={
            announced
              ? 'max-w-sm text-sm text-muted-foreground wrap-anywhere'
              : 'sr-only'
          }
        >
          {announced}
        </p>
      )}
      {problem && (
        <p
          role="alert"
          className="max-w-sm text-sm text-destructive wrap-anywhere"
        >
          {problem}
        </p>
      )}
    </div>
  );
}

/** A row to choose, its check at the end; written out for Tailwind. */
const choiceClass =
  'min-h-11 gap-2 py-1.5 [&>[data-slot=dropdown-menu-radio-item-indicator]]:static [&>[data-slot=dropdown-menu-radio-item-indicator]]:order-last [&>[data-slot=dropdown-menu-radio-item-indicator]]:min-w-4';

// An app's supplied wording over the defaults; an omitted key keeps its default.
function withTexts(
  defaults: AdapterTexts,
  texts: ContextSwitchTexts = {},
): AdapterTexts {
  const own = Object.entries(texts).filter(([, text]) => text !== undefined);
  return { ...defaults, ...Object.fromEntries(own) };
}
