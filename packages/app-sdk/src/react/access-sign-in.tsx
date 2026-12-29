import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useApp, useAppState } from './app.js';
import { useSdkLocale } from './locale.js';
import { endedMessage } from './components.js';
import { distinctName, podName } from './names.js';
import { PodAddressField } from './pod-address-field.js';
import type { ConnectionsProps } from './access.js';
import type { Connection } from '../runtime/types.js';
import { defaultPod } from './access-presentation.js';
import { accessUnconfirmed } from './requested-access.js';

/**
 * Presentation convenience only; canonical/security validation stays in the
 * runtime. A host with a port (`pod.example:8443/alice`, `localhost:8090`) is
 * no scheme: it gets `https://` too. Other `name:` text keeps its scheme, so
 * `http://127.0.0.1:…` stays explicit and anything else, such as the typo
 * `http:8080/alice`, is rejected there.
 */
export function enteredPod(value: string) {
  const text = value.trim().replace(/\/$/, '');
  return /^(?:https?:|[a-z][a-z\d+.-]*:(?!\d+(?:[/?#]|$)))/i.test(text)
    ? text
    : `https://${text}`;
}

/**
 * One choice and one action. This component owns no session or target state.
 * `adding` is `PodChooser`: another Pod beside the connected ones, so it
 * ignores `mode`, starts on a new address rather than on the active Pod, and
 * signs in again to a Pod that is already readable instead of only selecting it.
 * `onAdded` follows an adding action that ran, such as a Pod opened in place.
 */
export function SignInConnections({
  mode = 'multiple',
  podNames,
  podAddress = 'visible',
  surface = 'sign-in',
  podAddressPrefix = 'https://sempods.org/',
  adding = false,
  onAdded,
}: ConnectionsProps & {
  readonly adding?: boolean;
  readonly onAdded?: () => void;
}) {
  const app = useApp();
  const state = useAppState();
  const { messages: m, error } = useSdkLocale();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const removing = useRef<string | null>(null);

  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  const [chosen, setChosen] = useState('');
  const [help, setHelp] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  // The Pod an adding chooser submitted: kept by address, since connecting
  // it changes its option's key and the start falls to the next free Pod.
  const [pinned, setPinned] = useState<string | null>(null);
  const defaultUrl = defaultPod(state);
  const connections = state.connections;
  const canAdd =
    adding ||
    mode === 'multiple' ||
    !connections.some((entry) => entry.session.kind !== 'signed-out');
  const options = [
    ...connections.map((connection) => ({
      key: connection.id,
      url: connection.podUrl,
      connection,
    })),
    ...(canAdd ? (state.allowedPods ?? (defaultUrl ? [defaultUrl] : [])) : [])
      .filter((target) => !connections.some((c) => c.podUrl === target))
      .map((target) => ({
        key: `url:${target}`,
        url: target,
        connection: undefined,
      })),
  ];
  const free = !state.allowedPods && canAdd;
  const readsAlready = (connection: Connection | undefined) =>
    connection !== undefined &&
    connection.reading !== null &&
    connection.missingRequiredScopes.length === 0;
  const selected =
    options.find((o) => o.key === chosen) ??
    (pinned !== null ? options.find((o) => o.url === pinned) : undefined) ??
    (adding
      ? // A free address starts as the field; a finite choice starts on a
        // permitted Pod not connected yet, else on one that is not readable.
        free
        ? undefined
        : (options.find((o) => !o.connection) ??
          options.find((o) => !readsAlready(o.connection)) ??
          options[0])
      : (options.find((o) => o.key === state.activeId) ??
        options.find((o) => o.url === defaultUrl) ??
        options[0]));
  const c = selected?.connection;
  const field = !selected || (free && url !== null);
  const inputValue = field ? (url ?? podAddressPrefix) : selected.url;
  const incomplete =
    field &&
    (!inputValue.trim() ||
      Boolean(
        podAddressPrefix.trim() &&
        enteredPod(inputValue) === enteredPod(podAddressPrefix),
      ));
  const entered = field
    ? (connections.find(
        (entry) =>
          entry.id === state.activeId &&
          entry.podUrl === enteredPod(inputValue),
      ) ?? connections.find((entry) => entry.podUrl === enteredPod(inputValue)))
    : undefined;
  const targetConnection = field ? entered : c;
  const failedRetirement =
    targetConnection?.session.kind === 'ended' &&
    targetConnection.session.saved === false;
  const forgetFailed =
    targetConnection?.session.kind === 'ended' &&
    targetConnection.session.forget === true;
  const hiddenAddress =
    podAddress === 'hidden' &&
    surface === 'sign-in' &&
    !adding &&
    state.allowedPods?.length === 1;
  const unavailable =
    busy ||
    state.changing ||
    state.confirmingLeave ||
    !state.startup ||
    (state.startup.storage !== 'durable' && state.signIn !== 'none') ||
    Boolean(state.startupError);
  const restoring = targetConnection?.session.kind === 'restoring';
  const leaving = connections.some((entry) => entry.session.kind === 'leaving');
  const readable = readsAlready(targetConnection);
  // Adding a Pod that is already readable signs in to it again (sharing),
  // rather than only selecting it; the callback then makes it active.
  const again = adding && readable && state.signIn !== 'none';
  const retry =
    targetConnection?.session.kind === 'ended' &&
    targetConnection.session.restorable;
  const signedIn =
    targetConnection?.session.kind === 'active' ||
    targetConnection?.session.kind === 'renewing';
  // With a session, signing in again changes sharing: the Pod shows its
  // consent page rather than reusing the grant (missing scopes too).
  const changesSharing =
    signedIn && (again || !(readable || state.signIn !== 'required'));
  const label =
    retry || failedRetirement
      ? m.controls.retry
      : changesSharing
        ? m.controls.updateAccess
        : again || !(readable || state.signIn !== 'required')
          ? m.controls.signIn
          : (m.controls.open ?? m.controls.signIn);
  const saved = connections.filter(
    (entry) =>
      entry.session.kind === 'signed-out' ||
      entry.session.kind === 'active' ||
      entry.session.kind === 'renewing' ||
      (entry.session.kind === 'ended' && !entry.session.restorable),
  );
  const name = (target: string) =>
    distinctName(
      target,
      options.map((o) => o.url),
      (value) => podName(value, podNames),
    );
  const callbackExplains =
    state.callbackNotice &&
    state.startup?.attemptConnectionId === c?.id &&
    c?.session.kind === 'ended' &&
    c.session.problem === state.startup?.problem;

  useLayoutEffect(() => {
    if (
      !busy &&
      removing.current &&
      !connections.some((entry) => entry.id === removing.current)
    ) {
      removing.current = null;
      form.current?.querySelector<HTMLElement>('input, button')?.focus();
    }
  }, [connections, field, busy]);

  async function act(task: () => Promise<unknown>) {
    if (inFlight.current || unavailable) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await task();
    } catch (cause) {
      setFailure({ cause });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  async function proceed() {
    if (incomplete) return;
    // A failed retirement remains a retry even when its Pod is not the active
    // connection (and therefore has no blocking gate), or its address is typed.
    if (failedRetirement && targetConnection) {
      if (forgetFailed) await app.forget(targetConnection.id);
      else await app.disconnect(targetConnection.id);
      return;
    }
    if (targetConnection) {
      if (restoring) return;
      let ran = true;
      if (retry) await app.retryRestore(targetConnection.id);
      else if (changesSharing)
        ran = await app.authorize(targetConnection.id, {
          intent: 'change-sharing',
        });
      else if (again) ran = await app.authorize(targetConnection.id);
      else if (readable || state.signIn !== 'required')
        ran = await app.selectConnection(targetConnection.id);
      else ran = await app.authorize(targetConnection.id);
      // A declined leave confirmation ran nothing: stay on the same Pod.
      if (adding && ran) {
        setPinned(null);
        onAdded?.();
      }
    } else {
      // A failed preparation stays on the submitted Pod, so the error and a
      // retry belong to it.
      if (adding && !field && selected) setPinned(selected.url);
      if (
        (field && (await app.connect(enteredPod(inputValue)))) ||
        (!field && selected && (await app.connect(selected.url)))
      ) {
        // A Pod opened in place (no sign-in page) leaves the chooser ready
        // for the next one.
        if (adding) {
          setUrl(null);
          setChosen('');
          setPinned(null);
          onAdded?.();
        }
      }
    }
  }

  // With a hidden address, the main action covers the one permitted Pod;
  // management would only bring its address back (#438).
  const management = !hiddenAddress && saved.length > 0 && (
    <details className="sp-sign-in-management">
      <summary>{m.controls.manageSavedPods}</summary>
      <p className="sp-access-hint">{m.controls.forgetHint}</p>
      <ul
        className="sp-access-remembered"
        aria-label={m.controls.rememberedPods}
      >
        {saved.map((entry) => (
          <li key={entry.id}>
            <p id={`${id}-${entry.id}`}>{entry.podUrl}</p>
            {entry.id !== targetConnection?.id &&
              entry.session.kind === 'ended' &&
              entry.session.saved === false && (
                <p role="alert">
                  {entry.session.forget
                    ? m.controls.forgetFailed
                    : m.controls.disconnectFailed}
                </p>
              )}
            {(entry.session.kind === 'signed-out' ||
              entry.session.kind === 'ended') && (
              <button
                type="button"
                disabled={unavailable}
                aria-describedby={`${id}-${entry.id}`}
                onClick={() => {
                  removing.current = entry.id;
                  void act(() => app.forget(entry.id));
                }}
              >
                {entry.session.kind === 'ended' &&
                entry.session.saved === false &&
                entry.session.forget
                  ? m.controls.retry
                  : (m.controls.removeSavedPod ?? m.controls.forget)}
              </button>
            )}
            {entry.session.kind !== 'signed-out' &&
              !(entry.session.kind === 'ended' && entry.session.forget) && (
                <button
                  type="button"
                  disabled={unavailable}
                  aria-describedby={`${id}-${entry.id}`}
                  onClick={() => void act(() => app.disconnect(entry.id))}
                >
                  {entry.session.kind === 'ended' &&
                  entry.session.saved === false
                    ? m.controls.retry
                    : m.controls.disconnect}
                </button>
              )}
          </li>
        ))}
      </ul>
    </details>
  );

  if (leaving)
    return <p role="status">{m.controls.leaving ?? m.controls.loading}</p>;
  return (
    <div className="sp-sign-in">
      <form
        ref={form}
        onSubmit={(event) => {
          event.preventDefault();
          void act(proceed);
        }}
      >
        <PodAddressField
          value={inputValue}
          descriptionId={help ? `${id}-hint` : undefined}
          selectedKey={field ? undefined : selected?.key}
          editable={free}
          disabled={unavailable}
          hiddenAddress={hiddenAddress}
          choices={options.map((option, index) => ({
            key: option.key,
            url: option.url,
            label: hiddenAddress
              ? (podNames?.[option.url]?.trim() ||
                  (options.length > 1 ? `${index + 1}` : '')) +
                (podNames?.[option.url]?.trim() && options.length > 1
                  ? ` · ${index + 1}`
                  : '')
              : name(option.url) +
                (options.filter((o) => o.url === option.url).length > 1
                  ? ` · ${index + 1}`
                  : ''),
          }))}
          onChange={(value) => {
            setUrl(value);
            setFailure(null);
          }}
          onChoose={(key) => {
            setChosen(key);
            setPinned(null);
            setUrl(null);
            setFailure(null);
          }}
        >
          {management}
        </PodAddressField>
        {!hiddenAddress && (m.controls.podHint || m.controls.loginHint) && (
          <>
            <button
              type="button"
              className="sp-pod-help"
              aria-label={m.controls.podHelp}
              aria-expanded={help}
              aria-controls={`${id}-hint`}
              onClick={() => setHelp(!help)}
            >
              <span aria-hidden="true">?</span>
            </button>
            {help && (
              <p id={`${id}-hint`} className="sp-access-hint">
                {m.controls.podHint}{' '}
                {state.signIn === 'required' && m.controls.loginHint}
              </p>
            )}
          </>
        )}
        {!field &&
          c?.session.kind === 'signed-out' &&
          c.session.problem &&
          c.session.problem !== 'disconnected' && (
            <p role="status">{m.controls.sessionEnded}</p>
          )}
        {!field &&
          c?.session.kind === 'ended' &&
          !failedRetirement &&
          !callbackExplains && (
            <p role="status">
              {endedMessage(
                c.session,
                m,
                true,
                accessUnconfirmed(state, c.id, c.session.failure),
              )}
            </p>
          )}
        {failedRetirement && (
          <p role="alert">
            {forgetFailed
              ? m.controls.forgetFailed
              : m.controls.disconnectFailed}
          </p>
        )}
        {restoring && <p role="status">{m.controls.loading}</p>}
        <button
          className="sp-access-primary sp-access-wide"
          disabled={
            unavailable || restoring || incomplete || (!field && !selected)
          }
        >
          {label}
        </button>
        {/* Management is omitted with a hidden address (#438); a session
            here still signs out, for example instead of sharing more. */}
        {hiddenAddress && signedIn && targetConnection && (
          <button
            type="button"
            disabled={unavailable}
            onClick={() => void act(() => app.disconnect(targetConnection.id))}
          >
            {m.controls.disconnect}
          </button>
        )}
      </form>
      {hiddenAddress && c && saved.length === 0 && selected && (
        <details>
          <summary>{m.controls.addresses}</summary>
          <p>{selected.url}</p>
        </details>
      )}
      {failure && <p role="alert">{error(failure.cause)}</p>}
    </div>
  );
}
