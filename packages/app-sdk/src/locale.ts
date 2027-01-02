import type { ContextEditorProblem } from './authoring/contexts.js';
import { sdkFailure, type SdkFailure } from '@sempods/client-sdk';
import { classifyDate } from '@sempods/client-sdk/edit';

export type Language = 'en' | 'de';
export type Direction = 'ltr' | 'rtl';

export function resolveLocale(
  explicit?: string,
  browserLanguages: readonly string[] = [],
) {
  function canonical(value: string) {
    try {
      return Intl.getCanonicalLocales(value)[0];
    } catch {
      return undefined;
    }
  }
  const requested = explicit ? canonical(explicit) : undefined;
  const browser = browserLanguages
    .map(canonical)
    .filter((value): value is string => Boolean(value));
  const supported = (value: string) =>
    ['en', 'de'].includes(value.split('-')[0]!);
  const locale = requested ?? browser.find(supported) ?? browser[0] ?? 'en';
  const language: Language = locale.split('-')[0] === 'de' ? 'de' : 'en';
  return { locale, language };
}

/** Regional formatting is independent of the translation catalog. */
export function createFormatters(locale: string, timeZone = 'UTC') {
  const numbers = new Intl.NumberFormat(locale);
  const plurals = new Intl.PluralRules(locale);
  const lists = new Intl.ListFormat(locale, {
    style: 'long',
    type: 'conjunction',
  });
  const instants = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  });
  const dates = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  });
  // The Gregorian year where `instants` shows it; the era tells 1 BCE from 1 CE.
  const zoneYears = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
    year: 'numeric',
    era: 'short',
    timeZone,
  });
  const { calendar, numberingSystem } = dates.resolvedOptions();
  const gregorian = calendar === 'gregory' || calendar === 'iso8601';
  const fullYears = new Intl.NumberFormat(locale, {
    numberingSystem,
    minimumIntegerDigits: 4,
    useGrouping: false,
  });
  /**
   * The medium date style prints a year as it is, so 50 would read like 1950.
   * A Gregorian year below 1000 is shown with four digits. Years outside
   * 0001–9999 are refused before: one before 1 has no unambiguous form
   * without an era.
   */
  function withFullYear(
    formatter: Intl.DateTimeFormat,
    date: Date,
    year: number,
  ) {
    if (year >= 1000 || !gregorian) return formatter.format(date);
    return formatter
      .formatToParts(date)
      .map((part) =>
        part.type === 'year' ? fullYears.format(year) : part.value,
      )
      .join('');
  }
  const shown = (year: number) => year >= 1 && year <= 9999;
  return {
    number: (value: number) => numbers.format(value),
    list: (values: readonly string[]) => lists.format(values),
    plural: (
      count: number,
      forms: Partial<Record<Intl.LDMLPluralRule, string>> & {
        other: string;
      },
    ) => forms[plurals.select(count)] ?? forms.other,
    /**
     * An instant in `timeZone`, from years 0001 to 9999 there, with a
     * Gregorian year below 1000 in four digits. A string must be an
     * `xsd:dateTime` with a time zone on a real day (`classifyDate` in `@sempods/client-sdk/edit`).
     * Returns `undefined` for anything else, an invalid `Date` included:
     * show such a value as stored.
     */
    dateTime(value: string | Date): string | undefined {
      let date: Date;
      if (typeof value === 'string') {
        const stored = classifyDate(value);
        if (stored.kind !== 'instant') return undefined;
        date = new Date(stored.epochMilliseconds);
      } else date = new Date(value.valueOf());
      if (!Number.isFinite(date.valueOf())) return undefined;
      // A zone moves an instant by less than a day, so these UTC years stay.
      const utc = date.getUTCFullYear();
      if (utc > 1000 && utc < 9999) return instants.format(date);
      const parts = zoneYears.formatToParts(date);
      const year = Number(parts.find((part) => part.type === 'year')?.value);
      const era = parts.find((part) => part.type === 'era')?.value;
      const zoned = era === 'BC' ? 1 - year : year;
      return shown(zoned) ? withFullYear(instants, date, zoned) : undefined;
    },
    /**
     * A calendar day `YYYY-MM-DD` from 0001 to 9999 without a time zone, the
     * same in every time zone, with a Gregorian year below 1000 in four
     * digits. Returns `undefined` for any other form or an impossible day
     * (`classifyDate` in `@sempods/client-sdk/edit`): show such a value as stored.
     */
    dateOnly(value: string): string | undefined {
      const stored = classifyDate(value);
      if (
        stored.kind !== 'day' ||
        stored.timeZone !== undefined ||
        !shown(stored.year)
      )
        return undefined;
      const date = new Date(0);
      date.setUTCFullYear(stored.year, stored.month - 1, stored.day);
      return withFullYear(dates, date, stored.year);
    },
  };
}
export type Formatters = ReturnType<typeof createFormatters>;

/**
 * One message per failure code. SDK catalogs cover every code; app overrides
 * are partial, so a new code in client-sdk never breaks an app's overrides.
 */
