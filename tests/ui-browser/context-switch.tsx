import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  AppAccess,
  useApp,
  useAppState,
  useContextFilter,
  useDraftGuard,
} from '@sempods/app-sdk/react';
import { ContextSwitch, I18nProvider } from '@sempods/app-ui';

const podNames = {
  [location.origin + '/alice']: 'Privat',
  [location.origin + '/bob']: 'Familie/',
};
const look = { title: 'Groceries', label: 'List', icon: <span>K</span> };

/** The chooser that selects the Context the app works in. */
export function ContextSwitchGate() {
  return (
    <Fixture>
      <ContextSwitch {...look} podNames={podNames} />
    </Fixture>
  );
}

/** The same chooser as a view's filter (#522), with management (#523). */
export function ContextFilterGate() {
  const filter = useContextFilter({ podNames });
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Fixture
      management={{
        open,
        onClose: () => setOpen(false),
        focusTarget: trigger,
      }}
    >
      <ContextSwitch
        {...look}
        ref={trigger}
        onManage={() => setOpen(true)}
        texts={{ allContexts: 'Alle Listen' }}
        filter={filter}
      />
    </Fixture>
  );
}

// Only fixture controls live here: the chooser itself comes from the tarball.
function Fixture({
  children,
  management,
}: {
  readonly children: ReactNode;
  readonly management?: Partial<ComponentProps<typeof AppAccess>>;
}) {
  const actions = useApp();
  const state = useAppState();
  const [rtl, setRtl] = useState(false);
  const [dirty, setDirty] = useState(false);
  useDraftGuard(dirty, () => setDirty(false));
  return (
    <main className="p-4" dir={rtl ? 'rtl' : 'ltr'}>
      <I18nProvider locale={rtl ? 'ar' : 'de'}>{children}</I18nProvider>
      <label>
        <input
          type="checkbox"
          checked={rtl}
          onChange={(event) => setRtl(event.target.checked)}
        />
        Right-to-left layout
      </label>
      <AppAccess appName="Groceries" {...management} />
      <button onClick={() => void actions.connect(location.origin + '/bob')}>
        Connect second Pod
      </button>
      <button onClick={() => setDirty(true)}>Keep a draft</button>
      <button
        onClick={() => {
          const pod = state.connections.find((c) => c.podUrl.endsWith('/bob'));
          if (pod) void actions.refreshContexts(pod.id).catch(() => {});
        }}
      >
        Reload second Pod
      </button>
      <output aria-label="draft">{dirty ? 'dirty' : 'clean'}</output>
      <output aria-label="target">
        {
          state.connections.find((c) => c.id === state.activeId)
            ?.selectedContext
        }
      </output>
    </main>
  );
}