export type FailureMessages = {
  readonly [C in SdkFailure['code']]: (
    reason: Extract<SdkFailure, { readonly code: C }>,
  ) => string;
};

/** Functions receive typed values and return whole sentences; no message parser. */
export interface UiMessages {
  readonly loading: string;
  readonly connect: string;
  readonly podUrl: string;
  readonly signIn: string;
  /**
   * Re-authorizes an active connection on the Pod's consent page, for example
   * to share another context.
   */
  readonly updateAccess: string;
  readonly presetContextUnavailable: string;
  /**
   * Signs out on this device; neither revokes sharing nor deletes data. The
   * Pod's address stays remembered unless the runtime has `rememberPods: false`.
   */
  readonly disconnect: string;
  /**
   * Shown with `disconnect` beside an ended session; an empty string shows
   * no note. Management's `disconnectHere` names the device itself instead.
   * Optional in the type (added in 0.6.0) so a complete catalog written for
   * 0.5.0 still compiles; `createLocale` fills it from the language defaults.
   */
  readonly disconnectHint?: string;
  /** Failed durable sign-out; explicit retry, never reload advice. Filled from locale defaults. */
  readonly disconnectFailed?: string;
  /*
   * Remembered Pods (added in 0.8.0; optional in the type, `createLocale`
   * fills them): the saved-Pod management list, the action
   * that removes one from this device, and the note under a Pod whose session
   * ended rather than being signed out.
   */
  readonly rememberedPods?: string;
  /** Sign-in choice and device-local address management; filled from locale defaults. */
  readonly podHelp?: string;
  readonly clearPodAddress?: string;
  readonly manageSavedPods?: string;
  readonly removeSavedPod?: string;
  readonly forgetHint?: string;
  readonly podPlaceholder?: string;
  readonly forget?: string;
  readonly sessionEnded?: string;
  /** Forgetting a Pod could not be saved; retry Forget, never reload advice. */
  readonly forgetFailed?: string;
  /**
   * Status while the page navigates to the Pod's sign-in. Optional in the type
   * (added in 0.6.0); `createLocale` fills it from the language defaults.
   */
  readonly leaving?: string;
  /**
   * Status of the startup screen (`AppStartup`) once a start takes a while.
   * Optional in the type (added after 0.8.0); `createLocale` fills it from
   * the language defaults, else `loading` shows.
   */
  readonly starting?: string;
  /**
   * A saved session whose Pod could not be reached at startup (offline): it is
   * kept and restored again once back online; `retry` tries at once. Optional
   * in the type (added in 0.6.0); `createLocale` fills it.
   */
  readonly unreachable?: string;

  /*
   * Management (added in 0.6.0; optional in the type, `createLocale` fills
   * them): the heading of the readable Contexts, what this app may do in
   * each (`canRead`, `canChange`), and the step that connects another Pod.
   */
  readonly contextAccess?: string;
  readonly canRead?: string;
  readonly canChange?: string;
  readonly connectAnother?: string;
  /*
   * Pod rows in management (added in 0.9.0; optional in the type,
   * `createLocale` fills them): the marker of the Pod a single-Pod view works
   * in, of a signed-out, an unreachable and an ended Pod, the action that
   * makes another Pod the selected one, sign-out on this device, the note in a
   * signed-out Pod's row and the way back from connecting another Pod.
   */
  readonly selected?: string;
  readonly signedOut?: string;
  readonly unavailable?: string;
  readonly ended?: string;
  readonly usePod?: string;
  readonly disconnectHere?: string;
  readonly signInToSee?: string;
  readonly back?: string;
  /*
   * A Pod's sign-in that has not opened after a while (added in 0.9.0;
   * optional in the type, `createLocale` fills them): the note under
   * `leaving`, staying on this page instead (`cancelAuthorization`), and
   * waiting on.
   */
  readonly leavingSlow?: string;
  readonly stayHere?: string;
  readonly keepWaiting?: string;
  readonly refresh: string;
  readonly busy: string;
  readonly storage: string;
  /**
   * The page is not on the origin the app is set up for (its redirect URI),
   * so startup stopped before opening session storage; reloading never
   * helps. Optional in the type (added in 0.9.1); `createLocale` fills it.
   */
  readonly wrongAddress?: string;
  readonly choosePod: string;
  readonly noTarget: string;
  readonly readOnly: string;
  readonly readLost: string;
  readonly save: string;
  readonly remove: string;
  /**
   * Asked in the editor before `remove` sends anything. Optional in the type
   * (added in 0.6.0) so a complete catalog written for 0.5.0 still compiles;
   * `createLocale` fills it from the language defaults.
   */
  readonly confirmRemove?: string;
  readonly discard: string;
  readonly continueMine: string;
  readonly compare: string;
  readonly acknowledge: string;
  readonly saved: string;
  readonly removed: string;
  readonly created: string;
  readonly exists: string;
  readonly changed: string;
  readonly unconfirmed: string;
  /** Recovery for a creation submitted with write access alone. */
  readonly submissionUnconfirmed?: string;
  readonly submissionOccupied?: string;
  readonly sendAgain?: string;
  readonly notSaved: string;
  readonly leaveTitle: string;
  readonly leaveBody: string;
  readonly leaveUnconfirmed: string;
  readonly stay: string;
  readonly leave: string;
  readonly retry: string;
  readonly cancel: string;
  /*
   * Reading (added in 0.6.0; optional in the type, `createLocale` fills
   * them): `LoadNotice` for a cancelled or unavailable read and for data kept
   * from before a failed refresh.
   */
  readonly loadCancelled?: string;
  readonly loadUnavailable?: string;
  readonly stale?: string;
  /** Closes the management dialog (`AppAccess` with `onClose`). Added in 0.6.0. */
  readonly close?: string;
  readonly failure: string;
  readonly current: string;
  readonly notPresent: string;
  readonly unreadable: string;
  readonly yes: string;
  readonly no: string;
  readonly mine: string;
  /*
   * Comparison values (added after 0.8.0; optional in the type,
   * `createLocale` fills them), shown by `ResourceEditor` and `UpdateNotice`:
   * a field without a value (missing, `null`, no list items, a text variant
   * without values), a field holding empty text, and the note above a text
   * variant with several values in one language.
   */
  readonly noValue?: string;
  readonly emptyText?: string;
  readonly severalValues?: string;
  /*
   * `ResourceEditor`'s review (added in 0.10.0; optional in the type,
   * `createLocale` fills them). Its heading names the decision: keep the
   * draft after a conflicting save (`reviewChanged`) or delete
   * (`reviewRemoveChanged`), check an unconfirmed write
   * (`reviewUnconfirmed`), or a resource that is gone (`reviewAbsent`).
   * `continueHint` says that continuing stores nothing; `takeCurrent` is the
   * action that adopts the compared version. `differing` names the fields
   * that differ, `allFields` opens every field, and `keepsCurrent` marks a
   * field whose value continuing takes from the pod. `currentUnknown`,
   * `matchesDraft` and `noVisibleDifference` explain a comparison that
   * could not be read, shows the values an unconfirmed save sent, or shows a
   * newer version whose fields match the draft. `continued` is announced after continuing.
   */
  readonly reviewChanged?: string;
  readonly reviewRemoveChanged?: string;
  readonly reviewUnconfirmed?: string;
  readonly reviewAbsent?: string;
  readonly continueHint?: string;
  readonly takeCurrent?: string;
  readonly differing?: string;
  readonly allFields?: string;
  readonly keepsCurrent?: string;
  readonly currentUnknown?: string;
  readonly matchesDraft?: string;
  readonly noVisibleDifference?: string;
  readonly continued?: string;
  readonly alongside: string;
  readonly dataAccess: string;
  /** Label of the Pod address field; also a Pod that shares a context with the person. */
  readonly yourPod: string;
  /** Optional hint under the Pod address field; empty (the default) shows none. */
  readonly podHint: string;
  /** Optional hint before the first sign-in; empty (the default) shows none. */
  readonly loginHint: string;
  readonly checkAccess: string;
  readonly addresses: string;
  /**
   * A first sign-in the provider answered with `access_denied`: neutral, as
   * the answer does not say whether the person cancelled or declined.
   */
  readonly signInCancelled: string;
  /**
   * A re-authorization answered with `access_denied` that kept the session
   * (`startup.resumed`). Neutral: the answer does not say whether the person
   * cancelled or removed access, so it claims no unchanged permissions.
   * Optional in the type (added in 0.6.0); `createLocale` fills it from the
   * language defaults.
   */
  readonly sharingUnchanged?: string;
  /**
   * A request for named access that failed while the person stays signed in,
   * or that the Pod could offer nothing for. Neutral: the Pod does not say
   * why, so it does not suggest that the Context exists or is missing, nor
   * that nothing was granted. Optional in the type (added after 0.11.0);
   * `createLocale` fills it from the language defaults.
   */
  readonly accessUnconfirmed?: string;
  /** An unfinished sign-in or an expired session; implies neither access nor a kept draft. */
  readonly signInRequired: string;
  /*
   * Access prompts (added in 0.8.0; optional in the type, `createLocale`
   * fills them): the button that dismisses a prompt and the one that reloads
   * the page after a startup problem.
   */
  readonly dismiss?: string;
  readonly reload?: string;
  /*
   * Without required sign-in (added in 0.8.0; optional in the type,
   * `createLocale` fills them): the prompt while the app reads only public
   * data, the button that opens a Pod without signing in, and an anonymous
   * catalogue without public Contexts.
   */
  readonly anonymous?: string;
  readonly open?: string;
  readonly noPublicData?: string;
  /**
   * The link to the Pod's own page for signing in there
   * (`AccessPrompt.providerLink`, added in 0.9.0; optional in the type,
   * `createLocale` fills it).
   */
  readonly providerLink?: string;
}

export interface SdkMessages {
  readonly controls: UiMessages;
  readonly activePod: string;
  readonly dataContext: string;
  readonly chooseContext: string;
  readonly noContexts: string;
  readonly cataloguePending: string;
  readonly catalogueError: string;
  readonly reviewAccess: string;
  /**
   * The name of a Pod row's action button in management, with the Pod's
   * name. Optional in the type (added in 0.9.0); `createLocale` fills it.
   */
  readonly podActions?: (pod: string) => string;
  readonly missingScopes: (
    scopes: readonly string[],
    format: Formatters,
  ) => string;
  /**
   * Entries a list read but cannot show, shown by `LoadNotice`. Optional in
   * the type (added in 0.6.0); `createLocale` fills it.
   */
  readonly skipped?: (count: number, format: Formatters) => string;
  /**
   * An overview across Contexts that could read only some of them, shown by
   * `LoadNotice` with a retry. Optional in the type; `createLocale` fills it.
   */
  readonly partialRead?: (
    failed: number,
    total: number,
    format: Formatters,
  ) => string;
  /**
   * Why a Context is not available here (`ContextEditorProblem`), for a row
   * of `useContextUpdate` or `useContextEditor`. Optional in the type;
   * `createLocale` fills it.
   */
  readonly contextProblems?: Readonly<Record<ContextEditorProblem, string>>;
  readonly errors: FailureMessages;
}

export const englishMessages: SdkMessages = {
  controls: {
    loading: 'Loading…',
    connect: 'Connect',
    podUrl: 'Pod URL',
    signIn: 'Sign in',
    updateAccess: 'Change access …',
    presetContextUnavailable:
      'The configured context is not readable on this Pod.',
    disconnect: 'Sign out',
    disconnectHint: 'Signing out only applies to this device.',
    disconnectFailed:
      'Sign-out was not saved on this device. Try signing out again.',
    rememberedPods: 'Pods on this device',
    podHelp: 'What is a Pod?',
    clearPodAddress: 'Clear Pod address',
    manageSavedPods: 'Manage saved Pods',
    removeSavedPod: 'Remove from this device',
    forgetHint: 'Only the saved address is removed. Your Pod data stays.',
    podPlaceholder: 'sempods.org/your-name',
    forget: 'Forget',
    sessionEnded: 'The session ended. Sign in again to continue.',
    forgetFailed:
      'This Pod was not forgotten on this device. Try forgetting it again.',
    leaving: 'Opening your Pod’s sign-in…',
    starting: 'Starting…',
    unreachable:
      'The Pod cannot be reached right now. You stay signed in; this app reconnects when the network is back.',

    contextAccess: 'Available to this app',
    canRead: 'Read only',
    canChange: 'Can edit',
    connectAnother: 'Connect another Pod',
    selected: 'Selected',
    signedOut: 'Signed out',
    unavailable: 'Unavailable',
    ended: 'Session ended',
    usePod: 'Use this Pod',
    disconnectHere: 'Sign out on this device',
    signInToSee: 'Sign in to see what this app may access.',
    back: 'Back',
    leavingSlow:
      'The sign-in has not opened yet. If it was stopped, stay on this page to keep working here.',
    stayHere: 'Stay on this page',
    keepWaiting: 'Keep waiting',
    refresh: 'Check again',
    busy: 'Open in another tab. Close that tab and reload here.',
    storage:
      'Session storage could not be opened. Reload the page to try again.',
    wrongAddress: 'This app is not set up for this address.',
    choosePod: 'Choose a pod',
    noTarget: 'Choose a pod and a context to continue.',
    readOnly: 'You can read this context, but cannot change it.',
    readLost: 'Access is unavailable. Your draft is kept.',
    save: 'Save',
    remove: 'Delete',
    confirmRemove: 'Delete this from the pod? This cannot be undone.',
    discard: 'Discard changes',
    continueMine: 'Continue with my changes',
    compare: 'Check current version',
    acknowledge: 'I have checked the pod',
    saved: 'Saved.',
    removed: 'Deleted.',
    created: 'Created.',
    exists: 'This address is already in use.',
    changed: 'The pod has changed. Compare before continuing.',
    unconfirmed:
      'The result is unconfirmed. Check the pod before deciding; nothing is retried automatically.',
    submissionUnconfirmed:
      'We cannot check whether your entry arrived. If it was processed and removed, sending it again could process it twice. Closing discards the draft.',
    submissionOccupied:
      'The address was already in use. We cannot tell whether your entry arrived. Closing discards the draft.',
    sendAgain: 'Send again',
    notSaved: 'The change was not saved. Check access and try again.',
    leaveTitle: 'Discard unsaved changes?',
    leaveBody: 'Leaving will discard the affected draft.',
    leaveUnconfirmed:
      'A write is still unconfirmed and may already have changed the pod. Leaving discards its local recovery state and drafts, not the write. Check the pod before trying again.',
    stay: 'Keep editing',
    leave: 'Discard and continue',
    retry: 'Try again',
    cancel: 'Cancel',
    loadCancelled: 'Loading was cancelled.',
    loadUnavailable: 'This cannot be read right now.',
    stale: 'What is shown may be out of date.',
    close: 'Close',
    failure: 'The operation could not be completed.',
    current: 'Current on the pod',
    notPresent: 'This resource is not currently present on the pod.',
    unreadable:
      'A resource is present on the pod, but this app cannot read it.',
    yes: 'Yes',
    no: 'No',
    mine: 'Your draft',
    noValue: 'No value',
    emptyText: 'Empty text',
    severalValues: 'Several values in this language',
    reviewChanged: 'Keep your changes or use the pod’s version?',
    reviewRemoveChanged: 'The pod changed before deleting',
    reviewUnconfirmed: 'Check whether your change reached the pod',
    reviewAbsent: 'No longer on the pod',
    continueHint:
      'Continuing returns to editing on top of the pod’s version. Nothing is stored until you save.',
    takeCurrent: 'Use the pod’s version',
    differing: 'Fields that differ',
    allFields: 'Show all fields',
    keepsCurrent: 'Continuing keeps the pod’s value',
    currentUnknown:
      'The current version could not be read. Check again before deciding; your draft is kept.',
    matchesDraft:
      'The pod shows the values you were saving. This does not confirm that this change wrote them; nothing is retried.',
    noVisibleDifference:
      'The pod has a newer version; the fields here match it.',
    continued:
      'Your changes now build on the pod’s version. Save to store them.',
    alongside: 'Saved alongside changes to other fields.',
    dataAccess: 'Pods & access',
    yourPod: 'Pod address',
    podHint: 'A Pod is where your data lives.',
    loginHint: 'You sign in at your Pod.',
    checkAccess: 'Check access',
    addresses: 'Full addresses',
    signInCancelled:
      'No access was granted: the sign-in was cancelled or declined at the Pod. Sign in again to choose what to share.',
    sharingUnchanged:
      'The change was not confirmed: the consent was cancelled or declined at the Pod. This app goes on with its current session.',
    accessUnconfirmed:
      'The Pod did not confirm the access this app asked for. Try again later, or continue without it.',
    signInRequired: 'Sign in to use this pod.',
    dismiss: 'OK',
    reload: 'Reload',
    anonymous:
      'You see this Pod’s public data. Sign in to see more or to make changes.',
    open: 'Open',
    noPublicData:
      'This Pod shares no public data. Sign in to see what you have access to.',
    providerLink: 'Sign in at your Pod',
  },
  activePod: 'Active pod',
  dataContext: 'Data context',
  chooseContext: 'Choose a context',
  noContexts: 'No readable contexts. Review access on this pod.',
  cataloguePending: 'Loading context catalogue… Access is unknown.',
  catalogueError: 'Context catalogue unavailable. Access is unknown.',
  reviewAccess: 'Review access',
  podActions: (pod) => `Actions for ${pod}`,
  missingScopes: (scopes, format) =>
    `Review required feature access: ${format.list(scopes)}.`,
  skipped: (count, format) =>
    format.plural(count, {
      one: 'One entry cannot be shown.',
      other: `${format.number(count)} entries cannot be shown.`,
    }),
  partialRead: (failed, total, format) =>
    `${format.number(failed)} of ${format.number(total)} lists could not be read; the others are shown.`,
  contextProblems: {
    unreadable: 'This Context is not available to this app. Review access.',
    'discovery-failed': 'Access to Contexts could not be checked. Try again.',
    refused: 'This app does not work with that Context.',
  },
  errors: {
    'invalid-pod-url': () => 'Enter a valid pod URL.',
    'invalid-argument': () =>
      'The app created an invalid request. Try again or report the problem.',
    discovery(reason) {
      if (reason.problem === 'cancelled') return 'Pod discovery was cancelled.';
      if (reason.problem === 'network' || reason.problem === 'http')
        return 'The pod’s connection information could not be loaded. Try again.';
      if (reason.problem === 'unsupported-flow')
        return 'This pod does not advertise the required sign-in method.';
      return 'The pod’s connection information could not be verified.';
    },
    catalogue: () =>
      'The pod’s list of contexts could not be read. Access is unknown.',
    authentication: () => 'Signing in to the pod failed. Connect again.',
    transport: (reason) =>
      reason.problem === 'cancelled'
        ? 'The request was cancelled.'
        : 'The pod could not be reached. Check the connection and try again.',
    http: (reason) =>
      reason.status >= 500
        ? 'The pod reported an error. Try again later.'
        : reason.status >= 400
          ? 'The pod rejected the request.'
          : 'The result of the request is unconfirmed.',
    response: () => 'The pod’s answer could not be verified.',
    oauth(reason) {
      // The provider's own description is never shown; only its error code is classified.
      switch (reason.problem) {
        case 'denied':
          return 'No access was granted: the sign-in was cancelled or declined at the Pod. Sign in again to choose what to share.';
        case 'login-required':
          return 'The pod asked you to sign in at its provider first. Sign in there, then try again.';
        case 'interaction-required':
          return 'The pod’s provider needs you to finish a step there first. Finish it, then try again.';
        case 'consent-required':
          return 'The pod’s provider needs your consent first. Give it there, then try again.';
        case 'provider-unavailable':
          return 'Signing in to the pod is unavailable right now. Try again later.';
        default:
          return 'Sign-in failed. Try again.';
      }
    },
    unexpected: () => 'The operation failed. Try again.',
  },
};

export const germanMessages: SdkMessages = {
  controls: {
    loading: 'Wird geladen…',
    connect: 'Verbinden',
    podUrl: 'Pod-URL',
    signIn: 'Anmelden',
    updateAccess: 'Zugriff ändern …',
    presetContextUnavailable:
      'Der konfigurierte Kontext ist auf diesem Pod nicht lesbar.',
    disconnect: 'Abmelden',
    disconnectHint: 'Die Abmeldung gilt nur für dieses Gerät.',
    disconnectFailed:
      'Die Abmeldung wurde auf diesem Gerät nicht gespeichert. Versuche erneut, dich abzumelden.',
    rememberedPods: 'Pods auf diesem Gerät',
    podHelp: 'Was ist ein Pod?',
    clearPodAddress: 'Pod-Adresse leeren',
    manageSavedPods: 'Gespeicherte Pods verwalten',
    removeSavedPod: 'Von diesem Gerät entfernen',
    forgetHint:
      'Nur die gespeicherte Adresse wird entfernt. Deine Daten im Pod bleiben erhalten.',
    podPlaceholder: 'sempods.org/dein-name',
    forget: 'Vergessen',
    sessionEnded:
      'Die Sitzung wurde beendet. Melde dich erneut an, um fortzufahren.',
    forgetFailed:
      'Der Pod wurde auf diesem Gerät nicht vergessen. Versuche erneut, ihn zu vergessen.',
    leaving: 'Die Anmeldung deines Pods wird geöffnet…',
    starting: 'Wird gestartet…',
    unreachable:
      'Der Pod ist gerade nicht erreichbar. Du bleibst angemeldet; die App verbindet sich wieder, sobald das Netz zurück ist.',

    contextAccess: 'Für diese App verfügbar',
    canRead: 'Nur lesen',
    canChange: 'Kann bearbeiten',
    connectAnother: 'Weiteren Pod verbinden',
    selected: 'Ausgewählt',
    signedOut: 'Abgemeldet',
    unavailable: 'Nicht erreichbar',
    ended: 'Sitzung beendet',
    usePod: 'Diesen Pod verwenden',
    disconnectHere: 'Auf diesem Gerät abmelden',
    signInToSee: 'Melde dich an, um zu sehen, worauf diese App zugreifen darf.',
    back: 'Zurück',
    leavingSlow:
      'Die Anmeldung hat sich noch nicht geöffnet. Wurde sie abgebrochen, bleib auf dieser Seite, um hier weiterzuarbeiten.',
    stayHere: 'Auf dieser Seite bleiben',
    keepWaiting: 'Weiter warten',
    refresh: 'Erneut prüfen',
    busy: 'In einem anderen Tab geöffnet. Schließe diesen Tab und lade hier neu.',
    storage:
      'Der Sitzungsspeicher konnte nicht geöffnet werden. Lade die Seite neu, um es erneut zu versuchen.',
    wrongAddress: 'Diese App ist nicht für diese Adresse eingerichtet.',
    choosePod: 'Pod auswählen',
    noTarget: 'Wähle einen Pod und einen Kontext aus.',
    readOnly: 'Du kannst diesen Kontext lesen, aber nicht ändern.',
    readLost: 'Der Zugriff ist nicht verfügbar. Dein Entwurf bleibt erhalten.',
    save: 'Speichern',
    remove: 'Löschen',
    confirmRemove: 'Vom Pod löschen? Das lässt sich nicht rückgängig machen.',
    discard: 'Änderungen verwerfen',
    continueMine: 'Mit meinen Änderungen fortfahren',
    compare: 'Aktuellen Stand prüfen',
    acknowledge: 'Ich habe den Pod geprüft',
    saved: 'Gespeichert.',
    removed: 'Gelöscht.',
    created: 'Erstellt.',
    exists: 'Diese Adresse ist bereits belegt.',
    changed: 'Der Pod wurde geändert. Vergleiche vor dem Fortfahren.',
    unconfirmed:
      'Das Ergebnis ist unbestätigt. Prüfe den Pod vor deiner Entscheidung; es wird nichts automatisch wiederholt.',
    submissionUnconfirmed:
      'Wir können nicht prüfen, ob dein Eintrag angekommen ist. Wurde er schon verarbeitet und entfernt, kann er beim erneuten Senden doppelt verarbeitet werden. Beim Schließen wird der Entwurf verworfen.',
    submissionOccupied:
      'Die Adresse war schon belegt. Wir wissen nicht, ob dein Eintrag angekommen ist. Beim Schließen wird der Entwurf verworfen.',
    sendAgain: 'Erneut senden',
    notSaved:
      'Die Änderung wurde nicht gespeichert. Prüfe den Zugriff und versuche es erneut.',
    leaveTitle: 'Ungespeicherte Änderungen verwerfen?',
    leaveBody: 'Beim Verlassen wird der betroffene Entwurf verworfen.',
    leaveUnconfirmed:
      'Eine Schreibaktion ist noch unbestätigt und kann den Pod bereits geändert haben. Beim Verlassen werden ihr lokaler Wiederherstellungsstand und die Entwürfe verworfen, nicht die Schreibaktion. Prüfe den Pod, bevor du es erneut versuchst.',
    stay: 'Weiter bearbeiten',
    leave: 'Verwerfen und fortfahren',
    retry: 'Erneut versuchen',
    cancel: 'Abbrechen',
    loadCancelled: 'Das Laden wurde abgebrochen.',
    loadUnavailable: 'Das kann gerade nicht gelesen werden.',
    stale: 'Die Anzeige ist vielleicht nicht aktuell.',
    close: 'Schließen',
    failure: 'Die Aktion konnte nicht abgeschlossen werden.',
    current: 'Aktuell auf dem Pod',
    notPresent: 'Diese Ressource ist aktuell nicht auf dem Pod vorhanden.',
    unreadable:
      'Auf dem Pod ist eine Ressource vorhanden, aber diese App kann sie nicht lesen.',
    yes: 'Ja',
    no: 'Nein',
    mine: 'Dein Entwurf',
    noValue: 'Kein Wert',
    emptyText: 'Leerer Text',
    severalValues: 'Mehrere Werte in dieser Sprache',
    reviewChanged:
      'Deine Änderungen behalten oder den Stand im Pod übernehmen?',
    reviewRemoveChanged: 'Der Pod wurde vor dem Löschen geändert',
    reviewUnconfirmed: 'Prüfe, ob deine Änderung im Pod angekommen ist',
    reviewAbsent: 'Nicht mehr im Pod vorhanden',
    continueHint:
      'Fortfahren führt zurück zur Bearbeitung auf Basis des Stands im Pod. Gespeichert wird erst, wenn du speicherst.',
    takeCurrent: 'Stand im Pod übernehmen',
    differing: 'Abweichende Felder',
    allFields: 'Alle Felder anzeigen',
    keepsCurrent: 'Beim Fortfahren gilt der Wert im Pod',
    currentUnknown:
      'Der aktuelle Stand konnte nicht gelesen werden. Prüfe erneut, bevor du entscheidest; dein Entwurf bleibt erhalten.',
    matchesDraft:
      'Der Pod zeigt die Werte, die du speichern wolltest. Das bestätigt nicht, dass diese Änderung sie geschrieben hat; nichts wird wiederholt.',
    noVisibleDifference:
      'Der Pod hat einen neueren Stand; die Felder hier stimmen damit überein.',
    continued:
      'Deine Änderungen bauen jetzt auf dem Stand im Pod auf. Speichere, um sie abzulegen.',
    alongside: 'Zusammen mit Änderungen an anderen Feldern gespeichert.',
    dataAccess: 'Pods & Zugriff',
    yourPod: 'Pod-Adresse',
    podHint: 'Ein Pod ist der Ort, an dem deine Daten liegen.',
    loginHint: 'Die Anmeldung erfolgt bei deinem Pod.',
    checkAccess: 'Zugriff prüfen',
    addresses: 'Vollständige Adressen',
    signInCancelled:
      'Es wurde kein Zugriff erteilt: Die Anmeldung wurde beim Pod abgebrochen oder abgelehnt. Melde dich erneut an, um eine Freigabe zu wählen.',
    sharingUnchanged:
      'Die Änderung wurde nicht bestätigt: Die Zustimmung wurde beim Pod abgebrochen oder abgelehnt. Diese App arbeitet mit ihrer bisherigen Sitzung weiter.',
    accessUnconfirmed:
      'Der Pod hat den angefragten Zugriff nicht bestätigt. Versuche es später erneut oder arbeite ohne ihn weiter.',
    signInRequired: 'Melde dich an, um diesen Pod zu nutzen.',
    dismiss: 'OK',
    reload: 'Neu laden',
    anonymous:
      'Du siehst die öffentlichen Daten dieses Pods. Melde dich an, um mehr zu sehen oder etwas zu ändern.',
    open: 'Öffnen',
    noPublicData:
      'Dieser Pod teilt keine öffentlichen Daten. Melde dich an, um zu sehen, worauf du Zugriff hast.',
    providerLink: 'Bei deinem Pod anmelden',
  },
  activePod: 'Aktiver Pod',
  dataContext: 'Datenkontext',
  chooseContext: 'Kontext auswählen',
  noContexts: 'Keine lesbaren Kontexte. Prüfe den Zugriff auf diesen Pod.',
  cataloguePending:
    'Kontextkatalog wird geladen… Der Zugriff ist noch unbekannt.',
  catalogueError:
    'Kontextkatalog nicht verfügbar. Der Zugriff ist noch unbekannt.',
  reviewAccess: 'Zugriff prüfen',
  podActions: (pod) => `Aktionen für ${pod}`,
  missingScopes: (scopes, format) =>
    `Prüfe den Zugriff auf benötigte Funktionen: ${format.list(scopes)}.`,
  skipped: (count, format) =>
    format.plural(count, {
      one: 'Ein Eintrag kann nicht angezeigt werden.',
      other: `${format.number(count)} Einträge können nicht angezeigt werden.`,
    }),
  partialRead: (failed, total, format) =>
    `${format.number(failed)} von ${format.number(total)} Listen konnten nicht gelesen werden; die übrigen werden angezeigt.`,
  contextProblems: {
    unreadable:
      'Dieser Kontext ist für diese App nicht verfügbar. Prüfe den Zugriff.',
    'discovery-failed':
      'Der Zugriff auf Kontexte konnte nicht geprüft werden. Versuche es erneut.',
    refused: 'Diese App arbeitet nicht mit diesem Kontext.',
  },
  errors: {
    'invalid-pod-url': () => 'Gib eine gültige Pod-URL ein.',
    'invalid-argument': () =>
      'Die App hat eine ungültige Anfrage erzeugt. Versuche es erneut oder melde das Problem.',
    discovery(reason) {
      if (reason.problem === 'cancelled')
        return 'Die Pod-Erkennung wurde abgebrochen.';
      if (reason.problem === 'network' || reason.problem === 'http')
        return 'Die Verbindungsinformationen des Pods konnten nicht geladen werden. Versuche es erneut.';
      if (reason.problem === 'unsupported-flow')
        return 'Dieser Pod bietet das benötigte Anmeldeverfahren nicht an.';
      return 'Die Verbindungsinformationen des Pods konnten nicht bestätigt werden.';
    },
    catalogue: () =>
      'Die Kontextliste des Pods konnte nicht gelesen werden. Der Zugriff ist unbekannt.',
    authentication: () =>
      'Die Anmeldung beim Pod ist fehlgeschlagen. Verbinde dich erneut.',
    transport: (reason) =>
      reason.problem === 'cancelled'
        ? 'Die Anfrage wurde abgebrochen.'
        : 'Der Pod ist nicht erreichbar. Prüfe die Verbindung und versuche es erneut.',
    http: (reason) =>
      reason.status >= 500
        ? 'Der Pod hat einen Fehler gemeldet. Versuche es später erneut.'
        : reason.status >= 400
          ? 'Der Pod hat die Anfrage abgelehnt.'
          : 'Das Ergebnis der Anfrage ist unbestätigt.',
    response: () => 'Die Antwort des Pods konnte nicht überprüft werden.',
    oauth(reason) {
      switch (reason.problem) {
        case 'denied':
          return 'Es wurde kein Zugriff erteilt: Die Anmeldung wurde beim Pod abgebrochen oder abgelehnt. Melde dich erneut an, um eine Freigabe zu wählen.';
        case 'login-required':
          return 'Der Pod verlangt, dass du dich zuerst bei seinem Anbieter anmeldest. Melde dich dort an und versuche es dann erneut.';
        case 'interaction-required':
          return 'Der Anbieter des Pods verlangt zuerst einen Schritt von dir. Schließe ihn dort ab und versuche es dann erneut.';
        case 'consent-required':
          return 'Der Anbieter des Pods braucht zuerst deine Zustimmung. Erteile sie dort und versuche es dann erneut.';
        case 'provider-unavailable':
          return 'Die Anmeldung beim Pod ist gerade nicht verfügbar. Versuche es später erneut.';
        default:
          return 'Die Anmeldung ist fehlgeschlagen. Versuche es erneut.';
      }
    },
    unexpected: () => 'Die Aktion ist fehlgeschlagen. Versuche es erneut.',
  },
};

export interface LocaleOptions {
  /** `undefined` is the same as leaving it out: the browser's languages. */
  readonly locale?: string | undefined;
  readonly language?: Language | undefined;
  readonly timeZone?: string;
  readonly direction?: Direction;
  /** Partial overrides; `errors` overrides individual failure codes only. */
  readonly messages?: Partial<Omit<SdkMessages, 'errors' | 'controls'>> & {
    readonly errors?: Partial<FailureMessages>;
    readonly controls?: Partial<UiMessages>;
  };
}

/** Pure presentation factory; no browser globals, storage or request side effects. */
export function createLocale({
  locale: requested,
  language: selected,
  timeZone = 'UTC',
  direction = 'ltr',
  messages,
}: LocaleOptions = {}) {
  const resolved = resolveLocale(requested);
  const { locale } = resolved;
  const language = selected ?? resolved.language;
  const defaults = language === 'de' ? germanMessages : englishMessages;
  const catalog: SdkMessages = {
    ...defaults,
    ...messages,
    errors: { ...defaults.errors, ...messages?.errors },
    controls: { ...defaults.controls, ...messages?.controls },
  };
  const format = createFormatters(locale, timeZone);
  return {
    locale,
    language,
    timeZone,
    direction,
    messages: catalog,
    format,
    error: (cause: unknown) =>
      describeFailure(catalog.errors, sdkFailure(cause)),
  };
}
export type LocalePresentation = ReturnType<typeof createLocale>;

/** Presentation text for a structured failure; diagnostics are never shown. */
export function describeFailure(
  errors: FailureMessages,
  reason: SdkFailure,
): string {
  // TypeScript cannot correlate a union member with its keyed handler; the map type guarantees it.
  const handler = errors[reason.code] as (reason: SdkFailure) => string;
  return handler(reason);
}
