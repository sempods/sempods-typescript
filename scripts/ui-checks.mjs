/* global document, Element, Event, getComputedStyle, history, innerHeight, innerWidth, location, MutationObserver, performance, requestAnimationFrame, window */
// The checks of the UI gate (scripts/test-ui-consumer.mjs), ported from the
// template's spike #120 (gate.mjs, roundtrip.mjs, interaction.mjs,
// evidence.mjs, contrast-selftest.mjs and routing-gate.mjs on
// sempods-apps-template branch claude/120-ui-spike). Each suite takes
// { browser, origin, engine } and returns results of the form
// { id, pass, ... }.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { actionsName, podActionsButton } from './pod-actions.mjs';

const contrastScript = readFileSync(
  join(import.meta.dirname, 'ui-contrast.js'),
  'utf8',
);
const EDIT = ' (edited)';
const xsd = 'http://www.w3.org/2001/XMLSchema#';
const startDate = 'https://schema.org/startDate';
const PLUMBER = 'Call the plumber about the kitchen tap';
const PERSONAL = 'Call the plumber (personal copy)';
const TRAIN = 'Book train tickets to Leipzig';

/** The plumber task of the fixture Pod: its IRI, address and two Contexts. */
function plumberTask(origin) {
  const iri = origin + '/alice/tasks/1';
  const id = Buffer.from(iri, 'utf8').toString('base64url');
  return {
    iri,
    id,
    at: `/tasks/${id}`,
    work: origin + '/alice/_system/contexts/work',
    personal: origin + '/alice/_system/contexts/personal',
  };
}

/** The page's address: path and query. */
function addressOf(page) {
  const url = new URL(page.url());
  return url.pathname + url.search;
}

/**
 * The key that moves the focus to the next control. WebKit on macOS follows
 * Safari's default and skips buttons on Tab; Option+Tab reaches them.
 */
const tabKey = (engine) =>
  engine === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';

/**
 * Page script for the gate (#469): records the last ResizeObserver callbacks
 * (observed element and size, by time) and, when the browser reports a
 * ResizeObserver loop, keeps them with the trigger's and the open popover's
 * geometry at that moment, so the page error says which observer looped.
 */
function resizeLoopProbe() {
  const describe = (el) =>
    el.tagName.toLowerCase() +
    (el.dataset?.slot ? `[${el.dataset.slot}]` : '') +
    (el.getAttribute('role') ? `{${el.getAttribute('role')}}` : '') +
    (el.dataset?.placement ? `@${el.dataset.placement}` : '');
  const recent = [];
  window.__sempodsResizeLoops = [];
  const Native = window.ResizeObserver;
  if (!Native) return;
  window.ResizeObserver = class extends Native {
    constructor(callback) {
      super((entries, observer) => {
        recent.push(
          `${performance.now().toFixed(1)} ` +
            entries
              .map(
                (e) =>
                  `${describe(e.target)} ${e.contentRect.width.toFixed(1)}x${e.contentRect.height.toFixed(1)}`,
              )
              .join(', '),
        );
        if (recent.length > 16) recent.shift();
        callback.call(observer, entries, observer);
      });
    }
  };
  window.addEventListener('error', (event) => {
    if (!/ResizeObserver loop/.test(event.message)) return;
    // What an overlay's position reads: its trigger and its own limits.
    const trigger = document
      .querySelector('[aria-expanded=true]')
      ?.getBoundingClientRect();
    const popover = document.querySelector('[data-slot=popover-content]');
    const box = popover?.getBoundingClientRect();
    window.__sempodsResizeLoops.push(
      `at ${performance.now().toFixed(1)}; trigger ${trigger ? trigger.top.toFixed(3) : '-'}; popover ${popover?.getAttribute('style') ?? '-'} rect ${box ? [box.top, box.height].map((n) => n.toFixed(1)).join('/') : '-'} scroll ${popover ? `${popover.scrollHeight}/${popover.clientHeight}` : '-'}; last callbacks: ${recent.join(' | ')}`,
    );
  });
}

/** The ResizeObserver loops the probe kept on this page. */
const resizeLoops = (page) =>
  page.evaluate(() => window.__sempodsResizeLoops ?? []).catch(() => []);

async function newPage(browser, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: 'en-GB',
    ...options,
  });
  context.setDefaultTimeout(10000);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { context, page, errors };
}

/** The Context chooser of the SDK's sign-in. */
const chooser = (page) => page.getByLabel(/Data context|Datenkontext/);

/**
 * Signs in to the fixture Pod on `address` and chooses its "work" context,
 * unless `choose` is false.
 */
async function signIn(page, origin, address = '/', { choose = true } = {}) {
  await fetch(origin + '/__reset');
  await page.goto(origin + address);
  await page.getByLabel(/^(Pod address|Pod-Adresse)$/).fill(origin + '/alice');
  await page.getByRole('button', { name: /^(Sign in|Anmelden)$/ }).click();
  if (!choose) return;
  await chooser(page).selectOption({ label: 'work' });
  await loaded(page);
}

/**
 * Waits until the page shows the Pod's tasks, so its connection and Context
 * catalogue reads are done. WebKit reports a read that a navigation cancels
 * as a page error.
 */
function loaded(page) {
  return page
    .locator('.zen-title, .gate-list a')
    .first()
    .waitFor({ timeout: 15000 });
}

/** Types the edit at the end of the task's title, as a person does. */
async function typeEdit(page, title) {
  await title.click();
  await title.press('End');
  await page.keyboard.type(EDIT);
}

/** Whether the task's title still ends with the edit. */
async function editKept(title) {
  return (await title.inputValue({ timeout: 2000 }).catch(() => '')).endsWith(
    EDIT,
  );
}

/** Answers the SDK's leave question, if it asks: keep editing, or discard. */
async function answerLeave(page, choice) {
  const confirm = page.getByRole('alertdialog');
  const asked = await shown(confirm, 3000);
  if (asked) {
    const buttons = confirm.getByRole('button');
    await (choice === 'keep' ? buttons.first() : buttons.last()).click();
    await hidden(confirm);
    await settle(page);
  }
  return asked;
}

// Checks take seconds and each Playwright action at most 10s; a check that
// never settles fails under its own name instead of holding the job until its
// timeout.
const CHECK_DEADLINE_MS = 120_000;

/** Runs one check; an exception is a failure with its first line as note. */
async function attempt(id, run, extra = {}) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(`check did not settle in ${CHECK_DEADLINE_MS / 1000}s`),
        ),
      CHECK_DEADLINE_MS,
    );
  });
  try {
    return { id, ...extra, ...(await Promise.race([run(), deadline])) };
  } catch (error) {
    return {
      id,
      ...extra,
      pass: false,
      note: 'error: ' + error.message.split('\n')[0],
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs one check on a shared page; the page errors that arrive while it runs
 * name it. One that a check leaves pending can arrive under the next one.
 */
async function attemptOn(errors, id, run) {
  const from = errors.length;
  const result = await attempt(id, run);
  for (let i = from; i < errors.length; i++) errors[i] = `${id}: ${errors[i]}`;
  return result;
}

/**
 * Waits until no finite animation or transition runs (at most 5s), then for
 * React to commit. Headless WebKit on Linux runs them far slower than their
 * durations, so a fixed pause can catch a closing menu or a focus outline
 * halfway; the end state is what the checks assert. It looks only in
 * animation frames: WebKit applies a finished transition's end value in the
 * next one, and under load no frame may come for hundreds of milliseconds,
 * so a check between frames read the focus outline at its starting colour.
 */
async function settle(page) {
  await page
    .evaluate(
      () =>
        new Promise((done) => {
          setTimeout(done, 5000);
          const check = () =>
            document
              .getAnimations()
              .some(
                (a) =>
                  a.playState === 'running' &&
                  a.effect?.getTiming().iterations !== Infinity,
              )
              ? requestAnimationFrame(check)
              : done();
          requestAnimationFrame(check);
        }),
    )
    .catch(() => {});
  await page.waitForTimeout(50);
}

/**
 * Waits until the task dialog just opened shows its fields and has been open
 * for 600ms. React Aria's useDialog focuses a dialog that has lost the focus
 * again 500ms after it opened, for VoiceOver (react-aria
 * `dialog/useDialog.mjs`); a menu or date chooser closed before then hands its
 * focus to the dialog instead of to its button. People take longer than that,
 * a script does not.
 */
async function dialogReady(page) {
  const opened = Date.now();
  await page
    .getByRole('dialog', { name: 'Details' })
    .getByRole('textbox')
    .first()
    .waitFor();
  await settle(page);
  await page.waitForTimeout(Math.max(0, 600 - (Date.now() - opened)));
}

/** Opens the first task of the Zen view by pointer. */
async function openTask(page) {
  await page.locator('.zen-title').click();
  await dialogReady(page);
}

/** Whether the element reaches the state within the time (default 10s). */
const reaches =
  (state) =>
  (locator, timeout = 10000) =>
    locator
      .first()
      .waitFor({ state, timeout })
      .then(
        () => true,
        () => false,
      );
const hidden = reaches('hidden');
const shown = reaches('visible');
const gone = reaches('detached');
/** Polls the focus description until it matches (at most 5s). */
async function focusUntil(page, pattern, describe = focusInfo) {
  let focus = await describe(page);
  for (let end = Date.now() + 5000; !pattern.test(focus) && Date.now() < end;) {
    await page.waitForTimeout(50);
    focus = await describe(page);
  }
  return focus;
}

/** The focused element and the layer it sits in. */
const focusInfo = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return 'body';
    const name =
      el.getAttribute('aria-label') ||
      el.textContent?.trim().slice(0, 24) ||
      '';
    const layer = el.closest('[role=alertdialog]')
      ? 'sdk-confirm'
      : el.closest('[role=dialog]')
        ? 'dialog'
        : 'page';
    return `${el.tagName.toLowerCase()}${name ? `"${name}"` : ''}@${layer}`;
  });

/**
 * Opens a trigger's popover with a quick click and with a 250ms press (#469,
 * #474). Passes when the trigger keeps still while held and the popover then
 * sits at the same distance from it as after the click: React Aria places it
 * against the trigger as it is when the press ends.
 */
async function pressedLikeClicked(page, trigger, content) {
  const gap = () =>
    trigger.evaluate((el) => {
      const t = el.getBoundingClientRect();
      const p = document
        .querySelector('[data-slot=popover-content]')
        .getBoundingClientRect();
      return p.top >= t.bottom ? p.top - t.bottom : t.top - p.bottom;
    });
  const close = async () => {
    await page.keyboard.press('Escape');
    await hidden(content);
    await settle(page);
  };
  await trigger.click();
  await content.waitFor();
  await settle(page);
  const quick = await gap();
  await close();
  const rest = await trigger.boundingBox();
  await page.mouse.move(rest.x + 20, rest.y + rest.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(250);
  const held = await trigger.boundingBox();
  await page.mouse.up();
  await content.waitFor();
  await settle(page);
  const slow = await gap();
  await close();
  return {
    pass: Math.abs(held.y - rest.y) < 0.1 && Math.abs(slow - quick) < 0.5,
    rest: rest.y,
    held: held.y,
    quick,
    slow,
  };
}

const gateChecks = {
  // Escape in a dirty field asks first; the dialog and the draft stay.
  'escape-field-dirty': async (c, page) => {
    await c.open();
    await c.dirty();
    await page.keyboard.press('Escape');
    await shown(c.confirm, 3000);
    const s = await c.state();
    return { pass: s.dialogOpen && s.confirmOpen && s.draftKept, ...s };
  },
  // Escape in the SDK confirmation closes only the confirmation.
  'escape-in-sdk-confirm': async (c, page) => {
    await c.open();
    await c.dirty();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await c.confirm.waitFor({ timeout: 3000 });
    await page.keyboard.press('Escape');
    await hidden(c.confirm);
    await focusUntil(page, /@dialog$/);
    const s = await c.state();
    return {
      pass:
        s.dialogOpen &&
        !s.confirmOpen &&
        s.draftKept &&
        s.focus.endsWith('@dialog'),
      ...s,
    };
  },
  // Escape with focus on the heading's Close asks through the guard.
  'escape-on-close-button': async (c, page) => {
    await c.open();
    await c.dirty();
    await page.getByRole('button', { name: 'Close', exact: true }).focus();
    await page.keyboard.press('Escape');
    await shown(c.confirm, 3000);
    const asked = await c.state();
    if (asked.confirmOpen) {
      await page.keyboard.press('Escape');
      await hidden(c.confirm);
    }
    const s = await c.state();
    return {
      pass: asked.confirmOpen && s.dialogOpen && s.draftKept && !s.confirmOpen,
      asked: asked.confirmOpen,
      ...s,
    };
  },
  // Close by pointer, Cancel in the SDK question: everything stays; the
  // question is on top, centred and keeps Tab.
  'close-click-cancel': async (c, page) => {
    await c.open();
    await c.dirty();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await c.confirm.waitFor({ timeout: 3000 });
    const top = await c.confirm.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(
        r.x + r.width / 2,
        r.y + r.height / 2,
      );
      return !!hit && el.contains(hit);
    });
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press(c.tab);
      await page.waitForTimeout(50);
    }
    const trapped = (await focusInfo(page)).endsWith('@sdk-confirm');
    const centred = await c.confirm.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return Math.abs(r.left + r.width / 2 - innerWidth / 2) < 4;
    });
    await c.confirm.getByRole('button').first().click();
    await hidden(c.confirm);
    const s = await c.state();
    return {
      pass:
        top &&
        trapped &&
        centred &&
        s.dialogOpen &&
        s.draftKept &&
        !s.confirmOpen,
      confirmOnTop: top,
      confirmCentred: centred,
      tabTrappedInConfirm: trapped,
      ...s,
    };
  },
  // Escape in the heading's menu closes only the menu.
  'escape-heading-menu': async (c, page) => {
    await c.open();
    await c.dirty();
    await page.getByRole('button', { name: 'Task menu' }).click();
    await page.getByRole('menu').waitFor();
    // Opened completely, as a person sees it, before Escape.
    await settle(page);
    await page.keyboard.press('Escape');
    const menuOpen = !(await hidden(page.getByRole('menu')));
    await focusUntil(page, /Task menu/);
    const s = await c.state();
    return {
      pass:
        !menuOpen && s.dialogOpen && s.draftKept && /Task menu/.test(s.focus),
      menuOpen,
      ...s,
    };
  },
  // Escape in the date chooser inside the editor fields closes only it.
  'escape-date-chooser': async (c, page) => {
    await c.open();
    await c.dirty();
    await page.getByRole('button', { name: /^Start considering:/ }).click();
    await page.getByRole('grid').waitFor();
    await settle(page);
    await page.keyboard.press('Escape');
    const gridOpen = !(await hidden(page.getByRole('grid')));
    await focusUntil(page, /Start considering/);
    const s = await c.state();
    return {
      pass:
        !gridOpen &&
        s.dialogOpen &&
        s.draftKept &&
        !s.confirmOpen &&
        /Start considering/.test(s.focus),
      gridOpen,
      ...s,
    };
  },
  // The date chooser's trigger keeps still while pressed, so a slow press
  // places the popover as a quick click does. Placed against the pressed
  // shift, the height-limited popover was a pixel off and corrected itself
  // inside its ResizeObserver callback: a loop WebKit reports (#469).
  'date-chooser-still-while-pressed': async (c, page) => {
    await c.open();
    return pressedLikeClicked(
      page,
      page.getByRole('button', { name: /^Start considering:/ }),
      page.getByRole('grid'),
    );
  },
  // So does a kit Button in an app's own PopoverTrigger or DialogTrigger
  // (`?screen=popovers`). React Aria marks such a trigger with
  // `aria-expanded` but not `aria-haspopup`, so it too was pressed down a
  // pixel and its popover placed against the shift (#474).
  'popover-trigger-still-while-pressed': async (c, page) => {
    await page.goto(c.origin + '/?screen=popovers');
    const runs = {};
    for (const name of ['Filter', 'Sort'])
      runs[name] = await pressedLikeClicked(
        page,
        page.getByRole('button', { name, exact: true }),
        page.getByRole('dialog', { name }),
      );
    return {
      pass: Object.values(runs).every((run) => run.pass),
      ...runs,
    };
  },
  // Escape in the SDK delete question closes only that question.
  'escape-delete-confirm': async (c, page) => {
    await c.open();
    await c.dirty();
    await c.dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    const asked = await shown(c.confirm, 3000);
    if (asked) {
      await page.keyboard.press('Escape');
      await hidden(c.confirm);
    }
    const s = await c.state();
    return { pass: asked && s.dialogOpen && !s.confirmOpen, asked, ...s };
  },
  // Tab stays in the dialog; the page behind is inert or hidden.
  'focus-trapped-in-dialog': async (c, page) => {
    await c.open();
    const seen = new Set();
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press(c.tab);
      await page.waitForTimeout(50);
      seen.add(await focusInfo(page));
    }
    const inert = await page.evaluate(() => {
      const header = document.querySelector('.gate-header');
      return (
        !!header &&
        (!!header.closest('[inert]') || !!header.closest('[aria-hidden=true]'))
      );
    });
    const layers = new Set([...seen].map((f) => f.split('@')[1] ?? f));
    return {
      pass: !layers.has('page') && !layers.has('body') && inert,
      focused: [...seen].join(' | '),
      backgroundInertOrHidden: inert,
    };
  },
  // A clean dialog opened by keyboard closes on Escape and returns focus to
  // its opener. (WebKit does not focus a link on a mouse click.)
  'escape-clean-restores-focus': async (c, page) => {
    await page.locator('.zen-title').focus();
    await page.keyboard.press('Enter');
    await c.title.waitFor();
    await page.waitForTimeout(250);
    await c.title.focus();
    await page.keyboard.press('Escape');
    await hidden(c.dialog);
    await focusUntil(page, /@page$/);
    const s = await c.state();
    return {
      pass: !s.dialogOpen && /^a"/.test(s.focus) && s.focus.endsWith('@page'),
      ...s,
    };
  },
  // After a cancelled close, an explicit Save still works.
  'save-after-cancels': async (c, page) => {
    await c.open();
    await c.dirty();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await c.confirm.waitFor({ timeout: 3000 });
    await page.keyboard.press('Escape');
    await hidden(c.confirm);
    await c.dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await c.dialog.waitFor({ state: 'detached', timeout: 10000 });
    // The list reloads after the close.
    await shown(page.locator('.zen-title', { hasText: EDIT }));
    const saved = await page.locator('.zen-title').first().textContent();
    const s = await c.state();
    return {
      pass: !s.dialogOpen && !!saved?.endsWith(EDIT),
      savedTitle: saved,
      ...s,
    };
  },
  // Closed right after opening: it goes, nothing stays mounted.
  'close-right-after-open': async (c, page) => {
    await page.locator('.zen-title').click();
    await c.title.waitFor();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await c.dialog
      .waitFor({ state: 'detached', timeout: 10000 })
      .catch(() => {});
    const s = await c.state();
    return { pass: !s.dialogOpen && (await c.dialog.count()) === 0, ...s };
  },
  // A menu and a date chooser closed during their entry animation: they go
  // (React Aria unmounts an overlay only when its exit animation ends).
  'menu-close-right-after-open': async (c, page) => {
    await c.open();
    await page.getByRole('button', { name: 'Task menu' }).click();
    await page.getByRole('menu').waitFor();
    await page.keyboard.press('Escape');
    const gone = await hidden(page.getByRole('menu'));
    const s = await c.state();
    return { pass: gone && s.dialogOpen, menuGone: gone, ...s };
  },
  'chooser-close-right-after-open': async (c, page) => {
    await c.open();
    await page.getByRole('button', { name: /^Start considering:/ }).click();
    await page.getByRole('grid').waitFor();
    await page.keyboard.press('Escape');
    const gone = await hidden(page.getByRole('grid'));
    const s = await c.state();
    return { pass: gone && s.dialogOpen, chooserGone: gone, ...s };
  },
  // Phone and desktop width while editing: no remount, the draft stays, full
  // screen on the phone.
  'resize-keeps-draft': async (c, page) => {
    await c.open();
    await c.dirty();
    await page.setViewportSize({ width: 375, height: 760 });
    await page.waitForTimeout(300);
    const phone = await c.dialog.boundingBox();
    const s1 = await c.state();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(300);
    const s = await c.state();
    return {
      pass: s1.draftKept && s.draftKept && !!phone && phone.width >= 370,
      phoneWidth: phone?.width,
      ...s,
    };
  },
  // Back closes the routed dialog; Forward opens it again.
  'back-forward': async (c, page) => {
    await c.open();
    await page.goBack();
    const back = !(await hidden(c.dialog));
    await page.goForward();
    const forward = await shown(c.title);
    return {
      pass: !back && forward,
      openAfterBack: back,
      openAfterForward: forward,
    };
  },
  // Back with a dirty draft asks through the SDK's navigate; staying keeps
  // the dialog, the draft and the address.
  'back-dirty-stay': async (c, page) => {
    await c.open();
    await c.dirty();
    const address = addressOf(page);
    await page.goBack();
    const asked = await answerLeave(page, 'keep');
    await page.waitForTimeout(300);
    const s = await c.state();
    const kept = addressOf(page) === address;
    return {
      pass: asked && s.dialogOpen && s.draftKept && !s.confirmOpen && kept,
      asked,
      addressKept: kept,
      ...s,
    };
  },
  // Back with a dirty draft, then discard: the dialog closes.
  'back-dirty-discard': async (c, page) => {
    await c.open();
    await c.dirty();
    await page.goBack();
    const asked = await answerLeave(page, 'discard');
    await hidden(c.dialog);
    const s = await c.state();
    const left = !new URL(page.url()).pathname.startsWith('/tasks/');
    return {
      pass: asked && !s.dialogOpen && !s.confirmOpen && left,
      asked,
      left,
      ...s,
    };
  },
};

/**
 * Stage 1 of the spike: the dialog around an SDK editor, its 15 checks plus
 * menus and date choosers closed right after opening.
 */
async function gate({ browser, origin, engine }) {
  const tab = tabKey(engine);
  const { context, page, errors } = await newPage(browser);
  await page.addInitScript(resizeLoopProbe);
  await signIn(page, origin);
  const c = {
    tab,
    origin,
    dialog: page.getByRole('dialog', { name: 'Details' }),
    confirm: page.getByRole('alertdialog'),
    title: page.getByLabel('Title', { exact: true }),
    open: () => openTask(page),
    dirty: () => typeEdit(page, c.title),
    async state() {
      await settle(page);
      const dialogOpen = await c.dialog.isVisible();
      return {
        dialogOpen,
        confirmOpen: await c.confirm.isVisible(),
        draftKept: dialogOpen ? await editKept(c.title) : false,
        focus: await focusInfo(page),
      };
    },
  };
  const results = [];
  for (const [id, run] of Object.entries(gateChecks)) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(origin + '/');
    await page.locator('.zen-title').waitFor();
    await fetch(origin + '/__reset');
    results.push(await attemptOn(errors, id, () => run(c, page)));
    for (const loop of await resizeLoops(page))
      errors.push(`${id}: ResizeObserver loop context: ${loop}`);
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/** The tasks the fixture Pod stores. */
async function storedTasks(origin) {
  return (await fetch(origin + '/__store')).json();
}

/** The start date as the fixture Pod stores it. */
async function stored(origin, title) {
  const tasks = await storedTasks(origin);
  const task = tasks.find(
    (t) => t.body['https://schema.org/name']?.[0]?.['@value'] === title,
  );
  return { value: task?.body[startDate]?.[0] ?? null, version: task?.version };
}

const roundtripChecks = (page, origin) => {
  const trigger = page.getByRole('button', { name: /^Start considering:/ });
  const closed = () => gone(page.getByRole('dialog', { name: 'Details' }));
  async function openNamed(title) {
    await page.goto(origin + '/list');
    await page.getByRole('link', { name: title }).click();
    await dialogReady(page);
  }
  /** Opens the chooser, moves one day on and applies it, by keyboard. */
  async function chooseNextDay() {
    await trigger.click();
    await page.getByRole('grid').waitFor();
    await settle(page);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await hidden(page.getByRole('grid'));
  }
  return {
    // Select, Apply, Save; a fresh page reads the stored day back.
    async 'save-and-reread'() {
      const before = await stored(origin, PLUMBER);
      await openNamed(PLUMBER);
      await chooseNextDay();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const saved = await closed();
      const after = await stored(origin, PLUMBER);
      await page.reload();
      await openNamed(PLUMBER);
      const shown = await trigger.getAttribute('aria-label');
      return {
        pass:
          saved &&
          before.value?.['@value'] === '2026-10-28' &&
          after.value?.['@value'] === '2026-10-29' &&
          after.value?.['@type'] === xsd + 'date' &&
          /29 Oct 2026$/.test(shown ?? ''),
        before: before.value,
        after: after.value,
        shownAfterReload: shown,
      };
    },
    // A chooser closed without Apply changes neither draft nor data.
    async 'cancel-chooser'() {
      const before = await stored(origin, PLUMBER);
      await openNamed(PLUMBER);
      await trigger.click();
      await page.getByRole('grid').waitFor();
      await settle(page);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      await hidden(page.getByRole('grid'));
      const shown = await trigger.getAttribute('aria-label');
      const saveEnabled = await page
        .getByRole('button', { name: 'Save', exact: true })
        .isEnabled();
      const after = await stored(origin, PLUMBER);
      return {
        pass:
          /28 Oct 2026$/.test(shown ?? '') &&
          !saveEnabled &&
          after.version === before.version &&
          after.value?.['@value'] === '2026-10-28',
        shown,
        saveEnabled,
        after: after.value,
      };
    },
    // A day applied, then the edit cancelled: nothing is written.
    async 'cancel-edit'() {
      const before = await stored(origin, PLUMBER);
      await openNamed(PLUMBER);
      await chooseNextDay();
      const changed = /29 Oct 2026$/.test(
        (await trigger.getAttribute('aria-label')) ?? '',
      );
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      const gone = await closed();
      const after = await stored(origin, PLUMBER);
      return {
        pass:
          changed &&
          gone &&
          after.version === before.version &&
          after.value?.['@value'] === '2026-10-28',
        changed,
        gone,
        after: after.value,
      };
    },
    // A stored zoned xsd:dateTime keeps its lexical value and datatype after a
    // title edit and a cancelled chooser; applying a day replaces it with an
    // xsd:date. The chooser starts at the day of the stored offset.
    async 'zoned-datetime'() {
      const before = await stored(origin, TRAIN);
      await openNamed(TRAIN);
      await trigger.click();
      await page.getByRole('grid').waitFor();
      await settle(page);
      const startDay = await page.evaluate(() =>
        document.activeElement?.getAttribute('aria-label'),
      );
      await page.keyboard.press('Escape');
      const title = page.getByLabel('Title', { exact: true });
      await title.fill(TRAIN + EDIT);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await closed();
      const kept = await stored(origin, TRAIN + EDIT);
      await openNamed(TRAIN + EDIT);
      await chooseNextDay();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await closed();
      const replaced = await stored(origin, TRAIN + EDIT);
      return {
        pass:
          before.value?.['@value'] === '2026-10-30T09:30:00+02:00' &&
          before.value?.['@type'] === xsd + 'dateTime' &&
          kept.value?.['@value'] === before.value['@value'] &&
          kept.value?.['@type'] === before.value['@type'] &&
          /30 October 2026/.test(startDay ?? '') &&
          replaced.value?.['@value'] === '2026-10-31' &&
          replaced.value?.['@type'] === xsd + 'date',
        chooserStartsAt: startDay,
        afterTitleEdit: kept.value,
        afterApplyingADay: replaced.value,
      };
    },
  };
};

/** Calendar-date persistence with the SDK's date field, in three zones. */
async function roundtrip({ browser, origin }) {
  const results = [];
  for (const timezoneId of [
    'Europe/Berlin',
    'Pacific/Kiritimati',
    'Pacific/Pago_Pago',
  ]) {
    const { context, page } = await newPage(browser, { timezoneId });
    await signIn(page, origin);
    for (const [id, run] of Object.entries(roundtripChecks(page, origin))) {
      await fetch(origin + '/__reset');
      results.push(await attempt(id, run, { timezoneId }));
    }
    await context.close();
  }
  return results;
}

const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el && el !== document.body
      ? `${el.getAttribute('role') ?? el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}"`
      : 'body';
  });

/** Moves the focus down a menu until it is on the named item. */
async function focusItem(page, name) {
  for (let i = 0; i < 6 && !new RegExp(name).test(await focused(page)); i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(100);
  }
}

/**
 * The date chooser's targets on a phone, also on a short screen: days and
 * month buttons at least 44 × 44px without overlap, Apply and Remove date
 * visible as it opens, no horizontal overflow, Apply reachable by Tab and
 * visible, focus back on the trigger.
 */
async function calendarTargets(page, origin, height, tab) {
  // Sizes as they settle, not halfway through the popover's zoom-in, which
  // headless WebKit on Linux can stretch over seconds.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  try {
    await page.setViewportSize({ width: 375, height });
    await page.goto(origin + '/');
    await openTask(page);
    const trigger = page.getByRole('button', { name: /^Start considering:/ });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('grid').waitFor();
    await settle(page);
    const boxes = await page.evaluate(() => {
      const grid = document.querySelector('[role=grid]');
      const popup = grid.closest('[data-slot=popover-content]');
      const days = [...grid.querySelectorAll('[role=gridcell] > *')].map((el) =>
        el.getBoundingClientRect(),
      );
      const nav = [...popup.querySelectorAll('[slot=previous], [slot=next]')]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0);
      const overlap = (a, b) =>
        a.x < b.x + b.width - 0.5 &&
        b.x < a.x + a.width - 0.5 &&
        a.y < b.y + b.height - 0.5 &&
        b.y < a.y + a.height - 0.5;
      let overlaps = 0;
      for (let i = 0; i < days.length; i++)
        for (let j = i + 1; j < days.length; j++)
          if (overlap(days[i], days[j])) overlaps++;
      const p = popup.getBoundingClientRect();
      // Apply and Remove date, as the chooser opens: inside the screen and on
      // top at their centre, without scrolling.
      const actions = [...popup.querySelectorAll('button')]
        .filter((b) => /^(Apply|Remove date)$/.test(b.textContent ?? ''))
        .map((b) => {
          const r = b.getBoundingClientRect();
          const hit = document.elementFromPoint(
            r.x + r.width / 2,
            r.y + r.height / 2,
          );
          return (
            r.top >= 0 &&
            r.bottom <= innerHeight &&
            !!hit &&
            b.contains(hit) &&
            Math.min(r.width, r.height) >= 44
          );
        });
      return {
        actionsOnOpen: actions.length === 2 && actions.every(Boolean),
        dayMin: Math.min(...days.map((r) => Math.min(r.width, r.height))),
        navMin: Math.min(...nav.map((r) => Math.min(r.width, r.height))),
        navCount: nav.length,
        overlaps,
        horizontalOverflow:
          document.scrollingElement.scrollWidth > innerWidth ||
          p.left < 0 ||
          p.right > innerWidth,
      };
    });
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    const apply = page.getByRole('button', { name: 'Apply', exact: true });
    let reached = false;
    for (let i = 0; i < 6 && !reached; i++) {
      await page.keyboard.press(tab);
      reached = await apply.evaluate((el) => el === document.activeElement);
    }
    const applyBox = await apply.boundingBox();
    const applyVisible =
      !!applyBox && applyBox.y >= 0 && applyBox.y + applyBox.height <= height;
    await page.keyboard.press('Enter');
    await hidden(page.getByRole('grid'));
    const label = await trigger.getAttribute('aria-label');
    const focusBack = /Start considering/.test(
      await focusUntil(page, /Start considering/, focused),
    );
    return {
      pass:
        boxes.actionsOnOpen &&
        boxes.dayMin >= 44 &&
        boxes.navMin >= 44 &&
        boxes.navCount === 2 &&
        boxes.overlaps === 0 &&
        !boxes.horizontalOverflow &&
        reached &&
        applyVisible &&
        /29 Oct 2026/.test(label ?? '') &&
        focusBack,
      ...boxes,
      applyReachedByTab: reached,
      applyVisible,
      label,
      focusBack,
    };
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  }
}

/** Keyboard use of the header menu and the date chooser; German texts. */
async function interaction({ browser, origin, engine }) {
  const tab = tabKey(engine);
  const { context, page } = await newPage(browser);
  await signIn(page, origin);
  const checks = {
    // Enter opens, ArrowRight opens View, ArrowLeft returns, Escape closes
    // the submenu first, then the menu, with focus back on the button;
    // choosing "List" closes the menu and checks it.
    async 'menu-keyboard'() {
      const menu = page.getByRole('button', { name: 'Menu', exact: true });
      await menu.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('menuitem', { name: 'View' }).waitFor();
      await focusItem(page, 'View');
      await page.keyboard.press('ArrowRight');
      await page.getByRole('menuitemradio', { name: 'Zen' }).waitFor();
      const zenChecked = await page
        .getByRole('menuitemradio', { name: 'Zen' })
        .getAttribute('aria-checked');
      await page.keyboard.press('ArrowLeft');
      const submenuClosedLeft = await hidden(
        page.getByRole('menuitemradio', { name: 'List' }),
      );
      await page.keyboard.press('ArrowRight');
      await shown(page.getByRole('menuitemradio', { name: 'List' }));
      await page.keyboard.press('Escape');
      await hidden(page.getByRole('menuitemradio', { name: 'List' }));
      const menuOpenAfterSubEscape = await page
        .getByRole('menuitem', { name: 'View' })
        .isVisible();
      if (menuOpenAfterSubEscape) {
        await page.keyboard.press('Escape');
        await hidden(page.getByRole('menu'));
      }
      const backOnTrigger = /Menu/.test(
        await focusUntil(page, /Menu/, focused),
      );
      await page.keyboard.press('Enter');
      await page.getByRole('menuitem', { name: 'View' }).waitFor();
      await focusItem(page, 'View');
      await page.keyboard.press('ArrowRight');
      await page.getByRole('menuitemradio', { name: 'List' }).waitFor();
      await focusItem(page, 'List');
      await page.keyboard.press('Enter');
      const menuClosed = await hidden(page.getByRole('menu'));
      const listShown = await shown(page.locator('.gate-list'));
      await menu.click();
      await page.getByRole('menuitem', { name: 'View' }).hover();
      await page.keyboard.press('ArrowRight');
      await page.getByRole('menuitemradio', { name: 'List' }).waitFor();
      const listChecked = await page
        .getByRole('menuitemradio', { name: 'List' })
        .getAttribute('aria-checked');
      return {
        pass:
          zenChecked === 'true' &&
          submenuClosedLeft &&
          backOnTrigger &&
          listShown &&
          menuClosed &&
          listChecked === 'true',
        zenChecked,
        submenuClosedLeft,
        menuOpenAfterSubEscape,
        backOnTrigger,
        listShown,
        menuClosed,
        listChecked,
      };
    },
    // Pods & access from the menu (#230): once the menu's popup has gone,
    // closing management with Escape or with a press on Close returns the
    // focus to the menu button, which the frame passes as `focusTarget`.
    // The button keeps the keyboard's ring after Escape, also after a Tab
    // inside management, and has none after a pointer's Close (#232).
    async 'menu-access-focus'() {
      const menu = page.getByRole('button', { name: 'Menu', exact: true });
      const sheet = page.getByRole('dialog', { name: /Pods & access/ });
      const ring = async () => {
        await settle(page);
        return menu.evaluate((el) => ({
          focusVisible: el.hasAttribute('data-focus-visible'),
          outline:
            getComputedStyle(el).outlineStyle === 'none'
              ? 'none'
              : `${getComputedStyle(el).outlineWidth} ${getComputedStyle(el).outlineStyle}`,
        }));
      };
      const shown = (r) =>
        r.focusVisible && r.outline !== 'none' && !r.outline.startsWith('0px');
      const open = async (how) => {
        if (how === 'keyboard') {
          await menu.focus();
          await page.keyboard.press('Enter');
          await page.getByRole('menuitem', { name: 'View' }).waitFor();
          await focusItem(page, 'Pods & access');
          await page.keyboard.press('Enter');
        } else {
          await menu.click();
          await page.getByRole('menuitem', { name: 'Pods & access' }).click();
        }
        await sheet.waitFor();
        // The popup unmounts after its exit; only then close management.
        return gone(page.getByRole('menu'));
      };
      const keyboardMenuGone = await open('keyboard');
      await page.keyboard.press('Escape');
      const keyboardClosed = await hidden(sheet);
      const afterEscape = await focusUntil(page, /Menu/, focused);
      const escapeRing = await ring();
      const tabMenuGone = await open('keyboard');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Escape');
      const tabClosed = await hidden(sheet);
      const afterTabEscape = await focusUntil(page, /Menu/, focused);
      const tabEscapeRing = await ring();
      const pointerMenuGone = await open('pointer');
      await sheet.getByRole('button', { name: 'Close', exact: true }).click();
      const pointerClosed = await hidden(sheet);
      const afterClose = await focusUntil(page, /Menu/, focused);
      const closeRing = await ring();
      return {
        pass:
          keyboardMenuGone &&
          keyboardClosed &&
          /Menu/.test(afterEscape) &&
          shown(escapeRing) &&
          tabMenuGone &&
          tabClosed &&
          /Menu/.test(afterTabEscape) &&
          shown(tabEscapeRing) &&
          pointerMenuGone &&
          pointerClosed &&
          /Menu/.test(afterClose) &&
          !closeRing.focusVisible &&
          closeRing.outline === 'none',
        keyboardMenuGone,
        afterEscape,
        escapeRing,
        afterTabEscape,
        tabEscapeRing,
        pointerMenuGone,
        afterClose,
        closeRing,
      };
    },
    // Pods & access groups by Pod (#386): the Pod's row and its actions
    // button are 44px targets, the actions open inside the viewport with the
    // focus on the first, and Escape returns to the button without closing
    // management. Connect another Pod, where offered, is a step of its own
    // whose Escape goes back to the list and to its trigger.
    async 'pods-management-rows'() {
      let stage = 'open';
      try {
        // Management's dialog, also while its step names it otherwise.
        const sheet = page.locator('dialog[data-sempods-ui="management"]');
        await page.getByRole('button', { name: 'Menu', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Pods & access' }).click();
        await sheet.waitFor();
        await gone(page.getByRole('menu'));
        const more = podActionsButton(sheet);
        const toggle = sheet.locator('.sp-pod-toggle').first();
        const size = (locator) =>
          locator.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return { width: r.width, height: r.height };
          });
        stage = 'sizes';
        const moreSize = await size(more);
        const toggleSize = await size(toggle);
        stage = 'actions';
        await more.focus();
        await page.keyboard.press('Enter');
        // Located by class: in Firefox 159 under Playwright 1.65, reading
        // buttons below a role locator for this group crashed the page,
        // while the page's own reads did not. Its role and name are checked.
        const actions = sheet.locator('.sp-pod-menu');
        await actions.waitFor();
        const group = await actions.evaluate((el) => ({
          role: el.getAttribute('role'),
          name: el.getAttribute('aria-label'),
        }));
        const box = await actions.boundingBox();
        const viewport = page.viewportSize();
        const names = await actions.locator('button').allTextContents();
        const firstFocused = await actions
          .locator('button')
          .first()
          .evaluate((el) => el === document.activeElement);
        stage = 'escape';
        await page.keyboard.press('Escape');
        const actionsGone = await gone(actions);
        await settle(page);
        const backOnMore = await more.evaluate(
          (el) => el === document.activeElement,
        );
        // Back on ⋯ (Shift+Tab where Tab reaches buttons; WebKit on macOS
        // skips them) the actions stay open; Escape there closes them, not
        // the dialog.
        stage = 'escape on more';
        await page.keyboard.press('Enter');
        await actions.waitFor();
        await more.focus();
        const onMoreOpen = await more.evaluate(
          (el) =>
            el === document.activeElement &&
            el.getAttribute('aria-expanded') === 'true',
        );
        await page.keyboard.press('Escape');
        const closedFromMore = await gone(actions);
        await settle(page);
        const stillOpen = await sheet.isVisible();
        const add = sheet.getByRole('button', { name: 'Connect another Pod' });
        const offered = (await add.count()) > 0;
        let step = null;
        if (offered) {
          stage = 'step';
          await add.click();
          const heading = sheet.getByRole('heading', {
            name: 'Connect another Pod',
          });
          await heading.waitFor();
          const headingFocused = await heading.evaluate(
            (el) => el === document.activeElement,
          );
          const chooser =
            (await sheet
              .getByRole('combobox', { name: 'Pod address' })
              .count()) === 1;
          stage = 'back';
          await page.keyboard.press('Escape');
          await add.waitFor();
          await settle(page);
          step = {
            headingFocused,
            chooser,
            backOnAdd: await add.evaluate(
              (el) => el === document.activeElement,
            ),
            stillOpen: await sheet.isVisible(),
          };
        }
        await page.keyboard.press('Escape');
        const closed = await hidden(sheet);
        return {
          pass:
            moreSize.width >= 44 &&
            moreSize.height >= 44 &&
            toggleSize.height >= 44 &&
            box !== null &&
            box.x >= 0 &&
            box.x + box.width <= viewport.width &&
            group.role === 'group' &&
            actionsName.test(group.name ?? '') &&
            names.includes('Change access …') &&
            names.includes('Remove from this device') &&
            firstFocused &&
            actionsGone &&
            backOnMore &&
            onMoreOpen &&
            closedFromMore &&
            stillOpen &&
            (!step ||
              (step.headingFocused &&
                step.chooser &&
                step.backOnAdd &&
                step.stillOpen)) &&
            closed,
          moreSize,
          toggleSize,
          box,
          group,
          names,
          firstFocused,
          backOnMore,
          onMoreOpen,
          closedFromMore,
          offered,
          step,
        };
      } catch (error) {
        return { pass: false, stage, note: String(error).slice(0, 200) };
      }
    },
    // A row's quiet menu (sempods-apps-template#145, #116, #141): a ghost
    // button with a 44px target and no fill until it is used; its Priority
    // choices are a section of the menu, not a submenu; the unavailable
    // Urgent stays visible, arrow keys skip it and a press neither chooses
    // it nor closes the menu; a choice closes the menu and stays checked;
    // Escape returns the focus to the row's button.
    async 'row-menu-section'() {
      await page.goto(origin + '/list');
      await page.locator('.gate-list a').first().waitFor();
      const row = page.getByRole('button', { name: /: more$/ }).first();
      const button = await row.evaluate((el) => {
        const s = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        return {
          variant: el.dataset.variant,
          width: box.width,
          height: box.height,
          filled: !/^(rgba\(\d+, \d+, \d+, 0\)|transparent)$/.test(
            s.backgroundColor,
          ),
        };
      });
      await row.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('menu').waitFor();
      const submenu = await page
        .getByRole('menuitem', { name: 'Priority' })
        .count();
      const group = await page
        .getByRole('group', { name: 'Priority' })
        .getByRole('menuitemradio')
        .count();
      const urgent = page.getByRole('menuitemradio', { name: 'Urgent' });
      const urgentDisabled = await urgent.getAttribute('aria-disabled');
      const visited = [await focused(page)];
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press('ArrowDown');
        await page.waitForTimeout(100);
        visited.push(await focused(page));
      }
      const skipped = !visited.some((f) => /Urgent/.test(f));
      await urgent.click({ force: true });
      await settle(page);
      const openAfterPress = await page.getByRole('menu').isVisible();
      const urgentChecked = await urgent.getAttribute('aria-checked');
      // The press leaves the focus in the menu: an arrow key moves on to an
      // available choice or action.
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(150);
      const afterPress = await focused(page);
      await focusItem(page, 'High');
      const onHigh = await focused(page);
      await page.keyboard.press('Enter');
      const closed = await hidden(page.getByRole('menu'));
      const onRow = () => row.evaluate((el) => el === document.activeElement);
      await focusUntil(page, /button/, focused);
      const backOnRow = await onRow();
      await page.keyboard.press('Enter');
      await page.getByRole('menu').waitFor();
      const highChecked = await page
        .getByRole('menuitemradio', { name: 'High' })
        .getAttribute('aria-checked');
      await page.keyboard.press('Escape');
      const escaped = await hidden(page.getByRole('menu'));
      await focusUntil(page, /button/, focused);
      const afterEscape = await onRow();
      return {
        pass:
          button.variant === 'ghost' &&
          button.width >= 44 &&
          button.height >= 44 &&
          !button.filled &&
          submenu === 0 &&
          group === 3 &&
          urgentDisabled === 'true' &&
          skipped &&
          openAfterPress &&
          urgentChecked === 'false' &&
          /^menuitem/.test(afterPress) &&
          !/Urgent/.test(afterPress) &&
          closed &&
          backOnRow &&
          highChecked === 'true' &&
          escaped &&
          afterEscape,
        button,
        submenu,
        group,
        urgentDisabled,
        visited,
        openAfterPress,
        urgentChecked,
        afterPress,
        onHigh,
        closed,
        backOnRow,
        highChecked,
        afterEscape,
      };
    },
    // A decorative leading icon (#231): Pods & access keeps its label as
    // its whole name and leads typeahead; every row's label starts in one
    // column next to the 16px icon, and rows stay 44px high. Right to left
    // too: React Aria lays the menu out by the browser's locale (Arabic here).
    async 'menu-icon-columns'() {
      const measure = async (p) => {
        const menu = p.getByRole('button', { name: 'Menu', exact: true });
        await menu.focus();
        await p.keyboard.press('Enter');
        await p
          .getByRole('menuitem', { name: 'Pods & access', exact: true })
          .waitFor();
        await settle(p);
        const rows = await p.getByRole('menu').evaluate((list) =>
          [...list.querySelectorAll('[role=menuitem]')].map((item) => {
            const dir = getComputedStyle(item).direction;
            // Where the label's text starts, apart from any icon.
            const text = [...item.childNodes].find(
              (node) => node.nodeType === 3 && node.textContent.trim(),
            );
            const range = document.createRange();
            if (text) range.selectNodeContents(text);
            const box = text ? range.getBoundingClientRect() : null;
            const icon = item.querySelector('[aria-hidden=true] svg');
            return {
              label: text?.textContent.trim(),
              dir,
              start: box ? (dir === 'rtl' ? box.right : box.left) : null,
              height: item.getBoundingClientRect().height,
              icon: icon ? icon.getBoundingClientRect().width : null,
            };
          }),
        );
        const starts = rows.map((row) => row.start);
        const column =
          starts.every((start) => start !== null) &&
          Math.max(...starts) - Math.min(...starts) <= 0.5;
        return { column, rows };
      };
      const ltr = await measure(page);
      await page.keyboard.press('p');
      const typeahead = await focusUntil(page, /Pods & access/, focused);
      await page.keyboard.press('Escape');
      await hidden(page.getByRole('menu'));
      const arabic = await newPage(browser, { locale: 'ar-EG' });
      let rtl;
      try {
        await signIn(arabic.page, origin);
        rtl = await measure(arabic.page);
      } finally {
        await arabic.context.close();
      }
      const podsRow = ltr.rows.find((row) => row.label === 'Pods & access');
      return {
        pass:
          ltr.column &&
          ltr.rows.every((row) => row.dir === 'ltr' && row.height >= 44) &&
          rtl.column &&
          rtl.rows.every((row) => row.dir === 'rtl' && row.height >= 44) &&
          podsRow?.icon === 16 &&
          /Pods & access/.test(typeahead),
        ltr,
        rtl,
        typeahead,
      };
    },
    // #232: the menu's focus styles follow React Aria's input modality, in
    // light, dark and forced colors. A hovered row gets the accent surface
    // without a ring and turns neutral over the separator although it keeps
    // the focus; a pointer dismissal leaves no ring on the button; keyboard
    // focus draws one solid outline, inside the row in the menu and around
    // the button after Escape. Forced colors drop the surfaces: the focused
    // row draws the inner outline, also for the pointer, and other rows none.
    async 'menu-focus-modality'() {
      const menu = page.getByRole('button', { name: 'Menu', exact: true });
      const view = page.getByRole('menuitem', { name: 'View' });
      const sharing = page.getByRole('menuitem', { name: 'Pods & access' });
      const paint = (locator) =>
        locator.evaluate((el) => {
          const s = getComputedStyle(el);
          const box = el.getBoundingClientRect();
          const scroller = el.closest('[role=menu]')?.getBoundingClientRect();
          const grow = Math.max(
            0,
            parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset),
          );
          return {
            focused: el === document.activeElement,
            outline:
              s.outlineStyle === 'none'
                ? 'none'
                : `${s.outlineWidth} ${s.outlineStyle} ${s.outlineOffset}`,
            // A visible shadow with a spread: Tailwind's ring.
            ring: [
              ...s.boxShadow.matchAll(
                /((?:rgba?|oklch|oklab|color|lab|lch)\([^)]*\)|#[0-9a-f]+)\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px/g,
              ),
            ].some(
              (m) =>
                parseFloat(m[5]) > 0 &&
                !/^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(m[1]),
            ),
            filled: !/^(rgba\(\d+, \d+, \d+, 0\)|transparent)$/.test(
              s.backgroundColor,
            ),
            inside:
              !scroller ||
              (box.left - grow >= scroller.left - 0.5 &&
                box.right + grow <= scroller.right + 0.5 &&
                box.top - grow >= scroller.top - 0.5 &&
                box.bottom + grow <= scroller.bottom + 0.5),
          };
        });
      const inner = '2px solid -2px';
      const modes = {};
      for (const [mode, media] of Object.entries({
        light: { colorScheme: 'light', forcedColors: 'none' },
        dark: { colorScheme: 'dark', forcedColors: 'none' },
        forced: { colorScheme: 'light', forcedColors: 'active' },
      })) {
        await page.emulateMedia(media);
        const forced = media.forcedColors === 'active';
        await page.mouse.move(8, 400);
        await menu.click();
        await sharing.waitFor();
        const row = await sharing.boundingBox();
        const x = row.x + row.width / 2;
        await page.mouse.move(x, row.y + row.height / 2, { steps: 5 });
        await settle(page);
        const hovered = await paint(sharing);
        const separator = await page
          .locator('[data-slot=dropdown-menu-separator]')
          .boundingBox();
        await page.mouse.move(x, separator.y + separator.height / 2, {
          steps: 8,
        });
        await settle(page);
        const overSeparator = await paint(sharing);
        await page.mouse.click(8, 400);
        await hidden(page.getByRole('menu'));
        await settle(page);
        const afterPointer = await paint(menu);
        // Enter focuses View (a submenu trigger), ArrowDown a plain row.
        await page.keyboard.press('Enter');
        await view.waitFor();
        await settle(page);
        const keyboardSubTrigger = await paint(view);
        await page.keyboard.press('ArrowDown');
        await settle(page);
        const keyboardRow = await paint(sharing);
        const otherRow = await paint(view);
        await page.keyboard.press('Escape');
        await hidden(page.getByRole('menu'));
        await settle(page);
        const afterEscape = await paint(menu);
        const pass =
          (forced
            ? hovered.outline === inner &&
              overSeparator.focused &&
              overSeparator.outline === inner &&
              otherRow.outline === 'none'
            : hovered.filled &&
              hovered.outline === 'none' &&
              overSeparator.outline === 'none' &&
              !overSeparator.filled &&
              keyboardSubTrigger.filled &&
              keyboardRow.filled &&
              !otherRow.filled &&
              otherRow.outline === 'none') &&
          afterPointer.focused &&
          afterPointer.outline === 'none' &&
          !afterPointer.ring &&
          keyboardSubTrigger.outline === inner &&
          keyboardSubTrigger.inside &&
          keyboardRow.focused &&
          keyboardRow.outline === inner &&
          keyboardRow.inside &&
          afterEscape.focused &&
          afterEscape.outline === '2px solid 2px' &&
          !afterEscape.ring;
        modes[mode] = {
          pass,
          hovered,
          overSeparator,
          afterPointer,
          keyboardSubTrigger,
          keyboardRow,
          otherRow,
          afterEscape,
        };
      }
      await page.emulateMedia({ colorScheme: null, forcedColors: null });
      return {
        pass: Object.values(modes).every((m) => m.pass),
        ...modes,
      };
    },
    // Focus starts on the chosen day; arrows, PageDown, Enter and Apply.
    async 'calendar-keyboard'() {
      await openTask(page);
      const trigger = page.getByRole('button', { name: /^Start considering:/ });
      await trigger.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('grid').waitFor();
      await settle(page);
      const start = await focused(page);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('PageDown');
      await page.keyboard.press('Enter');
      for (let i = 0; i < 6 && !/Apply/.test(await focused(page)); i++)
        await page.keyboard.press(tab);
      await page.keyboard.press('Enter');
      await hidden(page.getByRole('grid'));
      const label = await trigger.getAttribute('aria-label');
      const after = await focusUntil(page, /Start considering/, focused);
      // The seed day is 28 Oct 2026: one day and one month later.
      return {
        pass:
          /28 October 2026/.test(start) &&
          /29 Nov 2026/.test(label ?? '') &&
          /Start considering/.test(after),
        start,
        label,
        after,
      };
    },
    // Opening again while the dismissed popover still animates out starts
    // from the draft, not from the dismissed typed day.
    async 'calendar-reopen-during-exit'() {
      await openTask(page);
      const trigger = page.getByRole('button', { name: /^Start considering:/ });
      const typed = page.getByRole('textbox', { name: 'Day (YYYY-MM-DD)' });
      await trigger.click();
      await typed.fill('2027-12-24');
      await page.keyboard.press('Escape');
      const exiting = await page.evaluate(() =>
        Boolean(
          document.querySelector('[data-slot=popover-content][data-exiting]'),
        ),
      );
      await trigger.click();
      await page.getByRole('grid').waitFor();
      await settle(page);
      const reopened = await typed.inputValue();
      const label = await trigger.getAttribute('aria-label');
      await page.getByRole('button', { name: 'Apply', exact: true }).click();
      await hidden(page.getByRole('grid'));
      const applied = await trigger.getAttribute('aria-label');
      return {
        pass:
          reopened === '2026-10-28' &&
          /28 Oct 2026/.test(label ?? '') &&
          /28 Oct 2026/.test(applied ?? ''),
        exiting,
        reopened,
        label,
        applied,
      };
    },
    'calendar-targets-375x812': () => calendarTargets(page, origin, 812, tab),
    'calendar-targets-375x560': () => calendarTargets(page, origin, 560, tab),
    // German: month names and Monday first through the SDK locale; the
    // adapters' and the SDK's texts.
    async 'calendar-german'() {
      await page.goto(origin + '/?lang=de');
      await openTask(page);
      await page.getByRole('button', { name: /^Vormerken ab:/ }).click();
      await page.getByRole('grid').waitFor();
      const { heading, firstDay } = await page.evaluate(() => {
        const popup = document
          .querySelector('[role=grid]')
          ?.closest('[data-slot=popover-content]');
        const header = popup?.querySelector('th');
        return {
          heading: popup?.textContent?.slice(0, 40),
          firstDay: header?.getAttribute('aria-label') ?? header?.textContent,
        };
      });
      const apply = await page
        .getByRole('button', { name: 'Übernehmen', exact: true })
        .count();
      const remove = await page
        .getByRole('button', { name: 'Datum entfernen', exact: true })
        .count();
      await page.keyboard.press('Escape');
      const close = await page
        .getByRole('button', { name: 'Schließen', exact: true })
        .count();
      const save = await page
        .getByRole('button', { name: 'Speichern' })
        .count();
      return {
        pass:
          /Oktober/.test(heading ?? '') &&
          /^(Mo|M$)/.test(firstDay?.trim() ?? '') &&
          apply === 1 &&
          remove === 1 &&
          close === 1 &&
          save > 0,
        heading,
        firstDay,
      };
    },
    // Removing the date of the optional field leaves no value in the draft.
    async 'calendar-remove'() {
      await openTask(page);
      const trigger = page.getByRole('button', { name: /^Start considering:/ });
      await trigger.click();
      await page
        .getByRole('button', { name: 'Remove date', exact: true })
        .click();
      await hidden(page.getByRole('grid'));
      const label = await trigger.getAttribute('aria-label');
      const save = page.getByRole('button', { name: 'Save', exact: true });
      const saveEnabled = await save.isEnabled();
      await save.click();
      const closed = await gone(page.getByRole('dialog', { name: 'Details' }));
      const after = await stored(origin, PLUMBER);
      return {
        pass:
          label === 'Start considering: No date' &&
          closed &&
          after.value === null,
        label,
        saveEnabled,
        closed,
        after: after.value,
        dialogText: closed
          ? undefined
          : await page.getByRole('dialog').first().innerText(),
      };
    },
    // Filter chips at 375px: Tab reaches the group on the chosen chip, an
    // arrow moves, Space chooses, Tab leaves the group. A chosen chip is
    // filled with the primary role and marked; chips are 44px high and the
    // page does not overflow.
    async 'chips-keyboard'() {
      await page.setViewportSize({ width: 375, height: 812 });
      try {
        await page.goto(origin + '/list');
        await page.locator('.gate-list a').first().waitFor();
        const open = page.getByRole('radio', { name: 'Open', exact: true });
        const all = page.getByRole('radio', { name: 'All', exact: true });
        const isFocused = (chip) =>
          chip.evaluate((el) => el === document.activeElement);
        await page.getByRole('button', { name: 'Menu', exact: true }).focus();
        for (let i = 0; i < 8 && !(await isFocused(open)); i++)
          await page.keyboard.press(tab);
        const onOpen = await isFocused(open);
        await page.keyboard.press('ArrowRight');
        const onAll = await isFocused(all);
        await page.keyboard.press('Space');
        await settle(page);
        const chosen = await all.getAttribute('aria-checked');
        await page.keyboard.press(tab);
        const left = await page.evaluate(
          () => document.activeElement?.closest('.gate-list') !== null,
        );
        const chips = await page.evaluate(() => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--primary)';
          document.body.append(probe);
          const primary = getComputedStyle(probe).color;
          probe.remove();
          return [
            ...document.querySelectorAll('[data-slot=toggle-group-item]'),
          ].map((chip) => ({
            height: chip.getBoundingClientRect().height,
            selected: chip.getAttribute('aria-checked') === 'true',
            marked: chip.querySelector('svg') !== null,
            filled: getComputedStyle(chip).backgroundColor === primary,
          }));
        });
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        );
        return {
          pass:
            onOpen &&
            onAll &&
            chosen === 'true' &&
            left &&
            chips.length === 2 &&
            chips.every(
              (c) =>
                c.height >= 44 &&
                c.marked === c.selected &&
                c.filled === c.selected,
            ) &&
            !overflow,
          onOpen,
          onAll,
          chosen,
          left,
          chips,
          overflow,
        };
      } finally {
        await page.setViewportSize({ width: 1280, height: 800 });
      }
    },
    // The Zen actions' group: the dock's full width at 375px, at most 26rem
    // and centred at 1280px; the labelled action takes the free width, the
    // round ones keep theirs, none overlap and each is its own Tab stop.
    async 'action-group-width'() {
      const measure = async (width) => {
        await page.setViewportSize({ width, height: width < 600 ? 812 : 800 });
        await page.goto(origin + '/');
        const group = page.getByRole('group', { name: 'Task actions' });
        await group.waitFor();
        await settle(page);
        return group.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const parent = el.parentElement.getBoundingClientRect();
          return {
            width: box.width,
            parent: parent.width,
            centred:
              Math.abs(box.left - parent.left - (parent.right - box.right)) < 1,
            actions: [...el.children].map((child) => {
              const r = child.getBoundingClientRect();
              return {
                shape: child.dataset.shape,
                tabIndex: child.tabIndex,
                left: r.left,
                right: r.right,
                width: r.width,
                height: r.height,
              };
            }),
          };
        });
      };
      try {
        const phone = await measure(375);
        const desktop = await measure(1280);
        const fits = ({ actions }) => {
          const round = actions.find((a) => a.shape === 'round');
          return (
            actions.length === 3 &&
            actions.every(
              (a, i) =>
                a.height >= 44 &&
                a.tabIndex === 0 &&
                (i === 0 || a.left >= actions[i - 1].right),
            ) &&
            actions
              .filter((a) => a.shape === 'pill')
              .every((a) => a.width > round.width)
          );
        };
        return {
          pass:
            Math.abs(phone.width - phone.parent) < 1 &&
            desktop.width <= 416.5 &&
            desktop.width < desktop.parent &&
            desktop.centred &&
            fits(phone) &&
            fits(desktop),
          phone,
          desktop,
        };
      } finally {
        await page.setViewportSize({ width: 1280, height: 800 });
      }
    },
    // sempods-apps-template#115: at 375px on a page taller than the screen,
    // with a scrollbar that takes width, the routed screen and the SDK's
    // Pods & access sheet stay inside the visible width, their Close
    // buttons included. Engines that draw overlay scrollbars skip it.
    async 'dialogs-with-page-scrollbar'() {
      const { context: tall, page: p } = await newPage(browser, {
        viewport: { width: 375, height: 812 },
      });
      try {
        await tall.addInitScript(() =>
          document.addEventListener('DOMContentLoaded', () => {
            const style = document.createElement('style');
            style.textContent =
              '::-webkit-scrollbar { width: 15px } ::-webkit-scrollbar-thumb { background: #888 }';
            document.head.append(style);
            const spacer = document.createElement('div');
            spacer.style.height = '300vh';
            document.body.append(spacer);
          }),
        );
        await signIn(p, origin, '/list');
        const gutter = await p.evaluate(
          () => innerWidth - document.documentElement.clientWidth,
        );
        if (gutter <= 0)
          return { pass: false, skip: 'no scrollbar that takes width' };
        const inside = (dialog) =>
          dialog.evaluate((el) => {
            const visible = document.documentElement.clientWidth;
            const box = el.getBoundingClientRect();
            const close = [...el.querySelectorAll('button')]
              .find((b) =>
                /^(Close|Schließen)$/.test(
                  b.ariaLabel ?? b.textContent?.trim() ?? '',
                ),
              )
              ?.getBoundingClientRect();
            return {
              visible,
              left: box.left,
              right: box.right,
              closeRight: close?.right ?? null,
              pass:
                box.left >= -0.5 &&
                box.right <= visible + 0.5 &&
                close !== undefined &&
                close.right <= visible + 0.5,
            };
          });
        await p.getByRole('button', { name: 'Menu', exact: true }).click();
        await p.getByRole('menuitem', { name: 'Pods & access' }).click();
        const sheetDialog = p.getByRole('dialog', { name: /Pods & access/ });
        await sheetDialog.waitFor();
        await settle(p);
        const sheet = await inside(sheetDialog);
        await p.keyboard.press('Escape');
        await hidden(sheetDialog);
        await p.goto(origin + '/tasks/add');
        const screenDialog = p.getByRole('dialog', { name: 'New task' });
        await screenDialog.waitFor();
        await settle(p);
        const screen = await inside(screenDialog);
        return { pass: sheet.pass && screen.pass, gutter, sheet, screen };
      } finally {
        await tall.close();
      }
    },
  };
  const results = [];
  for (const [id, run] of Object.entries(checks)) {
    await page.goto(origin + '/');
    await page.locator('.zen-title').waitFor();
    await fetch(origin + '/__reset');
    results.push(await attempt(id, run));
  }
  await context.close();
  return results;
}

/**
 * Tailwind and SDK cascade: the package's classes win over the SDK's element
 * rules inside SDK surfaces (layer order), and the bridge reaches the SDK's
 * own controls.
 */
async function integration({ browser, origin }) {
  const { context, page } = await newPage(browser);
  await signIn(page, origin);
  const results = [];
  results.push(
    await attempt('package-classes-in-sdk-editor', async () => {
      await page.goto(origin + '/?theme=fresh');
      await openTask(page);
      const styles = await page.evaluate(() => {
        const input = document.querySelector('[data-slot=input]');
        const trigger = [...document.querySelectorAll('button')].find((b) =>
          b.getAttribute('aria-label')?.startsWith('Start considering:'),
        );
        const s = (el) => getComputedStyle(el);
        return {
          insideEditor: !!input?.closest('[data-sempods-ui=editor]'),
          // Input: bg-transparent and rounded-lg (utilities) over the SDK's
          // field background and radius.
          inputBackground: s(input).backgroundColor,
          // The outline Button: its 1px border in the border role
          // (utilities) over the SDK's transparent border for buttons.
          triggerBorder: s(trigger).borderTopWidth,
          triggerBorderColor: s(trigger).borderTopColor,
          triggerHeight: s(trigger).height,
        };
      });
      return {
        pass:
          styles.insideEditor &&
          /^(rgba\(0, 0, 0, 0\)|transparent)$/.test(styles.inputBackground) &&
          styles.triggerBorder === '1px' &&
          styles.triggerBorderColor !== 'rgba(0, 0, 0, 0)' &&
          styles.triggerHeight === '44px',
        ...styles,
      };
    }),
  );
  results.push(
    await attempt('sdk-bridge', async () => {
      const values = await page.evaluate(() => {
        const save = [...document.querySelectorAll('button')].find(
          (b) => b.textContent === 'Save',
        );
        const field = document.querySelector('[data-sempods-ui=editor]');
        const probe = document.createElement('div');
        document.body.append(probe);
        const resolve = (v) => {
          probe.style.color = `var(${v})`;
          return getComputedStyle(probe).color;
        };
        const result = {
          savePrimary: getComputedStyle(save).backgroundColor,
          primary: resolve('--primary'),
          fieldLine:
            getComputedStyle(field).getPropertyValue('--sp-field-line'),
          focus: getComputedStyle(field).getPropertyValue('--sp-focus'),
          input: resolve('--input'),
          ring: resolve('--ring'),
        };
        probe.remove();
        return result;
      });
      return {
        pass:
          values.savePrimary === values.primary &&
          values.primary !== 'rgba(0, 0, 0, 0)' &&
          values.fieldLine.trim() !== '' &&
          values.focus.trim() !== '',
        ...values,
      };
    }),
  );
  await page.emulateMedia({ colorScheme: null });
  results.push(
    await attempt('reduced-motion', async () => {
      // The header menu opens with its zoom-in, and without one when the
      // person asks for reduced motion; measured as the menu is inserted,
      // before a 100ms animation could have ended.
      const animations = async (reducedMotion) => {
        await page.emulateMedia({ reducedMotion });
        await page.goto(origin + '/');
        await page.evaluate(() => {
          window.menuAnimation = new Promise((resolve) => {
            const observer = new MutationObserver(() => {
              const menu = document.querySelector(
                '[data-slot=dropdown-menu-content]',
              );
              if (!menu) return;
              observer.disconnect();
              resolve(getComputedStyle(menu).animationName);
            });
            observer.observe(document.body, { childList: true, subtree: true });
          });
        });
        await page.getByRole('button', { name: 'Menu', exact: true }).click();
        const name = await page.evaluate(() => window.menuAnimation);
        await page.keyboard.press('Escape');
        await hidden(page.getByRole('menu'));
        return name;
      };
      try {
        const normal = await animations('no-preference');
        const reduced = await animations('reduce');
        return {
          pass: normal !== 'none' && reduced === 'none',
          normal,
          reduced,
        };
      } finally {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
      }
    }),
  );
  await context.close();
  return results;
}

// [label, expected pass, kind, markup]: known failures must fail and readable
// cases must pass, or the checker's green result means nothing.
const contrastFixtures = [
  [
    'text-white-on-white',
    false,
    'text',
    '<p aria-label="fx" style="color:#fff">Invisible</p>',
  ],
  [
    'text-readable',
    true,
    'text',
    '<p aria-label="fx" style="color:#1f2933">Readable</p>',
  ],
  [
    'text-transparent',
    false,
    'text',
    '<p aria-label="fx" style="color:rgb(0 0 0 / .3)">Faint</p>',
  ],
  [
    'text-oklch',
    true,
    'text',
    '<p aria-label="fx" style="color:oklch(0.3 0.02 250)">Oklch</p>',
  ],
  [
    'text-large-3to1',
    true,
    'text-large',
    '<p aria-label="fx" style="color:#949494;font-size:24px">Large</p>',
  ],
  [
    'text-small-3to1',
    false,
    'text',
    '<p aria-label="fx" style="color:#949494;font-size:16px">Small</p>',
  ],
  [
    'value-white-on-white',
    false,
    'field-value',
    '<input aria-label="fx" value="Hidden" style="color:#fff;background:#fff;border:1px solid #767676">',
  ],
  [
    'value-readable',
    true,
    'field-value',
    '<input aria-label="fx" value="Shown" style="color:#1f2933;border:1px solid #767676">',
  ],
  [
    'textarea-low',
    false,
    'field-value',
    '<textarea aria-label="fx" style="color:#999;border:1px solid #767676">Grey</textarea>',
  ],
  [
    'placeholder-low',
    false,
    'placeholder',
    '<style>#ph1::placeholder{color:#ccc;opacity:1}</style><input id="ph1" aria-label="fx" placeholder="Hint" style="border:1px solid #767676">',
  ],
  [
    'placeholder-readable',
    true,
    'placeholder',
    '<style>#ph2::placeholder{color:#595959;opacity:1}</style><input id="ph2" aria-label="fx" placeholder="Hint" style="border:1px solid #767676">',
  ],
  [
    'icon-low',
    false,
    'icon',
    '<button aria-label="fx" style="border:0;background:#fff"><svg width="20" height="20" style="stroke:#ccc"><path d="M2 2L18 18" /></svg></button>',
  ],
  [
    'icon-readable',
    true,
    'icon',
    '<button aria-label="fx" style="border:0;background:#fff"><svg width="20" height="20" style="stroke:#333"><path d="M2 2L18 18" /></svg></button>',
  ],
  [
    'boundary-low',
    false,
    'field-boundary',
    '<input aria-label="fx" style="border:1px solid #eee;color:#000" value="x">',
  ],
  [
    'boundary-readable',
    true,
    'field-boundary',
    '<input aria-label="fx" style="border:1px solid #767676;color:#000" value="x">',
  ],
  // A borderless field framed by its wrapper (an input group, the SDK's Pod
  // address) is bounded by the wrapper's border; a divider is no frame.
  [
    'boundary-wrapper-low',
    false,
    'field-boundary',
    '<div style="border:1px solid #eee"><input aria-label="fx" style="border:0;color:#000" value="x"></div>',
  ],
  [
    'boundary-wrapper-readable',
    true,
    'field-boundary',
    '<div style="border:1px solid #767676"><input aria-label="fx" style="border:0;color:#000" value="x"></div>',
  ],
  [
    'boundary-wrapper-top-only',
    false,
    'field-boundary',
    '<div style="border-top:1px solid #767676"><input aria-label="fx" style="border:0;color:#000" value="x"></div>',
  ],
];
const focusFixtures = [
  [
    'focus-ring-50-teal',
    false,
    '<button aria-label="fx" class="f" style="--c:rgb(10 102 128 / .5)">Teal ring</button>',
  ],
  [
    'focus-outline-solid',
    true,
    '<button aria-label="fx" class="o">Solid</button>',
  ],
  [
    'focus-outline-low',
    false,
    '<button aria-label="fx" class="l">Low</button>',
  ],
];
const fixtureCss = `<style>body{margin:16px;background:#fff;color:#000;font:16px system-ui}
.f:focus-visible{outline:none;box-shadow:0 0 0 3px var(--c)}
.o:focus-visible{outline:2px solid #1f2933;outline-offset:2px}
.l:focus-visible{outline:2px solid #ddd;outline-offset:2px}</style>`;

// The rendered states of the reference screen.
const states = {
  async zen(page) {
    await page.locator('.zen-title').waitFor();
  },
  async menu(page) {
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('menuitem', { name: 'View' }).focus();
    await page.keyboard.press('ArrowRight');
    await page.getByRole('menuitemradio', { name: 'List' }).waitFor();
  },
  // The List view with its filter chips, "Open" chosen.
  async list(page) {
    await states.menu(page);
    await page.getByRole('menuitemradio', { name: 'List' }).click();
    await page.getByRole('radio', { name: 'Open', exact: true }).waitFor();
  },
  dialog: openTask,
  async date(page) {
    await states.dialog(page);
    await page.getByRole('button', { name: /^Start considering:/ }).click();
    await page.getByRole('grid').waitFor();
  },
  async confirm(page) {
    await states.dialog(page);
    await page.getByLabel('Title', { exact: true }).fill('Changed title');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('alertdialog').waitFor();
  },
  // The README's views as links, Zen the current one (#343).
  async tabs(page) {
    await page.getByRole('link', { name: 'Zen', exact: true }).waitFor();
  },
};
/** The query that loads a state's own page, after the theme's. */
const stateScreens = { tabs: '&screen=tabs' };
// Both palettes (the package default and the app's "fresh") with every
// action and secondary variant at least once.
const variants = [
  ['default', 'solid', 'tonal'],
  ['default', 'inverted', 'outline'],
  ['fresh', 'solid', 'text'],
  ['fresh', 'inverted', 'tonal'],
];
const combos = process.env.UI_COMBOS === '0' ? [] : variants;
/** Signed-in pages that measure the contrast checks side by side. */
const contrastPages = 4;

/**
 * Rendered contrast (scripts/ui-contrast.js): its controls first, then each
 * state × palette and variants × light and dark × 375 and 1280px. Zen actions,
 * the unchosen filter chip and both view links are also measured hovered and
 * pressed; controls reached by Tab with their focus indicator. A measurement of these states, not a full audit.
 */
async function contrast({ browser, origin, engine }) {
  const tab = tabKey(engine);
  const results = [];
  {
    const { context, page } = await newPage(browser);
    for (const [label, expected, kind, markup] of contrastFixtures) {
      await page.setContent(
        `<!doctype html>${fixtureCss}<body>${markup}</body>`,
      );
      await page.addScriptTag({ content: contrastScript });
      const hit = (await page.evaluate(() => window.uiContrast())).find(
        (r) => r.kind === kind && r.what.includes('"fx"'),
      );
      results.push({
        id: `control-${label}`,
        pass: !!hit && hit.pass === expected,
        measured: hit,
      });
    }
    for (const [label, expected, markup] of focusFixtures) {
      await page.setContent(
        `<!doctype html>${fixtureCss}<body><button>before</button>${markup}</body>`,
      );
      await page.addScriptTag({ content: contrastScript });
      await page.keyboard.press(tab);
      await page.keyboard.press(tab);
      await page.waitForTimeout(50);
      const hit = await page.evaluate(() => window.uiFocusIndicator());
      results.push({
        id: `control-${label}`,
        pass: !!hit && hit.pass === expected,
        measured: hit,
      });
    }
    await context.close();
  }
  // The reported blind spot: the task title made white on white must fail.
  const whiteOnWhite = (page) =>
    attempt('control-app-title-white-on-white', async () => {
      await states.dialog(page);
      await page.waitForTimeout(300);
      const failing = () =>
        page.evaluate(
          () =>
            window
              .uiContrast()
              .filter((r) => r.kind === 'field-value' && !r.pass).length,
        );
      const before = await failing();
      await page.getByLabel('Title', { exact: true }).evaluate((el) => {
        el.style.setProperty('color', '#fff', 'important');
        el.style.setProperty('background-color', '#fff', 'important');
      });
      // The input's colours transition (transition-colors, 150ms).
      await settle(page);
      const after = await failing();
      return { pass: before === 0 && after === 1, before, after };
    });
  const checks = [whiteOnWhite];
  for (const [theme, actions, secondary] of combos) {
    const query = `?theme=${theme}&actions=${actions}&secondary=${secondary}`;
    for (const scheme of ['light', 'dark'])
      for (const [state, reach] of Object.entries(states))
        for (const width of [375, 1280]) {
          const id = `${theme}/${actions}/${secondary} ${scheme} ${state} ${width}`;
          checks.push((page) =>
            attempt(id, async () => {
              await page.emulateMedia({ colorScheme: scheme });
              await page.setViewportSize({
                width,
                height: width < 600 ? 812 : 800,
              });
              await page.goto(
                origin + '/' + query + (stateScreens[state] ?? ''),
              );
              await reach(page);
              await settle(page);
              const measured = await page.evaluate(() => window.uiContrast());
              const tagged = (list, suffix) =>
                list.map((m) => ({ ...m, what: `${m.what} ${suffix}` }));
              const pressed = {
                zen: ['Complete', 'Not today', 'Previous task'],
                list: ['All'],
                tabs: ['Zen', 'List'],
              };
              const role = { list: 'radio', tabs: 'link' }[state] ?? 'button';
              for (const name of pressed[state] ?? []) {
                const target = page.getByRole(role, { name, exact: true });
                await target.hover();
                await settle(page);
                measured.push(
                  ...tagged(
                    await target.evaluate((el) => window.uiContrast(el)),
                    ':hover',
                  ),
                );
                // Pressed, released away from the button: nothing runs.
                await page.mouse.down();
                await settle(page);
                measured.push(
                  ...tagged(
                    await target.evaluate((el) => window.uiContrast(el)),
                    ':active',
                  ),
                );
                await page.mouse.move(1, 1);
                await page.mouse.up();
              }
              const focus = [];
              for (let i = 0; i < 8; i++) {
                await page.keyboard.press(tab);
                await settle(page);
                const f = await page.evaluate(() => window.uiFocusIndicator());
                if (f && !focus.some((x) => x.what === f.what)) {
                  focus.push(f);
                  measured.push(
                    ...tagged(
                      await page.evaluate(() =>
                        window.uiContrast(document.activeElement),
                      ),
                      ':focus',
                    ),
                  );
                }
              }
              const failures = [
                ...new Map(
                  measured
                    .filter((m) => !m.pass)
                    .map((f) => [f.kind + f.what + f.fg + f.bg, f]),
                ).values(),
              ];
              const min = (kind) =>
                Math.min(
                  ...measured
                    .filter((m) => m.kind === kind)
                    .map((m) => m.ratio),
                );
              // The SDK's actions are measured too: Cancel in the editor,
              // both answers of the confirmation.
              const sdkActions = new Set(
                measured
                  .filter((m) => m.what.startsWith('button[sdk:'))
                  .map((m) => m.what),
              ).size;
              const sdkNeeded = { dialog: 1, confirm: 2 }[state] ?? 0;
              return {
                pass:
                  measured.length > 0 &&
                  failures.length === 0 &&
                  sdkActions >= sdkNeeded &&
                  focus.every((f) => f.pass),
                sdkActions,
                checked: measured.length,
                minText: min('text'),
                minIcon: min('icon'),
                minField: min('field-boundary'),
                minFocus: Math.min(...focus.map((f) => f.ratio)),
                failures,
                focusFailures: focus.filter((f) => !f.pass),
              };
            }),
          );
        }
  }
  // Each check loads its own state, so the checks share a few signed-in pages
  // and run side by side; the results keep their order.
  const measured = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: contrastPages }, async () => {
      // Colours as they settle, not halfway through a fade-in (see calendarTargets).
      const { context, page } = await newPage(browser, {
        reducedMotion: 'reduce',
      });
      try {
        await context.addInitScript(contrastScript);
        await signIn(page, origin);
        for (let i = next++; i < checks.length; i = next++)
          measured[i] = await checks[i](page);
      } finally {
        await context.close();
      }
    }),
  );
  results.push(...measured);
  return results;
}

/** Whether `condition` holds within the time (default 10s), polled. */
async function until(page, condition, timeout = 10000) {
  for (const end = Date.now() + timeout; ;) {
    if (await condition().catch(() => false)) return true;
    if (Date.now() > end) return false;
    await page.waitForTimeout(50);
  }
}

/** The task's routing matrix, from the template's routing spike #114. */
const routingChecks = (page, origin) => {
  const { iri: task, id, at, work, personal } = plumberTask(origin);
  const withSource = (context, action = '') =>
    `${at}${action}?context=${encodeURIComponent(context)}`;
  const details = page.getByRole('dialog', { name: /^(Details|Not today)$/ });
  const title = details.getByLabel('Title', { exact: true });
  const closeButton = details.getByRole('button', {
    name: 'Close',
    exact: true,
  });
  const confirm = page.getByRole('alertdialog');
  const notFound = page.getByRole('dialog', { name: 'Not found' });
  const zenTitle = page.locator('.zen-title');
  const plumberLink = page.getByRole('link', { name: /^Call the plumber/ });
  // Decoded, so the router's percent-encoding of the same address compares
  // equal.
  const url = () => new URL(page.url());
  const path = () => decodeURIComponent(addressOf(page));
  const pathname = () => url().pathname;
  const historyLength = () => page.evaluate(() => history.length);
  /** The history as the page sees it, for a failing check's result. */
  const historyNow = () =>
    page.evaluate(() => {
      const api = globalThis.navigation;
      const short = (url) => {
        const { pathname, search, hash } = new URL(url);
        return (
          (pathname.startsWith('/tasks/') ? '/tasks/…' : pathname) +
          (search.startsWith('?context') ? '' : search) +
          hash
        );
      };
      return {
        length: history.length,
        at: short(location.href),
        state: history.state,
        index: api?.currentEntry?.index,
        entries: api
          ?.entries()
          .map((e) => `${short(e.url)} ${e.key.slice(0, 4)}`),
      };
    });
  /**
   * Marks the current entry in its `history.state`, beside the router's
   * fields, which the router keeps when it writes the entry again. The gate
   * tells the entry apart by it also where the browser's entry key is not
   * readable, as in Firefox once its entry list drops the current entry.
   */
  const markEntry = (mark) =>
    page.evaluate(
      (m) => history.replaceState({ ...history.state, gateEntry: m }, ''),
      mark,
    );
  const isTask = (p) =>
    p.startsWith('/tasks/') && !/^\/tasks\/(add|new)$/.test(p);
  /** What is shown matches the address: the task dialog exactly on tasks. */
  const consistent = async () =>
    (await details.isVisible()) === isTask(pathname());
  /** The address is `expected`, and the task dialog is open or not. */
  const showing = (expected, open) => async () =>
    path() === expected && (await details.isVisible()) === open;
  /** On the task's address with its dialog open. */
  const onTask = async () => pathname() === at && (await title.isVisible());
  const dirty = () => typeEdit(page, title);
  const overview = async () => {
    await page.goto(origin + '/');
    await zenTitle.waitFor();
  };
  const openFromOverview = async () => {
    await page.goto(origin + '/');
    await zenTitle.click();
    await title.waitFor();
  };
  // Zen, then List through the menu: two entries of the same document.
  const toList = async () => {
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('menuitem', { name: 'View' }).click();
    await page.getByRole('menuitemradio', { name: 'List' }).click();
    await plumberLink.waitFor();
  };
  const toListInApp = async () => {
    await overview();
    await toList();
  };
  /** Opens the task from the list. */
  const openFromList = async () => {
    await plumberLink.click();
    await title.waitFor();
  };
  const answer = (choice) => answerLeave(page, choice);
  /** The task's name in a Context, among the stored tasks. */
  const nameIn = (tasks, context) =>
    tasks.find((t) => t.context === context && t.body['@id'] === task)?.body[
      'https://schema.org/name'
    ]?.[0]?.['@value'];
  return {
    async 'direct-entry-signed-in'() {
      await page.goto(origin + at);
      await title.waitFor();
      const read = await title.inputValue();
      return { pass: read === PLUMBER && path() === at, read, path: path() };
    },
    // A plain click switches in place: no reload, the source in the address.
    async 'link-plain-click-in-place'() {
      await overview();
      await page.evaluate(() => (window.marker = 'kept'));
      const href = await zenTitle.getAttribute('href');
      await zenTitle.click();
      await title.waitFor();
      const marker = await page.evaluate(() => window.marker);
      return {
        pass:
          href === withSource(work) &&
          path() === decodeURIComponent(withSource(work)) &&
          marker === 'kept',
        href,
        path: path(),
        noReload: marker === 'kept',
      };
    },
    async 'link-modified-click-new-tab'() {
      await overview();
      const opened = page.context().waitForEvent('page', { timeout: 5000 });
      await zenTitle.click({ modifiers: ['ControlOrMeta'] });
      const tab = await opened.catch(() => null);
      await tab?.waitForURL(/\/tasks\//).catch(() => {});
      const tabPath = tab ? new URL(tab.url()).pathname : null;
      await tab?.close();
      const open = await details.isVisible();
      return {
        pass: tabPath === at && path() === '/' && !open,
        newTab: tabPath,
        stayed: path(),
        open,
      };
    },
    async 'action-route'() {
      await page.goto(origin + '/');
      await page
        .getByRole('button', { name: 'Not today', exact: true })
        .click();
      await page
        .getByRole('dialog', { name: 'Not today' })
        .getByLabel('Title', { exact: true })
        .waitFor();
      return { pass: pathname() === at + '/postpone', path: path() };
    },
    async 'close-returns-to-opener'() {
      await page.goto(origin + '/list');
      await openFromList();
      const before = await historyLength();
      await closeButton.click();
      const back = await until(page, showing('/list', false));
      return {
        pass: back && (await plumberLink.isVisible()),
        path: path(),
        historyLength: [before, await historyLength()],
      };
    },
    async 'close-direct-entry-falls-back'() {
      await page.goto(origin + at);
      await title.waitFor();
      const before = await historyLength();
      await closeButton.click();
      const back = await until(page, showing('/', false));
      const after = await historyLength();
      return {
        pass: back && after === before,
        path: path(),
        historyLength: [before, after],
      };
    },
    async 'back-dirty-stay'() {
      await openFromOverview();
      await dirty();
      await page.goBack();
      const asked = await answer('keep');
      const stayed = await until(page, async () => pathname() === at);
      const kept = await editKept(title);
      return {
        pass: asked && stayed && kept,
        asked,
        draftKept: kept,
        path: path(),
      };
    },
    async 'back-dirty-discard'() {
      await openFromOverview();
      await dirty();
      await page.goBack();
      const asked = await answer('discard');
      const left = await until(page, showing('/', false));
      return { pass: asked && left, asked, path: path() };
    },
    async 'back-forward-clean'() {
      await openFromOverview();
      await page.goBack();
      const back = await until(page, showing('/', false));
      await page.goForward();
      const forward = await until(page, onTask);
      return { pass: back && forward, back, forward, path: path() };
    },
    // The legacy link becomes the canonical address by replacement.
    async 'legacy-query-link'() {
      await overview();
      const before = await historyLength();
      await page.goto(origin + '/?task=' + id);
      await title.waitFor();
      const canonical = await until(page, async () => path() === at);
      const after = await historyLength();
      return {
        pass: canonical && after === before + 1,
        path: path(),
        historyLength: [before, after],
      };
    },
    async 'not-found-and-invalid'() {
      await page.goto(origin + '/nowhere');
      const unknown = await notFound.textContent().catch(() => null);
      await loaded(page);
      await page.goto(origin + '/tasks/!!!');
      const invalid = await notFound.textContent().catch(() => null);
      return {
        pass:
          /does not lead/.test(unknown ?? '') &&
          /not valid/.test(invalid ?? '') &&
          path() === '/tasks/!!!',
        unknown,
        invalid,
      };
    },
    async 'reload-keeps-resource'() {
      await openFromOverview();
      await page.reload();
      await title.waitFor();
      return {
        pass: path() === decodeURIComponent(withSource(work)),
        path: path(),
      };
    },
    async 'menu-switches-view'() {
      await overview();
      await toList();
      return { pass: path() === '/list', path: path() };
    },

    // History moves while the SDK's question is open (Codex, template #121).
    async 'pending-back-forward-discard'() {
      await openFromOverview();
      await dirty();
      await page.goBack();
      await confirm.waitFor({ timeout: 3000 });
      await page.goForward();
      const asked = await answer('discard');
      const settled = await until(page, consistent);
      const state = { path: pathname(), open: await details.isVisible() };
      const kept = state.open && (await editKept(title));
      await page.goBack();
      const left = await until(page, showing('/', false));
      const askedAgain = await confirm.isVisible();
      return {
        pass: asked && settled && !kept && left && !askedAgain,
        state,
        draftKept: kept,
        askedAgain,
      };
    },
    async 'pending-back-forward-keep'() {
      await openFromOverview();
      await dirty();
      await page.goBack();
      await confirm.waitFor({ timeout: 3000 });
      await page.goForward();
      const asked = await answer('keep');
      const kept = await editKept(title);
      const stayed = await until(page, onTask);
      // The history still works: Back asks again.
      await page.goBack();
      const again = await answer('keep');
      const stillThere = await until(page, async () => pathname() === at);
      return {
        pass: asked && kept && stayed && again && stillThere,
        draftKept: kept,
        asksAgain: again,
        path: path(),
      };
    },
    async 'repeated-back-keep'() {
      await toListInApp();
      await openFromList();
      await dirty();
      await page.goBack();
      await confirm.waitFor({ timeout: 3000 });
      await page.goBack();
      const asked = await answer('keep');
      const stayed = await until(page, onTask);
      const kept = await editKept(title);
      return { pass: asked && stayed && kept, draftKept: kept, path: path() };
    },
    async 'repeated-back-discard'() {
      await toListInApp();
      await openFromList();
      await dirty();
      await page.goBack();
      await confirm.waitFor({ timeout: 3000 });
      await page.goBack();
      const asked = await answer('discard');
      const left = await until(page, showing('/', false));
      await page.goForward();
      const forward = await until(page, showing('/list', false));
      return { pass: asked && left && forward, left, forward, path: path() };
    },
    async 'multi-entry-traversal'() {
      await toListInApp();
      await openFromList();
      await page.evaluate(() => history.go(-2));
      const back = await until(page, showing('/', false));
      await page.evaluate(() => history.go(2));
      const forward = await until(page, onTask);
      return { pass: back && forward, back, forward, path: path() };
    },
    async 'reload-then-back'() {
      await openFromOverview();
      await page.reload();
      await title.waitFor();
      await page.goBack();
      const back = await until(page, showing('/', false));
      await page.goForward();
      const forward = await until(page, onTask);
      return { pass: back && forward, back, forward, path: path() };
    },
    // A fragment link adds an entry the router did not write (Codex, #208):
    // staying after two entries back returns to the task, not to the
    // fragment entry.
    async 'fragment-entry-back-keep'() {
      await toListInApp();
      await page.evaluate(() => (location.hash = 'section'));
      await until(page, async () => url().hash === '#section');
      await plumberLink.click();
      await title.waitFor();
      await dirty();
      await markEntry('task');
      const before = await historyNow();
      await page.evaluate(() => history.go(-2));
      const asked = await answer('keep');
      const stayed = await until(
        page,
        async () =>
          pathname() === at && url().hash === '' && (await consistent()),
      );
      const kept = await editKept(title);
      const after = await historyNow();
      // Back on the task's own entry, not on one rewritten as the task.
      const own = after.state?.gateEntry === 'task';
      return {
        pass: asked && stayed && kept && own,
        asked,
        draftKept: kept,
        own,
        before,
        after,
        url: page.url(),
      };
    },
    // Close after a fragment link's entry still returns to the opener
    // (Codex, #208), past the screen's fragment entry.
    async 'fragment-entry-close'() {
      await page.goto(origin + '/list');
      await openFromList();
      await page.evaluate(() => (location.hash = 'notes'));
      await until(page, async () => url().hash === '#notes');
      await closeButton.click();
      const back = await until(
        page,
        async () => (await showing('/list', false)()) && url().hash === '',
      );
      return { pass: back && (await plumberLink.isVisible()), url: page.url() };
    },
    // A replaced fragment keeps the entry (Codex, #208): Close still returns
    // to the opener, not one entry further.
    async 'fragment-replace-close'() {
      await page.goto(origin + '/list');
      await openFromList();
      await page.evaluate(() => location.replace('#notes'));
      await until(page, async () => url().hash === '#notes');
      await closeButton.click();
      const back = await until(
        page,
        async () => (await showing('/list', false)()) && url().hash === '',
      );
      return { pass: back && (await plumberLink.isVisible()), url: page.url() };
    },
    // A fragment link after Back and Forward through the router's own
    // entries (Codex, #468): the browser announces it by the Navigation
    // API's `navigate` event, so Close returns to the opener instead of
    // showing its fallback, the overview.
    async 'fragment-after-traversal-close'() {
      await toListInApp();
      await openFromList();
      for (const [delta, arrived] of [
        [-1, showing('/list', false)],
        [-1, showing('/', false)],
        [1, showing('/list', false)],
        [1, onTask],
      ]) {
        await page.evaluate((d) => history.go(d), delta);
        if (!(await until(page, arrived)))
          return { pass: false, stuck: delta, history: await historyNow() };
      }
      await page.evaluate(() => (location.hash = 'notes'));
      await until(page, async () => url().hash === '#notes');
      await closeButton.click();
      const back = await until(
        page,
        async () => (await showing('/list', false)()) && url().hash === '',
      );
      return {
        pass: back && (await plumberLink.isVisible()),
        url: page.url(),
        history: await historyNow(),
      };
    },
    // A reload on another script's entry after the router's own (Codex,
    // #468): Back still reaches the entries before it in the same document,
    // and its position stays unknown, so staying after a declined Back never
    // undoes towards the start and writes over the overview's entry.
    async 'reload-foreign-entry-back-keep'() {
      await overview();
      await markEntry('overview');
      await toList();
      await openFromList();
      await page.evaluate((a) => history.pushState(null, '', a), at);
      await page.reload();
      await title.waitFor();
      await dirty();
      await page.evaluate(() => history.go(-2));
      const asked = await answer('keep');
      const stayed = await until(
        page,
        async () => pathname() === at && (await consistent()),
      );
      const kept = await editKept(title);
      const after = await historyNow();
      const overviewKept = after.state?.gateEntry !== 'overview';
      return {
        pass: asked && stayed && kept && overviewKept,
        asked,
        draftKept: kept,
        overviewKept,
        after,
        url: page.url(),
      };
    },
    // Another script's entry between the list and the task (#468): a
    // declined Back onto it and past it returns to the task with the draft,
    // as the router finds the task's entry by its key.
    async 'foreign-entry-back-keep'() {
      await page.goto(origin + '/list');
      await plumberLink.waitFor();
      await page.evaluate(() =>
        history.pushState({ foreign: true }, '', '/list?panel'),
      );
      await openFromList();
      await dirty();
      const declined = [];
      for (const delta of [-1, -2]) {
        await markEntry(`task ${delta}`);
        const before = await historyNow();
        await page.evaluate((by) => history.go(by), delta);
        const asked = await answer('keep');
        const stayed = await until(
          page,
          async () => pathname() === at && (await consistent()),
        );
        const kept = await editKept(title);
        const after = await historyNow();
        declined.push({
          delta,
          asked,
          stayed,
          kept,
          // Back on the task's own entry, not on one rewritten as the task.
          own: after.state?.gateEntry === `task ${delta}`,
          before,
          after,
        });
      }
      return {
        pass: declined.every((d) => d.asked && d.stayed && d.kept && d.own),
        declined,
        url: page.url(),
      };
    },
    // Close returns to the list, the task's opener, past another script's
    // entry between them (#468).
    async 'foreign-entry-close'() {
      await page.goto(origin + '/list');
      await plumberLink.waitFor();
      await page.evaluate(() =>
        history.pushState({ foreign: true }, '', '/list?panel'),
      );
      await openFromList();
      await closeButton.click();
      const back = await until(
        page,
        async () =>
          (await showing('/list', false)()) &&
          !(await page.evaluate(() => history.state?.foreign)),
      );
      return { pass: back && (await plumberLink.isVisible()), url: page.url() };
    },
    // A path that starts with two slashes stays a path of this origin
    // (Codex, #208): its explicit page, no cross-origin history write.
    async 'double-slash-not-found'() {
      await page.goto(origin + '//unknown/path');
      const text = await notFound.textContent().catch(() => null);
      return {
        pass: /does not lead/.test(text ?? '') && path() === '//unknown/path',
        text,
        path: path(),
      };
    },
    // An invalid legacy link keeps its address and its error page.
    async 'invalid-legacy-stays'() {
      await page.goto(origin + '/?task=!!!');
      const text = await notFound.textContent().catch(() => null);
      return {
        pass: /not valid/.test(text ?? '') && path() === '/?task=!!!',
        text,
        path: path(),
      };
    },
    // The literal creation route wins over the resource pattern; its legacy
    // form becomes canonical.
    async 'creation-route-wins'() {
      const creation = page.getByRole('dialog', { name: 'New task' });
      await page.goto(origin + '/tasks/add');
      const add = await shown(creation);
      await loaded(page);
      await page.goto(origin + '/tasks/new');
      const legacy = await shown(creation);
      const canonical = await until(page, async () => path() === '/tasks/add');
      return { pass: add && legacy && canonical, path: path() };
    },

    // The source Context in the address (Codex, template #121): two Contexts
    // hold the same subject; reads and writes go to the one the address names.
    async 'source-named-in-links'() {
      await overview();
      const href = await zenTitle.getAttribute('href');
      return { pass: href === withSource(work), href };
    },
    async 'source-signed-in-read-and-write'() {
      await page.goto(origin + withSource(personal));
      await title.waitFor();
      const read = await title.inputValue();
      await title.fill('Personal copy, edited');
      await details.getByRole('button', { name: 'Save', exact: true }).click();
      await gone(details);
      const tasks = await storedTasks(origin);
      const personalNow = nameIn(tasks, personal);
      const workNow = nameIn(tasks, work);
      return {
        pass:
          read === PERSONAL &&
          personalNow === 'Personal copy, edited' &&
          workNow === PLUMBER,
        read,
        personalNow,
        workNow,
      };
    },
    async 'source-action-route'() {
      await page.goto(origin + withSource(personal, '/postpone'));
      const field = page
        .getByRole('dialog', { name: 'Not today' })
        .getByLabel('Title', { exact: true });
      await field.waitFor();
      const read = await field.inputValue();
      return { pass: read === PERSONAL, read };
    },
    async 'source-reload'() {
      await page.goto(origin + withSource(personal));
      await title.waitFor();
      await page.reload();
      await title.waitFor();
      const read = await title.inputValue();
      return {
        pass:
          path() === decodeURIComponent(withSource(personal)) &&
          read === PERSONAL,
        read,
        path: path(),
      };
    },
    // A named source the app cannot read: an explicit error, no editor in
    // another Context.
    async 'source-unavailable'() {
      await page.goto(
        origin + withSource(origin + '/alice/_system/contexts/nope'),
      );
      const alert = await shown(details.getByRole('alert'));
      const text = await details.getByRole('alert').textContent();
      const editors = await title.count();
      return {
        pass: alert && /not available/.test(text ?? '') && editors === 0,
        text,
        editors,
      };
    },
  };
};

/**
 * The routing matrix of the template's routing spike (#114, branch
 * claude/120-ui-spike, scripts/routing-gate.mjs): 29 checks of addresses,
 * links and history moves with the package's router, three of them signed
 * out, plus five from the reviews of #208: an unreadable source signed out,
 * fragment entries added and replaced, and a path with two leading slashes,
 * and two with another script's entry between the list and the task (#468),
 * which run again with the fragment checks without the Navigation API. Each
 * history check asserts the address and what is shown together.
 */
async function routing({ browser, origin }) {
  const results = [];
  const { at, personal } = plumberTask(origin);
  const sourced = (source) => `${at}?context=${encodeURIComponent(source)}`;
  // A title the task dialog shows, an alert in it, or the Not found text.
  // An address that names its source opens without a Context choice. Not
  // found covers the page: its Context choice waits, inert, behind it.
  const signedOut = [
    ['direct-entry-signed-out', at, { title: PLUMBER }],
    [
      'source-signed-out',
      sourced(personal),
      { title: PERSONAL, choose: false },
    ],
    [
      'source-unavailable-signed-out',
      sourced(origin + '/alice/_system/contexts/nope'),
      { alert: /not available/, choose: false },
    ],
    [
      'invalid-legacy-signed-out',
      '/?task=!!!',
      { notFound: /not valid/, choose: false, behind: true },
    ],
  ];
  for (const [id, address, expected] of signedOut) {
    const { context, page, errors } = await newPage(browser);
    results.push(
      await attempt(id, async () => {
        const choose = expected.choose ?? true;
        await signIn(page, origin, address, { choose });
        const details = page.getByRole('dialog', { name: 'Details' });
        let shows;
        if (expected.notFound)
          shows = expected.notFound.test(
            (await page
              .getByRole('dialog', { name: 'Not found' })
              .textContent()) ?? '',
          );
        else if (expected.alert)
          shows = expected.alert.test(
            (await details.getByRole('alert').textContent()) ?? '',
          );
        else {
          const field = details.getByLabel('Title', { exact: true });
          await field.waitFor();
          shows = (await field.inputValue()) === expected.title;
        }
        let asked = false;
        let behind = true;
        if (expected.behind) {
          await chooser(page).waitFor();
          behind = await chooser(page).evaluate(
            (el) => el.closest('[inert]') !== null,
          );
        } else asked = !choose && (await chooser(page).isVisible());
        const path = addressOf(page);
        return {
          pass:
            path === address &&
            shows &&
            !asked &&
            behind &&
            errors.length === 0,
          path,
          chooserShown: asked,
          chooserBehind: behind,
          errors,
        };
      }),
    );
    await context.close();
  }
  const { context, page, errors } = await newPage(browser);
  // A draft left by one check must not hold the next one's page load.
  page.on('dialog', (dialog) => void dialog.accept().catch(() => {}));
  await signIn(page, origin);
  for (const [id, run] of Object.entries(routingChecks(page, origin))) {
    // The previous check's page finishes its reads before the next navigation.
    await loaded(page).catch(() => {});
    await fetch(origin + '/__reset');
    results.push(await attemptOn(errors, id, run));
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  results.push(...(await withoutNavigationApi({ browser, origin })));
  return results;
}

/**
 * The routing checks of entries the router did not write, again with the
 * browser's Navigation API hidden (#468): every gate engine has it, as
 * current browsers do, so only this runs the router's own keys and its
 * position hints, as older Safari and Firefox versions need them.
 */
async function withoutNavigationApi({ browser, origin }) {
  const results = [];
  const { context, page, errors } = await newPage(browser);
  await context.addInitScript(() =>
    Object.defineProperty(window, 'navigation', {
      configurable: true,
      value: undefined,
    }),
  );
  page.on('dialog', (dialog) => void dialog.accept().catch(() => {}));
  try {
    await signIn(page, origin);
    const hidden = await page.evaluate(() => window.navigation === undefined);
    results.push({ id: 'navigation-api-hidden', pass: hidden });
    const checks = routingChecks(page, origin);
    // Without it, the router cannot tell a fragment link's entry from
    // another script's at the shown address, so it gives that entry no
    // position (see the unit tests); the fragment checks run with it only.
    for (const id of [
      'foreign-entry-back-keep',
      'foreign-entry-close',
      'reload-foreign-entry-back-keep',
    ]) {
      await loaded(page).catch(() => {});
      await fetch(origin + '/__reset');
      results.push(
        await attemptOn(errors, `${id}-without-navigation-api`, checks[id]),
      );
    }
  } finally {
    results.push({
      id: 'no-page-errors-without-navigation-api',
      pass: errors.length === 0,
      errors,
    });
    await context.close();
  }
  return results;
}

// Compare the packaged checker with the paint of both real button implementations.
// Canvas uses the same 8-bit sRGB output as a ThemeSample.
async function theme({ browser, origin }) {
  const { context, page } = await newPage(browser, { reducedMotion: 'reduce' });
  const results = [];
  try {
    await signIn(page, origin);
    for (const palette of ['default', 'fresh']) {
      await page.goto(origin + '/?theme=' + palette);
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        results.push(
          await attempt(`theme roles ${palette} ${scheme}`, () =>
            page.evaluate((scheme) => {
              const { samples } = window.readTheme(scheme);
              const report = window.checkTheme(scheme);
              return {
                pass:
                  report.pass && !report.skipped.length && samples.length === 6,
                failures: report.failures.map((f) => [
                  f.variant,
                  f.pair,
                  f.state,
                  f.backdrop,
                  f.foreground.colour,
                  f.surface.colour,
                  f.ratio,
                ]),
              };
            }, scheme),
          ),
        );
        for (const actions of ['solid', 'inverted'])
          for (const secondary of ['tonal', 'outline', 'text']) {
            results.push(
              await attempt(
                `sdk-action-parity ${palette}/${actions}/${secondary} ${scheme}`,
                async () => {
                  await page.goto(
                    `${origin}/?theme=${palette}&actions=${actions}&secondary=${secondary}`,
                  );
                  await page.locator('.zen-title').waitFor();
                  const expected = await page.evaluate((scheme) => {
                    const { samples, active } = window.readTheme(scheme);
                    return samples.find(
                      (s) =>
                        s.scheme === scheme &&
                        s.variant.actions === active.actions &&
                        s.variant.secondary === active.secondary,
                    ).colours;
                  }, scheme);
                  const mismatches = [];
                  const check = async (button, role, label) => {
                    await page.mouse.move(1, 1);
                    for (const hover of [false, true]) {
                      if (hover) await button.hover();
                      await settle(page);
                      const got = await button.evaluate((el) => {
                        const ctx = document
                          .createElement('canvas')
                          .getContext('2d', { willReadFrequently: true });
                        ctx.globalCompositeOperation = 'copy';
                        const hex = (css) => {
                          ctx.fillStyle = css;
                          ctx.fillRect(0, 0, 1, 1);
                          const pixel = ctx.getImageData(0, 0, 1, 1).data;
                          return (
                            '#' +
                            Array.from(
                              pixel.slice(0, pixel[3] === 255 ? 3 : 4),
                              (c) => c.toString(16).padStart(2, '0'),
                            ).join('')
                          );
                        };
                        const style = getComputedStyle(el);
                        return [
                          hex(style.backgroundColor),
                          hex(style.color),
                          hex(style.borderTopColor),
                          style.borderTopWidth,
                        ];
                      });
                      const want = [
                        expected[role + (hover ? '-hover' : '')],
                        expected[role + '-foreground'],
                        expected[role + '-border'],
                        role === 'action' ? '2px' : '1px',
                      ];
                      if (got.some((v, i) => v !== want[i]))
                        mismatches.push({ label, hover, got, want });
                    }
                  };
                  await check(
                    page.getByRole('button', { name: 'Complete', exact: true }),
                    'action',
                    'ActionButton primary',
                  );
                  await check(
                    page.getByRole('button', {
                      name: 'Not today',
                      exact: true,
                    }),
                    'action-secondary',
                    'ActionButton secondary',
                  );
                  await openTask(page);
                  const save = page.getByRole('button', {
                    name: 'Save',
                    exact: true,
                  });
                  await page
                    .getByLabel('Title', { exact: true })
                    .fill('Changed title');
                  await check(save, 'action', 'SDK primary');
                  await check(
                    page.getByRole('button', { name: 'Cancel', exact: true }),
                    'action-secondary',
                    'SDK secondary',
                  );
                  return { pass: !mismatches.length, mismatches };
                },
              ),
            );
          }
      }
    }
    // The documented marker of the kit's stylesheet (#496): set through the
    // app's import and the host's without Preflight, and gone without the
    // stylesheet, so a tool can tell a kit app from one with its own styles.
    await page.goto(origin + '/');
    results.push(
      await attempt('stylesheet marker', () =>
        page.evaluate(async () => {
          const marker = () =>
            getComputedStyle(document.documentElement)
              .getPropertyValue('--sempods-app-ui-loaded')
              .trim();
          const link = document.querySelector('link[rel=stylesheet]');
          const app = marker();
          await new Promise((resolve, reject) => {
            link.addEventListener('load', resolve, { once: true });
            link.addEventListener('error', reject, { once: true });
            link.setAttribute('href', '/no-preflight.css');
          });
          const host = marker();
          link.remove();
          const none = marker();
          return {
            pass: app === '1' && host === '1' && none === '',
            app,
            host,
            none,
          };
        }),
      ),
    );
    await page.goto(origin + '/?theme=contrast-control');
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      results.push(
        await attempt(`built theme samples only ${scheme}`, () =>
          page.evaluate((scheme) => {
            const other = scheme === 'dark' ? 'light' : 'dark';
            const report = window.checkTheme();
            const mismatch = window.checkTheme(other);
            const skippedOther = ({ skipped }) =>
              skipped.length === 6 &&
              skipped.every(
                (s) =>
                  s.scheme === other &&
                  s.reason.includes(`prefers-color-scheme: ${other}`),
              );
            const failures = report.failures;
            const destructiveHover = failures.filter(
              (f) => f.pair === 'destructive action' && f.state === 'hover',
            );
            return {
              pass:
                skippedOther(report) &&
                skippedOther(mismatch) &&
                !mismatch.pass &&
                !mismatch.failures.length &&
                (scheme === 'light'
                  ? report.pass
                  : !report.pass &&
                    failures.every((f) => f.scheme === 'dark') &&
                    failures.some(
                      (f) =>
                        f.variant.secondary === 'text' &&
                        f.backdrop === 'background' &&
                        f.ratio === 1,
                    ) &&
                    destructiveHover.some((f) => f.backdrop === 'popover') &&
                    destructiveHover.every((f) => f.backdrop !== 'background')),
            };
          }, scheme),
        ),
      );
    }
    await page.goto(origin + '/');
    results.push(
      await attempt('forced scheme and attribute restoration', () =>
        page.evaluate(() => {
          const root = document.documentElement;
          root.style.setProperty('color-scheme', 'only dark', 'important');
          const original = root.outerHTML.split('>')[0];
          const result = window.checkTheme();
          const restored = root.outerHTML.split('>')[0] === original;
          return {
            pass:
              restored &&
              result.pass &&
              result.skipped.length === 6 &&
              result.skipped.every(
                (s) => s.scheme === 'light' && s.reason.includes('only'),
              ),
          };
        }),
      ),
    );
    await page.goto(origin + '/');
    results.push(
      await attempt('invalid role restores page', () =>
        page.evaluate(() => {
          const root = document.documentElement;
          root.dataset.actions = 'inverted';
          root.style.setProperty('--accent', 'not-a-colour', 'important');
          const original = root.outerHTML.split('>')[0];
          const children = root.childElementCount;
          try {
            window.checkTheme();
            return { pass: false };
          } catch (error) {
            return {
              pass:
                error.message.includes('accent') &&
                root.outerHTML.split('>')[0] === original &&
                root.childElementCount === children,
            };
          }
        }),
      ),
    );
    await page.goto(origin + '/');
    results.push(
      await attempt('implicit active combination', () =>
        page.evaluate(() => {
          const css = document.createElement('style');
          css.textContent =
            ':root:not([data-secondary]) { --action-secondary-foreground: transparent }';
          document.head.append(css);
          const report = window.checkTheme('dark');
          return {
            pass:
              !report.pass &&
              report.failures.length > 0 &&
              report.failures.every(
                (f) =>
                  f.active &&
                  f.variant.secondary === 'tonal' &&
                  f.foreground.override &&
                  f.ratio === 1,
              ),
          };
        }),
      ),
    );
    await page.goto(origin + '/');
    results.push(
      await attempt('context-dependent role', () =>
        page.evaluate(() => {
          document.documentElement.style.setProperty(
            '--action',
            'currentColor',
          );
          try {
            window.checkTheme();
            return { pass: false };
          } catch (error) {
            return { pass: error.message.includes('currentColor in action') };
          }
        }),
      ),
    );
    for (const [attribute, variant, role, pair] of [
      ['actions', 'solid', 'action-foreground', 'primary action text'],
      ['actions', 'inverted', 'action-foreground', 'primary action text'],
      [
        'secondary',
        'tonal',
        'action-secondary-foreground',
        'secondary action text',
      ],
      [
        'secondary',
        'outline',
        'action-secondary-border',
        'secondary action boundary',
      ],
      [
        'secondary',
        'text',
        'action-secondary-foreground',
        'secondary action text',
      ],
    ])
      results.push(
        await attempt('known failure ' + variant, async () => {
          await page.goto(origin + '/');
          return page.evaluate(
            ({ attribute, variant, role, pair }) => {
              const css = document.createElement('style');
              css.textContent = `:root[data-${attribute}="${variant}"] { --${role}: transparent }`;
              document.head.append(css);
              const result = window.checkTheme();
              return {
                pass:
                  !result.pass &&
                  result.failures.length > 0 &&
                  result.failures.every(
                    (f) =>
                      f.pair === pair &&
                      f.variant[attribute] === variant &&
                      f.foreground.role === role &&
                      f.foreground.override &&
                      f.adjust.includes(role) &&
                      f.ratio === 1,
                  ),
              };
            },
            { attribute, variant, role, pair },
          );
        }),
      );
  } finally {
    await context.close();
  }
  return results;
}

/**
 * The README's quick edit (#229): a compact `Dialog` around an SDK editor.
 * Cancelling an SDK question above it keeps the dialog and the draft, its
 * corner Close asks through the editor, and it speaks the SDK's language.
 * Its corner Close is a 44px target with the package's stylesheet alone (#288).
 */
async function compact({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser);
  await signIn(page, origin);
  const dialog = page.getByRole('dialog', { name: /^(Rename|Umbenennen)$/ });
  const confirm = page.getByRole('alertdialog');
  const title = dialog.getByLabel(/^(Title|Titel)$/);
  const open = async (lang = 'en') => {
    await page.goto(
      origin + `/?dialog=compact${lang === 'de' ? '&lang=de' : ''}`,
    );
    await page.locator('.zen-title').click();
    await title.waitFor();
    await settle(page);
  };
  const state = async () => {
    await settle(page);
    const dialogOpen = await dialog.isVisible();
    return {
      dialogOpen,
      confirmOpen: await confirm.isVisible(),
      draftKept: dialogOpen ? await editKept(title) : false,
      focus: await focusInfo(page),
    };
  };
  const close = () =>
    dialog.getByRole('button', { name: 'Close', exact: true }).click();
  // The narrow field scrolls its text: a click lands inside it, and WebKit on
  // macOS ignores End there, so the caret goes to the end first.
  const dirty = async () => {
    await title.click();
    await title.evaluate((el) =>
      el.setSelectionRange(el.value.length, el.value.length),
    );
    await page.keyboard.type(EDIT);
  };
  const titles = async () =>
    (await storedTasks(origin)).map(
      (t) => t.body['https://schema.org/name']?.[0]?.['@value'],
    );
  const checks = {
    // Close, then Cancel by pointer: the press in the question is no press
    // beside the dialog.
    async 'compact-close-cancel'() {
      await open();
      await dirty();
      await close();
      const asked = await shown(confirm, 3000);
      await confirm.getByRole('button').first().click();
      await hidden(confirm);
      const s = await state();
      return {
        pass: asked && s.dialogOpen && s.draftKept && !s.confirmOpen,
        asked,
        ...s,
      };
    },
    // Escape in the question answers only the question.
    async 'compact-close-escape'() {
      await open();
      await dirty();
      await close();
      const asked = await shown(confirm, 3000);
      await page.keyboard.press('Escape');
      await hidden(confirm);
      const s = await state();
      return {
        pass: asked && s.dialogOpen && s.draftKept && !s.confirmOpen,
        asked,
        ...s,
      };
    },
    // The editor's own delete question, cancelled by pointer.
    async 'compact-delete-cancel'() {
      await open();
      const before = (await titles()).length;
      await dirty();
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
      const asked = await shown(confirm, 3000);
      await confirm.getByRole('button').first().click();
      await hidden(confirm);
      const s = await state();
      const kept = (await titles()).length === before;
      return {
        pass: asked && s.dialogOpen && s.draftKept && !s.confirmOpen && kept,
        asked,
        taskKept: kept,
        ...s,
      };
    },
    // A press beside the dialog asks too; discarding closes it unsaved.
    async 'compact-outside-discard'() {
      await open();
      await dirty();
      await page.mouse.click(5, 5);
      const asked = await answerLeave(page, 'discard');
      const closed = await gone(dialog);
      const unsaved = !(await titles()).some((t) => t?.endsWith(EDIT));
      return { pass: asked && closed && unsaved, asked, closed, unsaved };
    },
    // A source Context the app cannot read: its problem, no editor and no
    // loading notice that stays.
    async 'compact-source-unavailable'() {
      const { at } = plumberTask(origin);
      const nope = encodeURIComponent(origin + '/alice/_system/contexts/nope');
      await page.goto(origin + `${at}?context=${nope}&dialog=compact`);
      const alert = await shown(dialog.getByRole('alert'));
      const text = await dialog.getByRole('alert').textContent();
      const editors = await title.count();
      return {
        pass: alert && /not available/.test(text ?? '') && editors === 0,
        text,
        editors,
      };
    },
    // German: the corner Close takes the SDK's text. Counted, not read:
    // Firefox 159 with Playwright 1.65 crashes the page on evaluateAll() or
    // allTextContents() of a locator chained to getByRole() (#264).
    async 'compact-close-label-german'() {
      await open('de');
      const closes = dialog.locator('[data-slot=dialog-close]');
      const count = await closes.count();
      const german = await closes
        .and(dialog.getByRole('button', { name: 'Schließen', exact: true }))
        .count();
      return { pass: count === 1 && german === 1, count, german };
    },
    // The corner Close is a 44px target around a compact glyph (#288), with
    // the stylesheet the README documents and no app CSS: inside the dialog
    // and clear of its title and fields, at 375px and on the desktop, light
    // and dark. A press anywhere in the target closes the dialog, and the
    // keyboard reaches and presses it.
    async 'compact-close-target'() {
      const tab = tabKey(engine);
      const corner = dialog.locator(':scope > [data-slot=dialog-close]');
      const cases = [];
      try {
        for (const width of [375, 1280])
          for (const scheme of ['light', 'dark']) {
            const height = width === 375 ? 812 : 800;
            await page.setViewportSize({ width, height });
            await page.emulateMedia({ colorScheme: scheme });
            await open();
            const m = await dialog.evaluate((el) => {
              const close = el.querySelector(
                ':scope > [data-slot=dialog-close]',
              );
              const box = close.getBoundingClientRect();
              const glyph = close.querySelector('svg').getBoundingClientRect();
              const content = el.closest('[data-slot=dialog-content]');
              const frame = content.getBoundingClientRect();
              // Only what a child shows counts: a header's padding may lie
              // under the target.
              const shown = (node) => {
                const r = node.getBoundingClientRect();
                const pad = getComputedStyle(node);
                return {
                  top: r.top,
                  bottom: r.bottom,
                  left: r.left + parseFloat(pad.paddingLeft),
                  right: r.right - parseFloat(pad.paddingRight),
                };
              };
              const clear = [...el.children]
                .filter((child) => child !== close)
                .every((child) => {
                  const r = shown(child);
                  return (
                    r.right <= box.left ||
                    r.left >= box.right ||
                    r.bottom <= box.top ||
                    r.top >= box.bottom
                  );
                });
              // Rounded corners take no press: the middle of each edge does.
              const x = (box.left + box.right) / 2;
              const y = (box.top + box.bottom) / 2;
              const hits = [
                [box.left + 2, y],
                [box.right - 2, y],
                [x, box.top + 2],
                [x, box.bottom - 2],
              ].every(([px, py]) =>
                close.contains(document.elementFromPoint(px, py)),
              );
              return {
                target: [box.width, box.height],
                glyph: Math.max(glyph.width, glyph.height),
                inside:
                  box.top >= frame.top &&
                  box.right <= frame.right &&
                  frame.left >= 16 &&
                  frame.right <= innerWidth - 16 &&
                  frame.top >= 0 &&
                  frame.bottom <= innerHeight,
                clear,
                hits,
                colour: getComputedStyle(close).color,
                surface: getComputedStyle(content).backgroundColor,
                // A point in the target outside the registry's 28px box.
                rim: { x: box.left + 2, y },
              };
            });
            const { rim, ...measured } = m;
            await page.mouse.click(rim.x, rim.y);
            const pointer = await gone(dialog);
            await open();
            await title.focus();
            let reached = false;
            for (let i = 0; i < 8 && !reached; i++) {
              await page.keyboard.press(tab);
              reached = await corner.evaluate(
                (b) => document.activeElement === b,
              );
            }
            const ring = reached
              ? await corner.getAttribute('data-focus-visible')
              : null;
            if (reached) await page.keyboard.press('Enter');
            const keyboard = reached && (await gone(dialog));
            cases.push({
              width,
              scheme,
              ...measured,
              pointer,
              keyboard,
              ring: ring !== null,
            });
          }
      } finally {
        await page.emulateMedia({ colorScheme: null });
      }
      const surfaces = (width) =>
        new Set(cases.filter((c) => c.width === width).map((c) => c.surface))
          .size === 2;
      return {
        pass:
          cases.length === 4 &&
          cases.every(
            (c) =>
              Math.min(...c.target) >= 44 &&
              c.glyph <= 16 &&
              c.inside &&
              c.clear &&
              c.hits &&
              c.colour !== c.surface &&
              c.pointer &&
              c.keyboard &&
              c.ring,
          ) &&
          surfaces(375) &&
          surfaces(1280),
        cases,
      };
    },
  };
  const results = [];
  for (const [id, run] of Object.entries(checks)) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await fetch(origin + '/__reset');
    results.push(await attemptOn(errors, id, run));
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/**
 * ScreenDialog full screen on a phone with device insets (#228): Close below
 * the top inset, the heading beside the side insets (the fields and the last
 * action are `screenFooter`'s, #428); the ordinary phone layout and the centred
 * dialog stay as they are. Only Chromium can emulate insets (DevTools
 * protocol); the other engines check the layout without them.
 */
async function insets({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser);
  await signIn(page, origin);
  const cdp =
    engine === 'chromium' ? await context.newCDPSession(page) : undefined;
  const setInsets = (insets = {}) =>
    cdp?.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { top: 0, bottom: 0, left: 0, right: 0, ...insets },
    });
  const dialog = page.getByRole('dialog', { name: 'Details' });
  /** Opens the task at a size and measures the dialog's parts. */
  const measure = async (width, height, deviceInsets) => {
    await setInsets(deviceInsets);
    await page.setViewportSize({ width, height });
    await page.goto(origin + '/');
    await openTask(page);
    return dialog.evaluate((el) => {
      const box = (node) => {
        const r = node.getBoundingClientRect();
        return { top: r.top, right: r.right, bottom: r.bottom, left: r.left };
      };
      const [header, scroller] = el.children;
      const close = [...header.querySelectorAll('button')].at(-1);
      const padding = (node) => {
        const s = getComputedStyle(node);
        return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft];
      };
      return {
        modal: box(el.parentElement),
        heading: box(header.querySelector('h2')),
        close: box(close),
        headerPadding: padding(header),
        // The bottom space is the content's last box, which a footer
        // covers (#428), not its padding.
        contentPadding: padding(scroller).with(
          2,
          getComputedStyle(scroller, '::after').height,
        ),
        viewport: { width: innerWidth, height: innerHeight },
      };
    });
  };
  /**
   * Opens the task at width × tall, types into its nth text field, shrinks
   * the viewport to width × short as a keyboard does and measures.
   */
  const keyboard = async (width, tall, short, nth) => {
    await setInsets();
    await page.setViewportSize({ width, height: tall });
    await page.goto(origin + '/');
    await openTask(page);
    const before = await dialog.evaluate((el) => {
      const r = el.parentElement.getBoundingClientRect();
      return { top: r.top, left: r.left, width: r.width };
    });
    const field = dialog.getByRole('textbox').nth(nth);
    await field.click();
    await field.press('End');
    await page.keyboard.type(' draft');
    const draft = await field.inputValue();
    await page.setViewportSize({ width, height: short });
    await settle(page);
    // Chromium's own scroll is smooth: wait until it ends.
    await page.waitForTimeout(500);
    const m = await dialog.evaluate((el) => {
      const box = (node) => {
        const r = node.getBoundingClientRect();
        return { top: r.top, right: r.right, bottom: r.bottom, left: r.left };
      };
      /** Whether the element's centre is on screen and shows the element. */
      const shows = (node) => {
        const r = node.getBoundingClientRect();
        const hit = document.elementFromPoint(
          r.left + r.width / 2,
          r.top + r.height / 2,
        );
        return !!hit && (hit === node || node.contains(hit));
      };
      const focused = document.activeElement;
      const result = {
        modal: box(el.parentElement),
        focusInDialog: el.contains(focused),
        field: box(focused),
        fieldShown: shows(focused),
        viewport: { width: innerWidth, height: innerHeight },
      };
      const last = [...el.querySelectorAll('button')].at(-1);
      for (let node = last.parentElement; node; node = node.parentElement)
        if (node.scrollHeight > node.clientHeight) {
          node.scrollTop = node.scrollHeight;
          break;
        }
      result.last = box(last);
      result.lastShown = shows(last);
      return result;
    });
    return {
      pass:
        before.top === 0 &&
        before.left === 0 &&
        before.width === width &&
        m.modal.top === 0 &&
        m.modal.bottom === m.viewport.height &&
        m.focusInDialog &&
        m.fieldShown &&
        m.lastShown &&
        (await field.inputValue()) === draft &&
        draft.endsWith(' draft'),
      before,
      ...m,
    };
  };
  const emulated = (run) => async () =>
    cdp ? run() : { pass: false, skip: 'no safe-area emulation' };
  const checks = {
    // Without insets the phone layout keeps its ordinary padding.
    async 'screen-dialog-phone-without-insets'() {
      const m = await measure(375, 600);
      return {
        pass:
          m.headerPadding.join() === '8px,16px,8px,16px' &&
          m.contentPadding.join() === '16px,16px,16px,16px' &&
          m.modal.top === 0 &&
          m.modal.left === 0,
        ...m,
      };
    },
    // A notch: Close stays clear. The last action above the home indicator
    // is the footer's (screen-footer-editor-phone, the same insets).
    'screen-dialog-portrait-insets': emulated(async () => {
      const top = 47;
      const m = await measure(375, 440, { top, bottom: 34 });
      return {
        pass:
          m.close.top >= top &&
          m.headerPadding[0] === `${8 + top}px` &&
          m.modal.top === 0,
        ...m,
      };
    }),
    // Landscape on a narrow phone: the heading and Close stay beside the
    // side insets. The fields and the last action are the footer suite's
    // (screen-footer-*-landscape, the same insets).
    'screen-dialog-landscape-insets': emulated(async () => {
      const side = 44;
      const m = await measure(600, 360, {
        left: side,
        right: side,
        bottom: 21,
      });
      return {
        pass:
          m.heading.left >= side + 16 - 0.5 &&
          m.close.right <= m.viewport.width - side - 16 + 0.5,
        ...m,
      };
    }),
    // A keyboard opens while a field holds a draft (#314). With
    // interactive-widget=resizes-content the viewport shrinks, and Chromium
    // scrolls the focused field into view on its own, aligned with the top
    // of the viewport. Afterwards the dialog fills the viewport, the field
    // keeps its draft and the focus and is visible (not under the heading),
    // and the last action can be scrolled to.
    async 'screen-dialog-landscape-keyboard'() {
      // Pixel 8 in landscape: 915px wide, about 150px left by the keyboard.
      return keyboard(915, 340, 150, 0);
    },
    async 'screen-dialog-portrait-keyboard'() {
      return keyboard(375, 700, 260, 1);
    },
    // The centred dialog does not move with insets.
    'screen-dialog-centred-ignores-insets': emulated(async () => {
      const plain = await measure(1280, 800);
      const inset = await measure(1280, 800, {
        top: 47,
        bottom: 34,
        left: 44,
        right: 44,
      });
      return {
        pass:
          JSON.stringify(plain.modal) === JSON.stringify(inset.modal) &&
          plain.contentPadding.join() === inset.contentPadding.join() &&
          plain.headerPadding.join() === inset.headerPadding.join(),
        plain: plain.modal,
        inset: inset.modal,
      };
    }),
  };
  const results = [];
  for (const [id, run] of Object.entries(checks)) {
    await fetch(origin + '/__reset');
    results.push(await attemptOn(errors, id, run));
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/**
 * The dialog footer of a `ScreenDialog` (#428), for the README's task
 * dialog with a plain SDK `ResourceEditor` and for its creation form with
 * `ScreenDialogFooter`: the footer's divider reaches the same edges as the
 * heading's, its actions start and end with the fields, it keeps clear of
 * the bottom safe area, sits on the dialog's surface at its bottom edge and
 * stays there while the content scrolls, with a field reached by Tab above
 * it and, centred, inside the dialog's rounded corners; content after the
 * editor stays clear of it. At 1280px (centred), on a 375px
 * phone in portrait with a notch and a home indicator, in short landscape
 * with side cutouts, and below 320px high, where the whole dialog scrolls
 * and the footer scrolls with it, below the first screen.
 * Only Chromium can emulate insets; the other engines measure the same
 * layouts without them.
 */
async function screenFooter({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser);
  await signIn(page, origin);
  const cdp =
    engine === 'chromium' ? await context.newCDPSession(page) : undefined;
  const { at } = plumberTask(origin);
  const forms = {
    editor: {
      address: at,
      dialog: 'Details',
      footer: '[data-sempods-ui="editor"] > .sp-sdk-actions',
      // Delete leads the editor's row; the creation form's ends at the end.
      leads: true,
    },
    creation: {
      address: '/tasks/add',
      dialog: 'New task',
      footer: '[data-slot="screen-dialog-footer"]',
      leads: false,
    },
  };
  const layouts = {
    desktop: { width: 1280, height: 800, insets: {} },
    // Low enough that both forms scroll beneath their footer, also in the
    // engines without insets, whose heading is shorter. Short content does
    // not fill a full-screen dialog: its footer follows the fields.
    phone: { width: 375, height: 360, insets: { top: 47, bottom: 34 } },
    landscape: {
      width: 740,
      height: 360,
      insets: { left: 44, right: 44, bottom: 21 },
    },
    keyboard: { width: 740, height: 300, insets: { left: 44, right: 44 } },
  };
  /** Opens the form at the layout and measures header, fields and footer. */
  const measure = async (form, layout) => {
    const { width, height, insets } = layouts[layout];
    const applied = cdp ? insets : {};
    await cdp?.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { top: 0, bottom: 0, left: 0, right: 0, ...applied },
    });
    await page.setViewportSize({ width, height });
    await page.goto(origin + forms[form].address);
    const dialog = page.getByRole('dialog', { name: forms[form].dialog });
    await dialog.getByRole('textbox').first().waitFor();
    await settle(page);
    return dialog.evaluate(
      (host, { selector, insets }) => {
        const rect = (node) => {
          const r = node.getBoundingClientRect();
          return { top: r.top, right: r.right, bottom: r.bottom, left: r.left };
        };
        const [header, content] = host.children;
        const footer = host.querySelector(selector);
        const style = getComputedStyle(footer);
        // Visible fields only: React Aria's hidden inputs are 1px wide.
        const fields = [...content.querySelectorAll('input, textarea')].filter(
          (f) => f.type !== 'hidden' && f.getBoundingClientRect().width > 8,
        );
        const buttons = [...footer.querySelectorAll(':scope > button')];
        // The scroller: the content, or the whole dialog below 320px high.
        const scroller =
          content.scrollHeight > content.clientHeight + 0.5
            ? content
            : host.parentElement.scrollHeight >
                host.parentElement.clientHeight + 0.5
              ? host.parentElement
              : null;
        /** The footer and what it covers, at the current scroll position. */
        const snapshot = () => {
          const f = rect(footer);
          const hit = document.elementFromPoint(
            (f.left + f.right) / 2,
            f.top + 8,
          );
          return {
            footer: f,
            modal: rect(host.parentElement),
            last: rect(buttons.at(-1)),
            onTop: !!hit && footer.contains(hit),
          };
        };
        if (scroller) scroller.scrollTop = 0;
        const top = snapshot();
        if (scroller) scroller.scrollTop = scroller.scrollHeight;
        const end = snapshot();
        const outer = rect(footer);
        // Centred, the scrolling content clips the footer to the dialog's
        // rounded bottom corners (WebKit draws the clip but ignores it in
        // elementFromPoint, so this compares the radii).
        const contentStyle = getComputedStyle(content);
        const modalStyle = getComputedStyle(host.parentElement);
        const cornerClear =
          contentStyle.overflowY !== 'visible' &&
          parseFloat(modalStyle.borderBottomLeftRadius) > 0 &&
          ['borderBottomLeftRadius', 'borderBottomRightRadius'].every(
            (corner) => contentStyle[corner] === modalStyle[corner],
          );
        return {
          insets,
          header: rect(header),
          headerBorder: getComputedStyle(header).borderBottomWidth,
          border: style.borderTopWidth,
          divider: style.borderTopColor,
          headerDivider: getComputedStyle(header).borderBottomColor,
          surface: style.backgroundColor,
          dialogSurface: getComputedStyle(host.parentElement).backgroundColor,
          sticky: style.position,
          // The actions' content box.
          actions: {
            left: outer.left + parseFloat(style.paddingLeft),
            right: outer.right - parseFloat(style.paddingRight),
          },
          fields: {
            left: Math.min(
              ...fields.map((f) => f.getBoundingClientRect().left),
            ),
            right: Math.max(
              ...fields.map((f) => f.getBoundingClientRect().right),
            ),
          },
          first: rect(buttons[0]),
          scrolls: scroller !== null,
          top,
          end,
          viewport: { width: innerWidth, height: innerHeight },
          cornerClear,
          noSideScroll:
            document.documentElement.scrollWidth <= innerWidth &&
            content.scrollWidth <= content.clientWidth,
        };
      },
      { selector: forms[form].footer, insets: applied },
    );
  };
  /**
   * Tabs from the first field to the footer: every field in between shows
   * at least a line above the footer's divider once the browser has
   * scrolled it into view.
   */
  const tabThrough = async (form) => {
    const dialog = page.getByRole('dialog', { name: forms[form].dialog });
    await dialog.evaluate((host) => {
      host.children[1].scrollTop = 0;
    });
    await dialog.getByRole('textbox').first().focus();
    const steps = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      await page.waitForTimeout(100);
      const step = await dialog.evaluate((host, selector) => {
        const footer = host.querySelector(selector);
        const el = document.activeElement;
        if (!host.children[1].contains(el) || footer.contains(el))
          return { end: true };
        const r = el.getBoundingClientRect();
        const f = footer.getBoundingClientRect();
        // Not hidden (WCAG 2.4.11): a single-line field whole between the
        // heading and the footer; a tall text area at least a line, as the
        // browser scrolls its caret line into view, not its whole box.
        const top = Math.max(
          r.top,
          host.children[0].getBoundingClientRect().bottom,
        );
        return {
          field: el.tagName + (el.getAttribute('aria-label') ?? ''),
          top: r.top,
          bottom: r.bottom,
          footerTop: f.top,
          clear:
            Math.min(r.bottom, f.top) - top >=
            (r.height <= 48 ? r.height : 24) - 0.5,
        };
      }, forms[form].footer);
      if (step.end) break;
      steps.push(step);
    }
    return steps;
  };
  const near = (a, b) => Math.abs(a - b) < 0.5;
  const checks = {};
  for (const form of Object.keys(forms))
    for (const layout of Object.keys(layouts))
      checks[`screen-footer-${form}-${layout}`] = async () => {
        const m = await measure(form, layout);
        const { left = 0, right = 0, bottom = 0 } = m.insets;
        const gutter = layout === 'desktop' ? 24 : 16;
        // Below 320px high it scrolls with the content, as the heading does.
        const short = layout === 'keyboard';
        // Where the footer stands over scrolling content, Tab keeps the
        // focused field visible above it (WCAG 2.4.11).
        const tabs =
          layout === 'phone' || layout === 'landscape'
            ? await tabThrough(form)
            : null;
        const flush = (snap) =>
          near(snap.footer.bottom, snap.modal.bottom) && snap.onTop;
        return {
          pass:
            m.border === '1px' &&
            m.headerBorder === '1px' &&
            m.divider === m.headerDivider &&
            m.surface === m.dialogSurface &&
            m.sticky === (short ? 'static' : 'sticky') &&
            // The divider reaches the heading's edges.
            near(m.end.footer.left, m.header.left) &&
            near(m.end.footer.right, m.header.right) &&
            // The actions start and end with the fields.
            near(m.actions.left, m.fields.left) &&
            near(m.actions.right, m.fields.right) &&
            near(m.end.last.right, m.fields.right) &&
            (!forms[form].leads || near(m.first.left, m.fields.left)) &&
            // The fields' gutter, beside any side insets.
            near(m.fields.left - m.header.left, gutter + left) &&
            near(m.header.right - m.fields.right, gutter + right) &&
            // Above the home indicator, at the dialog's bottom edge, also
            // while the content scrolls beneath it.
            m.end.last.bottom <= m.end.modal.bottom - bottom - gutter + 0.5 &&
            flush(m.end) &&
            (short ? m.top.footer.top >= m.top.modal.bottom : flush(m.top)) &&
            (layout === 'desktop' || m.scrolls) &&
            (layout !== 'desktop' || m.cornerClear) &&
            (tabs === null ||
              (tabs.length >= 1 && tabs.every((t) => t.clear))) &&
            m.noSideScroll,
          tabs,
          ...m,
        };
      };
  // Content after the editor keeps the frame's bottom space: the footer
  // ends with the editor and covers nothing of it.
  checks['screen-footer-editor-content-after'] = async () => {
    await measure('editor', 'desktop');
    const dialog = page.getByRole('dialog', { name: forms.editor.dialog });
    const m = await dialog.evaluate((host, selector) => {
      const content = host.children[1];
      const after = document.createElement('p');
      after.textContent = 'Changed by Alice yesterday.';
      content.append(after);
      content.scrollTop = content.scrollHeight;
      const footer = host.querySelector(selector).getBoundingClientRect();
      const r = after.getBoundingClientRect();
      const hit = document.elementFromPoint(
        (r.left + r.right) / 2,
        (r.top + r.bottom) / 2,
      );
      const result = {
        footerBottom: footer.bottom,
        afterTop: r.top,
        afterBottom: r.bottom,
        contentBottom: content.getBoundingClientRect().bottom,
        shown: hit === after,
      };
      after.remove();
      return result;
    }, forms.editor.footer);
    return {
      pass:
        m.shown &&
        m.afterTop >= m.footerBottom - 0.5 &&
        m.afterBottom <= m.contentBottom - 24 + 0.5,
      ...m,
    };
  };
  // A save pressed while the fields are scrolled to the top (#471): its
  // "not saved" notice follows the sticky footer, below the visible part,
  // and scrolls into view whole, or from its top where it is taller, clear
  // of the footer and the heading, without taking the focus.
  for (const layout of ['phone', 'landscape'])
    checks[`screen-footer-editor-refused-save-${layout}`] = async () => {
      await measure('editor', layout);
      const dialog = page.getByRole('dialog', { name: forms.editor.dialog });
      await page.route('**/_system/resources/**', (route) =>
        route.request().method() === 'GET'
          ? route.fallback()
          : route.fulfill({ status: 400 }),
      );
      try {
        await dialog.getByLabel('Title', { exact: true }).fill('Fix the tap');
        await dialog.evaluate((host) => {
          host.children[1].scrollTop = 0;
        });
        const save = dialog.getByRole('button', {
          name: 'Save',
          exact: true,
        });
        await save.click();
        const shown = dialog.locator(
          '[data-sempods-ui="editor"] > [data-sempods-ui="notice"]',
        );
        await shown.waitFor();
        const view = () =>
          shown.evaluate((el, selector) => {
            const host = el.closest('[role=dialog]');
            const content = host.children[1];
            const r = el.getBoundingClientRect();
            const header = host.children[0].getBoundingClientRect();
            const box = content.getBoundingClientRect();
            const footer = host.querySelector(selector).getBoundingClientRect();
            // Its first line.
            const line = (
              el.querySelector('[role=alert]') ?? el
            ).getBoundingClientRect();
            const hit = document.elementFromPoint(
              (line.left + line.right) / 2,
              (line.top + line.bottom) / 2,
            );
            const clear = (top, end) =>
              top >= header.bottom - 0.5 &&
              (end <= footer.top + 0.5 || top >= footer.bottom - 0.5) &&
              end <= box.bottom + 0.5;
            // Whole where it fits beside the footer; otherwise from its top.
            const fits = r.height <= box.bottom - header.bottom - footer.height;
            return {
              top: r.top,
              bottom: r.bottom,
              // Where it sits in the fields scrolled to the top.
              offset: r.top - box.top + content.scrollTop,
              firstScreen: content.clientHeight,
              headerBottom: header.bottom,
              contentBottom: box.bottom,
              footerTop: footer.top,
              footerBottom: footer.bottom,
              fits,
              shown:
                (fits
                  ? clear(r.top, r.bottom)
                  : Math.abs(r.top - header.bottom) < 0.5) &&
                clear(line.top, line.bottom) &&
                !!hit &&
                el.contains(hit),
              focusInMessage: el.contains(document.activeElement),
            };
          }, forms.editor.footer);
        // A smooth scroll takes a few frames.
        let m = await view();
        for (let i = 0; i < 50 && !m.shown; i++) {
          await page.waitForTimeout(100);
          m = await view();
        }
        return {
          pass:
            // It started below the first screen of the fields.
            m.offset > m.firstScreen && m.shown && !m.focusInMessage,
          ...m,
        };
      } finally {
        await page.unroute('**/_system/resources/**');
      }
    };
  // A conflicting save pressed while the fields are scrolled to their end
  // (#437): the review opens before the fields, and its heading takes the
  // focus and scrolls to the top of the visible part, below the dialog's
  // heading. In one row (740px) the review's actions stay in view above the
  // footer; on the phone their three rows would cover it and the comparison,
  // so they scroll with the review.
  for (const layout of ['phone', 'landscape'])
    checks[`screen-footer-editor-conflict-save-${layout}`] = async () => {
      await measure('editor', layout);
      const dialog = page.getByRole('dialog', { name: forms.editor.dialog });
      await page.route('**/_system/resources/**', (route) =>
        route.request().method() === 'GET'
          ? route.fallback()
          : route.fulfill({ status: 412 }),
      );
      try {
        await dialog.getByLabel('Title', { exact: true }).fill('Fix the tap');
        await dialog.evaluate((host) => {
          host.children[1].scrollTop = host.children[1].scrollHeight;
        });
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        const shown = dialog.locator(
          '[data-sempods-ui="editor"] > [data-sempods-ui="review"]',
        );
        await shown.waitFor();
        const view = () =>
          shown.evaluate((el, selector) => {
            const host = el.closest('[role=dialog]');
            const box = host.children[1].getBoundingClientRect();
            const header = host.children[0].getBoundingClientRect();
            const footer = host.querySelector(selector).getBoundingClientRect();
            const top = Math.max(box.top, header.bottom);
            const heading = el.querySelector(':scope > h3');
            const h = heading.getBoundingClientRect();
            const row = el.querySelector(':scope > .sp-sdk-actions');
            const bar = row.getBoundingClientRect();
            const hit = document.elementFromPoint(
              (h.left + h.right) / 2,
              (h.top + h.bottom) / 2,
            );
            return {
              headingTop: h.top,
              headingBottom: h.bottom,
              visibleTop: top,
              barTop: bar.top,
              barBottom: bar.bottom,
              footerTop: footer.top,
              // At the top of the visible part (or after the content's
              // own space above the review), not covered.
              shown:
                h.top >= top - 0.5 &&
                h.top <= top + 32 &&
                h.bottom <= bar.top + 0.5 &&
                !!hit &&
                heading.contains(hit),
              barShown: bar.top >= top - 0.5 && bar.bottom <= footer.top + 0.5,
              position: getComputedStyle(row).position,
              focused: document.activeElement === heading,
            };
          }, forms.editor.footer);
        // A smooth scroll takes a few frames.
        let m = await view();
        for (let i = 0; i < 50 && !(m.shown && m.focused); i++) {
          await page.waitForTimeout(100);
          m = await view();
        }
        return {
          pass:
            m.shown &&
            m.focused &&
            (layout === 'phone'
              ? m.position === 'static'
              : m.position === 'sticky' && m.barShown),
          ...m,
        };
      } finally {
        await page.unroute('**/_system/resources/**');
      }
    };
  // A footer that wraps (#498): German labels on a 320px phone, the
  // editor's Löschen, Abbrechen and Speichern in two rows, and the creation
  // form with a picker beside its actions (added to the footer here, after
  // it was measured). With the caret at the end of a long text, a keyboard
  // leaves 410px; a new line typed there shows above the footer's top, not
  // behind its second row: the frame reserves the footer's height.
  const wrapped = {
    editor: { dialog: 'Details', field: 'Beschreibung' },
    creation: { dialog: 'Neue Aufgabe', field: 'Notizen' },
  };
  for (const form of Object.keys(forms))
    checks[`screen-footer-${form}-wrapped-caret`] = async () => {
      await cdp?.send('Emulation.setSafeAreaInsetsOverride', {
        insets: { top: 0, bottom: 0, left: 0, right: 0 },
      });
      await page.setViewportSize({ width: 320, height: 810 });
      await page.goto(origin + forms[form].address + '?lang=de');
      const dialog = page.getByRole('dialog', { name: wrapped[form].dialog });
      const field = dialog.getByRole('textbox', {
        name: wrapped[form].field,
        exact: true,
      });
      await field.waitFor();
      await settle(page);
      if (form === 'creation')
        await dialog.evaluate((host, selector) => {
          const picker = document.createElement('span');
          picker.textContent = 'In: Persönliche Aufgaben';
          picker.style.cssText =
            'display:inline-flex;align-items:center;min-height:44px';
          host.querySelector(selector).append(picker);
        }, forms[form].footer);
      await field.fill(
        Array.from({ length: 14 }, (_, i) => `Zeile ${i + 1}`).join('\n'),
      );
      await field.evaluate((el) => {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
      await page.setViewportSize({ width: 320, height: 410 });
      await settle(page);
      await page.keyboard.press('Enter');
      await page.keyboard.type('Neue Zeile');
      await page.waitForTimeout(200);
      const m = await field.evaluate((el, selector) => {
        const host = el.closest('[role=dialog]');
        const footer = host.querySelector(selector);
        const f = footer.getBoundingClientRect();
        const header = host.children[0].getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        // The caret's line ends the text: the field's last line, whether
        // the field grows with its text or scrolls to its end. The browser
        // reveals the caret, as tall as the font and centred in the line,
        // not the whole line box.
        const line = parseFloat(style.lineHeight);
        const font = parseFloat(style.fontSize);
        const caretBottom =
          r.bottom -
          parseFloat(style.paddingBottom) -
          parseFloat(style.borderBottomWidth) -
          (line - font) / 2;
        const hit = document.elementFromPoint(
          (r.left + r.right) / 2,
          caretBottom - font / 2,
        );
        return {
          typed: el.value.endsWith('\nNeue Zeile'),
          sticky: getComputedStyle(footer).position,
          footerHeight: f.height,
          footerTop: f.top,
          headerBottom: header.bottom,
          caretBottom,
          font,
          hit: hit === el,
        };
      }, forms[form].footer);
      return {
        pass:
          m.typed &&
          m.sticky === 'sticky' &&
          // Wrapped: taller than one row of 44px actions (one row is 77px).
          m.footerHeight > 100 &&
          m.caretBottom <= m.footerTop + 0.5 &&
          m.caretBottom - m.font >= m.headerBottom - 0.5 &&
          m.hit,
        ...m,
      };
    };
  const results = [];
  try {
    for (const [id, run] of Object.entries(checks)) {
      await fetch(origin + '/__reset');
      results.push(await attemptOn(errors, id, run));
    }
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 });
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/**
 * The editor's review after a conflicting save (#437), in the README's task
 * dialog against the loopback Pod (`?screen=review`): another client changed
 * the task after the editor read it. After the person's own Save, the focus
 * is on the review's heading, in view with the primary action, at 375 and
 * 692px; the values stack at 375 and stand in two columns at 692. The
 * keyboard reaches the review's controls before the fields; Continue and
 * Save write on the compared version and keep the other client's field. A
 * long note keeps the review's actions in view above the footer, never over
 * it; a hidden and shown dialog keeps the review without taking the focus.
 * Its value labels and note keep their contrast, light and dark, and its
 * actions stay inside a phone's landscape insets. A custom draft without
 * fields (`&whole`) keeps a label above each of its two values.
 */
async function review({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser);
  const cdp =
    engine === 'chromium' ? await context.newCDPSession(page) : undefined;
  const tab = tabKey(engine);
  const { iri, id, work } = plumberTask(origin);
  const resource = `${origin}/alice/_system/resources/${id}?context=${encodeURIComponent(work)}`;
  const MINE = PLUMBER + EDIT;
  const OTHER = 'Call the plumber today';
  const NOTE = 'Bring the spare washer.';
  // About 2,000 characters on 25 lines.
  const LONG = Array.from(
    { length: 25 },
    (_, i) =>
      `${String(i + 1).padStart(2, '0')}: the washer under the kitchen tap leaks again; bring one.`,
  ).join('\n');
  const dialog = page.getByRole('dialog', { name: 'Details' });
  const section = dialog.locator(
    '[data-sempods-ui="editor"] > [data-sempods-ui="review"]',
  );
  const heading = section.locator(':scope > h3');
  const title = dialog.getByLabel('Title', { exact: true });
  // Its label's text includes the text area's own text.
  const description = dialog.getByLabel(/^Description/);
  /** Another client changes the task on the Pod; resolves to its ETag. */
  const otherWrites = async (patch) => {
    const etag = (await fetch(resource)).headers.get('etag');
    const response = await fetch(resource, {
      method: 'PATCH',
      headers: { 'if-match': etag, 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!response.ok)
      throw new Error(`the other write answered ${response.status}`);
    return (await fetch(resource)).headers.get('etag');
  };
  /**
   * The other client's change: the title, which the draft changes too, so
   * the SDK cannot rebase the save, and a field the draft keeps.
   */
  const theirs = (note) => ({
    'https://schema.org/name': [{ '@value': OTHER }],
    'https://schema.org/description': [{ '@value': note }],
  });
  const retitled = () => title.fill(MINE);
  /** Opens the dialog on the seed at the size, with the insets (Chromium). */
  const open = async (width, height, insets = {}) => {
    await fetch(origin + '/__reset');
    await cdp?.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { top: 0, bottom: 0, left: 0, right: 0, ...insets },
    });
    await page.setViewportSize({ width, height });
    await page.goto(origin + '/?screen=review');
    await title.waitFor({ timeout: 15000 });
    await until(page, async () => (await title.inputValue()) === PLUMBER);
    // React Aria focuses the dialog again 500ms after it opened.
    await settle(page);
    await page.waitForTimeout(600);
  };
  /**
   * The draft changes, another client writes the task, and the person saves
   * from the footer by keyboard with the fields scrolled to their end;
   * resolves to the other write's ETag once the review shows.
   */
  const conflict = async (draft, other) => {
    await draft();
    const compared = await otherWrites(other);
    await dialog.evaluate((host) => {
      host.children[1].scrollTop = host.children[1].scrollHeight;
    });
    await dialog.getByRole('button', { name: 'Save', exact: true }).focus();
    await page.keyboard.press('Enter');
    await heading.waitFor();
    return compared;
  };
  /** The focused element: where it is, its tag and its name. */
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return 'body';
      const where = el.closest('[data-sempods-ui="review"]')
        ? 'review'
        : el.closest('fieldset')
          ? 'fields'
          : el.closest('[data-sempods-ui="editor"] > .sp-sdk-actions')
            ? 'footer'
            : 'other';
      const name = (
        el.labels?.[0]?.textContent ||
        el.getAttribute('aria-label') ||
        el.textContent ||
        ''
      )
        .trim()
        .slice(0, 40);
      return `${where}:${el.tagName.toLowerCase()}:${name}`;
    });
  /**
   * The review in the dialog's visible part: between the dialog's heading
   * and the editor's footer, inside the content box.
   */
  const firstView = () =>
    section.evaluate((el) => {
      const host = el.closest('[role=dialog]');
      const content = host.children[1];
      const box = content.getBoundingClientRect();
      const header = host.children[0].getBoundingClientRect();
      const footer = host
        .querySelector('[data-sempods-ui="editor"] > .sp-sdk-actions')
        .getBoundingClientRect();
      const top = Math.max(box.top, header.bottom);
      const inside = (r) =>
        r.top >= top - 0.5 &&
        r.bottom <= footer.top + 0.5 &&
        r.left >= box.left - 0.5 &&
        r.right <= box.right + 0.5;
      const h = el.querySelector(':scope > h3');
      const primary = el.querySelector(
        ':scope > .sp-sdk-actions > .sp-sdk-primary',
      );
      const p = primary.getBoundingClientRect();
      const hit = document.elementFromPoint(
        (p.left + p.right) / 2,
        (p.top + p.bottom) / 2,
      );
      // The first compared field's two values.
      const [mine, current] = [
        ...el.querySelectorAll(
          ':scope > dl[data-sempods-ui="comparison"] > div:first-child .sp-sdk-pair > div > dd',
        ),
      ].map((dd) => {
        const r = dd.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top };
      });
      return {
        focused: document.activeElement === h,
        heading: inside(h.getBoundingClientRect()),
        primary: primary.textContent,
        primaryShown: inside(p) && !!hit && primary.contains(hit),
        mine,
        current,
        stacked:
          Math.abs(mine.left - current.left) < 1 && current.top > mine.top,
        columns:
          Math.abs(mine.top - current.top) < 1 && current.left >= mine.right,
        noSideScroll:
          document.documentElement.scrollWidth <= innerWidth &&
          content.scrollWidth <= content.clientWidth,
      };
    });
  /** Polls the first view until the heading is focused and shown (5s). */
  const settled = async () => {
    let m = await firstView();
    for (let i = 0; i < 50 && !(m.focused && m.heading); i++) {
      await page.waitForTimeout(100);
      m = await firstView();
    }
    return m;
  };
  const layouts = {
    phone: { width: 375, height: 812, stacked: true },
    wide: { width: 692, height: 800, stacked: false },
  };
  const checks = {};
  for (const [layout, { width, height, stacked }] of Object.entries(layouts)) {
    checks[`review-first-view-${layout}`] = async () => {
      await open(width, height);
      await conflict(retitled, theirs(NOTE));
      const m = await settled();
      return {
        pass:
          m.focused &&
          m.heading &&
          m.primary === 'Continue with my changes' &&
          m.primaryShown &&
          (stacked ? m.stacked : m.columns) &&
          m.noSideScroll,
        ...m,
      };
    };
    // While any of the review is in view, its actions are too, above the
    // footer; they never cover it. The note shows whole.
    checks[`review-long-note-${layout}`] = async () => {
      await open(width, height);
      await conflict(retitled, theirs(LONG));
      await settled();
      await section.getByText('Show all fields', { exact: true }).click();
      await settle(page);
      const m = await section.evaluate(async (el, long) => {
        const host = el.closest('[role=dialog]');
        const content = host.children[1];
        const bar = el.querySelector(':scope > .sp-sdk-actions');
        const footerEl = host.querySelector(
          '[data-sempods-ui="editor"] > .sp-sdk-actions',
        );
        const notes = [
          ...el.querySelectorAll('.sp-sdk-pair > div > dd'),
        ].filter((dd) => dd.textContent.includes(long));
        const steps = [];
        const end = content.scrollHeight - content.clientHeight;
        for (let y = 0; ; y += 40) {
          content.scrollTop = Math.min(y, end);
          await new Promise(requestAnimationFrame);
          const header = host.children[0].getBoundingClientRect();
          const top = Math.max(
            content.getBoundingClientRect().top,
            header.bottom,
          );
          const b = bar.getBoundingClientRect();
          const footer = footerEl.getBoundingClientRect();
          const s = el.getBoundingClientRect();
          steps.push({
            y: content.scrollTop,
            // Enough of the review left in view to hold its actions.
            review: s.bottom >= top + b.height - 0.5,
            stuck: Math.abs(b.bottom - footer.top) < 1,
            inView: b.top >= top - 0.5 && b.bottom <= footer.top + 0.5,
            overlaps: b.bottom > footer.top + 0.5,
          });
          // By the step: Firefox may stop scrolling a fraction short of
          // the end.
          if (y >= end) break;
        }
        return {
          notes: notes.length,
          whole: notes.every((dd) => dd.scrollWidth <= dd.clientWidth + 1),
          noSideScroll:
            document.documentElement.scrollWidth <= innerWidth &&
            content.scrollWidth <= content.clientWidth,
          steps,
        };
      }, LONG);
      return {
        pass:
          // In the differing rows and in all fields.
          m.notes === 2 &&
          m.whole &&
          m.noSideScroll &&
          // Taller than the view: the actions stick, then settle at the
          // review's end once the form scrolls in.
          m.steps.some((s) => s.review && s.stuck) &&
          m.steps.some((s) => s.review && !s.stuck) &&
          m.steps.every((s) => !s.overlaps && (!s.review || s.inView)),
        ...m,
      };
    };
  }
  // A custom draft without fields is one pair: each value keeps its label,
  // stacked on a phone and in two columns where the review is wide. Its own
  // context has no session, so leaving it cancels no sign-in read, which
  // WebKit would report as a page error.
  const wholeValue = async ({ page, errors }, stacked) => {
    await page.goto(origin + '/?screen=review&whole');
    const whole = page.locator('[data-sempods-ui="review"]');
    await whole.waitFor({ timeout: 15000 });
    const m = await whole.evaluate((el) => {
      const [mine, current] = [
        ...el.querySelectorAll(':scope > .sp-sdk-pair > div'),
      ].map((pair) => {
        const dt = pair.querySelector(':scope > dt');
        const label = dt.getBoundingClientRect();
        const value = pair.querySelector(':scope > dd').getBoundingClientRect();
        return {
          label: dt.textContent,
          labelShown: label.width > 8 && label.height > 8,
          top: value.top,
          bottom: value.bottom,
          left: value.left,
          right: value.right,
        };
      });
      return { mine, current };
    });
    return {
      pass:
        m.mine.label === 'Your draft' &&
        m.current.label === 'Current on the pod' &&
        m.mine.labelShown &&
        m.current.labelShown &&
        (stacked
          ? m.current.top >= m.mine.bottom - 0.5
          : Math.abs(m.mine.top - m.current.top) < 1 &&
            m.current.left >= m.mine.right) &&
        errors.length === 0,
      ...m,
      errors,
    };
  };
  for (const [layout, { width, height, stacked }] of Object.entries(layouts))
    checks[`review-whole-value-${layout}`] = async () => {
      const own = await newPage(browser, { viewport: { width, height } });
      try {
        return await wholeValue(own, stacked);
      } finally {
        await own.context.close();
      }
    };
  // The keyboard reaches the review's controls before the fields. Continue
  // moves on to Save, which writes on the compared version: the draft's
  // title with the other client's description.
  checks['review-keyboard'] = async () => {
    await open(375, 812);
    const compared = await conflict(retitled, theirs(NOTE));
    await settled();
    const order = [];
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press(tab);
      await page.waitForTimeout(50);
      order.push(await focused());
    }
    await page.keyboard.press(`Shift+${tab}`);
    const onContinue = await focused();
    await page.keyboard.press('Enter');
    const onSave = await focusUntil(page, /^footer:button:Save$/, focused);
    // The draft now builds on the compared version.
    const continued = [
      await title.inputValue(),
      await description.inputValue(),
    ];
    // Continue already hid the review. The store holds the write once the
    // Pod has answered it. The save ends, and the dialog closes, once the
    // editor has also read the saved version back (writes claim no
    // version); only then is nothing left for the next check's navigation
    // to cancel, which WebKit reports as a page error (#487).
    const [answer] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === 'PATCH' && r.url() === resource,
      ),
      page.keyboard.press('Enter'),
    ]);
    const ifMatch = answer.request().headers()['if-match'];
    const status = answer.status();
    const closed = await hidden(dialog);
    const body = (await storedTasks(origin)).find(
      (t) => t.context === work && t.body['@id'] === iri,
    )?.body;
    const value = (key) => body?.[`https://schema.org/${key}`]?.[0]?.['@value'];
    return {
      pass:
        order[0] === 'review:summary:Show all fields' &&
        order[1] === 'review:button:Check current version' &&
        order[2] === 'review:button:Use the pod’s version' &&
        order[3] === 'review:button:Continue with my changes' &&
        order[4] === 'fields:input:Title' &&
        onContinue === order[3] &&
        onSave === 'footer:button:Save' &&
        continued[0] === MINE &&
        continued[1] === NOTE &&
        ifMatch === compared &&
        status === 204 &&
        closed &&
        value('name') === MINE &&
        value('description') === NOTE,
      order,
      onContinue,
      onSave,
      continued,
      ifMatch,
      compared,
      status,
      closed,
      stored: { name: value('name'), description: value('description') },
    };
  };
  // Hidden and shown again, the dialog keeps its draft and the review, and
  // the review takes no focus.
  checks['review-reopened-draft'] = async () => {
    await open(375, 812);
    await conflict(retitled, theirs(NOTE));
    await settled();
    const before = await heading.textContent();
    await title.focus();
    await page.evaluate(() => window.reviewGate.hide());
    const hid = await hidden(dialog, 5000);
    await page.evaluate(() => window.reviewGate.show());
    await heading.waitFor();
    await settle(page);
    await page.waitForTimeout(600);
    const focus = await focused();
    return {
      pass:
        hid &&
        (await heading.textContent()) === before &&
        (await title.inputValue()) === MINE &&
        !focus.startsWith('review:'),
      hid,
      before,
      focus,
    };
  };
  // The value labels and the note, light and dark (scripts/ui-contrast.js).
  for (const scheme of ['light', 'dark'])
    checks[`review-contrast-${scheme}`] = async () => {
      await page.emulateMedia({ colorScheme: scheme });
      try {
        await open(375, 812);
        await conflict(retitled, theirs(NOTE));
        await settled();
        await page.addScriptTag({ content: contrastScript });
        const measured = await section.evaluate((el) => window.uiContrast(el));
        const has = (text) => measured.some((r) => r.what.includes(text));
        return {
          pass:
            has('"Your draft"') &&
            has('"Current on the pod"') &&
            has('"Continuing keeps the pod’s value"') &&
            measured.every((r) => r.pass),
          failing: measured.filter((r) => !r.pass),
          measured: measured.length,
        };
      } finally {
        await page.emulateMedia({ colorScheme: null });
      }
    };
  // A phone in landscape: the heading and the actions in view, inside the
  // side insets (Chromium emulates them).
  checks['review-landscape-insets'] = async () => {
    const insets = { left: 44, right: 44, bottom: 21 };
    await open(812, 375, insets);
    await conflict(retitled, theirs(NOTE));
    const m = await settled();
    const sides = await section.evaluate(
      (el, { left, right }) =>
        [...el.querySelectorAll(':scope > .sp-sdk-actions > button')].every(
          (button) => {
            const r = button.getBoundingClientRect();
            return r.left >= left - 0.5 && r.right <= innerWidth - right + 0.5;
          },
        ),
      cdp ? insets : { left: 0, right: 0 },
    );
    return {
      pass: m.focused && m.heading && m.primaryShown && sides && m.noSideScroll,
      sides,
      ...m,
    };
  };
  const results = [];
  try {
    await signIn(page, origin, '/?screen=review', { choose: false });
    await chooser(page).selectOption({ label: 'work' });
    await title.waitFor({ timeout: 15000 });
    for (const [id, run] of Object.entries(checks))
      results.push(await attemptOn(errors, id, run));
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 });
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/**
 * The README's workspace (`?workspace`): a canvas with a nonmodal filter
 * panel (WorkspacePanel, sempods-apps-template#143). The panel takes the
 * focus and gives it back, traps nothing, ignores presses beside it, sits
 * below SDK management and never resizes or remounts the canvas.
 */
async function workspace({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser);
  await signIn(page, origin);
  const cdp =
    engine === 'chromium' ? await context.newCDPSession(page) : undefined;
  const toggle = page.getByRole('button', { name: /^(Filters|Filter)$/ });
  const panel = page.getByRole('region', { name: /^(Filters|Filter)$/ });
  const canvas = page.locator('canvas[aria-label=Graph]');
  const load = async (width = 1280, height = 800, query = '') => {
    await page.setViewportSize({ width, height });
    await page.goto(origin + '/?workspace' + query);
    await canvas.first().waitFor();
    await settle(page);
  };
  /** Opens the panel from its toggle by keyboard. */
  const openByKeyboard = async () => {
    await toggle.focus();
    await page.keyboard.press('Enter');
    await panel.waitFor();
    await settle(page);
  };
  const where = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      const region = document.querySelector(
        '[data-sempods-ui=workspace-panel]',
      );
      if (!el || el === document.body) return 'body';
      if (region && el === region) return 'panel';
      if (region?.contains(el)) return 'in-panel';
      return (
        el.tagName.toLowerCase() +
        (el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '')
      );
    });
  const box = (locator) =>
    locator.first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, right: r.right, bottom: r.bottom, left: r.left };
    });
  /** The SDK's update notice on `&notices`, kept until dismissed. */
  const notice = page.locator(
    '[data-sempods-ui="notices"]:not([data-placement]) > ul > li',
  );
  const showNotice = async () => {
    await page.evaluate(() =>
      window.workspaceNotices.show({
        key: 'app-update',
        text: 'A new version is ready. It is used once every window of this app has been closed.',
        duration: 'until-dismissed',
      }),
    );
    await notice.first().waitFor();
    await settle(page);
  };
  /**
   * The notice, the panel and what the person reaches at the panel's Close,
   * its chips and the canvas between the header and the notice.
   */
  const layout = () =>
    page.evaluate(() => {
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, right: r.right, bottom: r.bottom, left: r.left };
      };
      const at = (el) => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(
          (r.left + r.right) / 2,
          (r.top + r.bottom) / 2,
        );
      };
      const item = document.querySelector(
        '[data-sempods-ui="notices"]:not([data-placement]) > ul > li',
      );
      const region = document.querySelector(
        '[data-sempods-ui=workspace-panel]',
      );
      const close = region?.querySelector('header button[aria-label=Close]');
      const content = region?.children[1];
      const canvas = document.querySelector('canvas[aria-label=Graph]');
      const n = rect(item);
      const c = rect(canvas);
      const above = n && c ? (c.top + Math.min(n.top, c.bottom)) / 2 : 0;
      return {
        width: innerWidth,
        height: innerHeight,
        notice: n,
        readable: item ? item.textContent.includes('A new version') : false,
        panel: rect(region),
        avoided: region?.hasAttribute('data-sempods-notices-avoid') ?? null,
        close: close ? close.contains(at(close)) : null,
        chips: region
          ? [...region.querySelectorAll('[role=row], [role=option]')].every(
              (chip) => chip.contains(at(chip)),
            )
          : null,
        scrolls: content ? content.scrollHeight > content.clientHeight : null,
        canvas:
          c && n && above > c.top
            ? document.elementFromPoint(c.left + 8, above)?.tagName
            : null,
      };
    });
  const inView = (m) =>
    m.notice.top >= 0 &&
    m.notice.left >= 0 &&
    m.notice.right <= m.width &&
    m.notice.bottom <= m.height;
  const checks = {
    // Opening moves the focus into the named region; Escape inside closes
    // it and returns the focus to the toggle.
    async 'workspace-panel-focus-entry-escape'() {
      await load();
      await openByKeyboard();
      const entered = await where();
      await page.keyboard.press('Tab');
      const tabbed = await where();
      await page.keyboard.press('Escape');
      const closed = await hidden(panel);
      const back = await where();
      return {
        pass:
          entered === 'panel' &&
          tabbed === 'in-panel' &&
          closed &&
          /^button(Filters|Filter)$/.test(back),
        entered,
        tabbed,
        back,
      };
    },
    // Close by pointer returns the focus to the toggle as well.
    async 'workspace-panel-close-returns-focus'() {
      await load();
      await toggle.click();
      await panel.waitFor();
      await panel.getByRole('button', { name: 'Close', exact: true }).click();
      const closed = await hidden(panel);
      const back = await where();
      return {
        pass: closed && /^button(Filters|Filter)$/.test(back),
        back,
      };
    },
    // No focus trap: Tab and Shift+Tab leave the panel while it stays open.
    async 'workspace-panel-no-trap'() {
      await load();
      await openByKeyboard();
      const leave = async (key) => {
        await panel.focus();
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press(key);
          const at = await where();
          if (at !== 'panel' && at !== 'in-panel') return at;
        }
        return 'trapped';
      };
      // The page has a link after the panel (main.tsx), so Tab leaves the
      // panel into the page in every engine.
      const forward = await leave(tabKey(engine));
      const backward = await leave(
        engine === 'webkit' && process.platform === 'darwin'
          ? 'Alt+Shift+Tab'
          : 'Shift+Tab',
      );
      const open = await panel.isVisible();
      return {
        pass:
          /After the workspace/.test(forward) && backward !== 'trapped' && open,
        forward,
        backward,
      };
    },
    // A press on the canvas beside the panel reaches the canvas and keeps
    // the panel; Escape in the canvas is the canvas's.
    async 'workspace-panel-press-beside'() {
      await load();
      await toggle.click();
      await panel.waitFor();
      const p = await box(panel);
      const c = await box(canvas);
      const x = Math.round((p.right + c.right) / 2);
      const y = Math.round((c.top + c.bottom) / 2);
      const hit = await page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.tagName.toLowerCase(),
        [x, y],
      );
      await page.mouse.click(x, y);
      await canvas.first().focus();
      await page.keyboard.press('Escape');
      await settle(page);
      const open = await panel.isVisible();
      const focus = await where();
      return {
        pass: hit === 'canvas' && open && focus === 'canvasGraph',
        hit,
        open,
        focus,
      };
    },
    // Opening and closing keep the canvas element and its size, on desktop
    // and on a phone.
    async 'workspace-panel-canvas-kept'() {
      const runs = [];
      for (const [width, height] of [
        [1280, 800],
        [375, 667],
      ]) {
        await load(width, height);
        await canvas.first().evaluate((el) => (el.dataset.kept = 'yes'));
        const before = await box(canvas);
        await toggle.click();
        await panel.waitFor();
        await settle(page);
        const during = await box(canvas);
        await panel.getByRole('button', { name: 'Close', exact: true }).click();
        await hidden(panel);
        await settle(page);
        const after = await box(canvas);
        const kept = await page.evaluate(
          () =>
            document.querySelectorAll('canvas').length === 1 &&
            document.querySelector('canvas')?.dataset.kept === 'yes',
        );
        runs.push({
          width,
          kept,
          same:
            JSON.stringify(before) === JSON.stringify(during) &&
            JSON.stringify(before) === JSON.stringify(after),
          before,
          during,
        });
      }
      return { pass: runs.every((r) => r.kept && r.same), runs };
    },
    // Phones: the full width at the bottom, up to 70% of the height, with
    // the canvas visible above; its content scrolls when it is too long.
    async 'workspace-panel-phone-bounds'() {
      await load(375, 667);
      await toggle.click();
      await panel.waitFor();
      await settle(page);
      const tall = await box(panel);
      await page.setViewportSize({ width: 375, height: 160 });
      await settle(page);
      const low = await panel.evaluate((el) => {
        const [header, content] = el.children;
        const r = el.getBoundingClientRect();
        return {
          top: r.top,
          bottom: r.bottom,
          headerTop: header.getBoundingClientRect().top,
          scrolls: content.scrollHeight > content.clientHeight,
          overflow: getComputedStyle(content).overflowY,
        };
      });
      return {
        pass:
          tall.left === 0 &&
          tall.right === 375 &&
          Math.abs(tall.bottom - 667) < 1 &&
          tall.top >= 667 * 0.3 - 1 &&
          low.top >= 160 * 0.3 - 1 &&
          low.headerTop >= 0 &&
          low.scrolls &&
          low.overflow === 'auto',
        tall,
        low,
      };
    },
    // SDK management opens above the panel and covers it; closing it
    // returns to the menu and leaves the panel open.
    async 'workspace-panel-below-management'() {
      await load();
      await toggle.click();
      await panel.waitFor();
      const menu = page.getByRole('button', { name: 'Menu', exact: true });
      const sheet = page.getByRole('dialog', { name: /Pods & access/ });
      await menu.click();
      await page.getByRole('menuitem', { name: 'Pods & access' }).click();
      await sheet.waitFor();
      await gone(page.getByRole('menu'));
      await settle(page);
      const p = await box(panel);
      const covered = await page.evaluate(
        ([x, y]) =>
          !document
            .querySelector('[data-sempods-ui=workspace-panel]')
            ?.contains(document.elementFromPoint(x, y)),
        [Math.round((p.left + p.right) / 2), Math.round(p.top + 20)],
      );
      await page.keyboard.press('Escape');
      const closed = await hidden(sheet);
      const focus = await focusUntil(page, /Menu/);
      const open = await panel.isVisible();
      return {
        pass: covered && closed && /Menu/.test(focus) && open,
        covered,
        focus,
        open,
      };
    },
    // German: the SDK's close text.
    async 'workspace-panel-german'() {
      await load(1280, 800, '&lang=de');
      await toggle.click();
      await panel.waitFor();
      const close = await panel
        .getByRole('button', { name: 'Schließen', exact: true })
        .count();
      return { pass: close === 1, close };
    },
    // Safe-area insets: the phone's content clears the home indicator, the
    // landscape panel clears the side cutout.
    'workspace-panel-insets': async () => {
      if (!cdp) return { pass: false, skip: 'no safe-area emulation' };
      const setInsets = (insets = {}) =>
        cdp.send('Emulation.setSafeAreaInsetsOverride', {
          insets: { top: 0, bottom: 0, left: 0, right: 0, ...insets },
        });
      try {
        await setInsets({ bottom: 34 });
        await load(375, 667);
        await toggle.click();
        await panel.waitFor();
        await settle(page);
        const phone = await panel.evaluate(
          (el) => getComputedStyle(el.children[1]).paddingBottom,
        );
        await setInsets({ left: 47, right: 47, bottom: 21 });
        await load(844, 390);
        await toggle.click();
        await panel.waitFor();
        await settle(page);
        const landscape = await box(panel);
        return {
          pass:
            phone === `${16 + 34}px` &&
            landscape.left >= 47 + 16 - 0.5 &&
            landscape.bottom <= 390 - 21 - 16 + 0.5,
          phone,
          landscape,
        };
      } finally {
        await setInsets();
      }
    },
    // Translucent where the browser blurs, solid with reduced transparency.
    'workspace-panel-reduced-transparency': async () => {
      if (!cdp)
        return {
          pass: false,
          skip: 'no prefers-reduced-transparency emulation',
        };
      const alpha = () =>
        panel.evaluate((el) => {
          const probe = document.createElement('canvas').getContext('2d');
          probe.fillStyle = getComputedStyle(el).backgroundColor;
          probe.fillRect(0, 0, 1, 1);
          return probe.getImageData(0, 0, 1, 1).data[3] / 255;
        });
      try {
        await load();
        await toggle.click();
        await panel.waitFor();
        await settle(page);
        const normal = await alpha();
        await cdp.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
        });
        await settle(page);
        const reduced = await alpha();
        return { pass: normal < 1 && reduced === 1, normal, reduced };
      } finally {
        await cdp.send('Emulation.setEmulatedMedia', { features: [] });
      }
    },
    // Phones (#429): an SDK notice stays readable above the bottom sheet,
    // which keeps its Close, its chips, its scrolling and Escape, while the
    // canvas above stays reachable; closing the sheet lets the notice down.
    async 'workspace-panel-notices-phone'() {
      await load(375, 667, '&notices');
      await showNotice();
      const alone = await layout();
      await toggle.click();
      await panel.waitFor();
      await settle(page);
      const open = await layout();
      // Long content, as Explorer's list of areas: the sheet grows to 70%
      // of the height and scrolls, the notice moves up with it.
      const content = panel.locator(':scope > div');
      await content.evaluate((el) => {
        const list = document.createElement('div');
        list.id = 'long-content';
        list.style.height = '1200px';
        el.append(list);
      });
      await settle(page);
      const long = await layout();
      await content.hover();
      await page.mouse.wheel(0, 200);
      await settle(page);
      const scrolled = await content.evaluate((el) => el.scrollTop);
      await page.evaluate(() =>
        document.getElementById('long-content').remove(),
      );
      await settle(page);
      // The canvas between the header and the notice takes a press, and
      // the sheet stays.
      const canvasBox = await box(canvas);
      await page.mouse.click(
        canvasBox.left + 8,
        (canvasBox.top + open.notice.top) / 2,
      );
      const kept = await panel.isVisible();
      // Escape in the sheet closes it; the notice goes back down.
      await panel.focus();
      await page.keyboard.press('Escape');
      const closed = await hidden(panel);
      await settle(page);
      const after = await layout();
      // Close by pointer, which a covering notice would intercept.
      await toggle.click();
      await panel.waitFor();
      await settle(page);
      await panel
        .getByRole('button', { name: 'Close', exact: true })
        .click({ timeout: 2000 });
      const closedByPointer = await hidden(panel);
      return {
        pass:
          alone.avoided === null &&
          open.avoided === true &&
          open.readable &&
          inView(open) &&
          open.notice.bottom <= open.panel.top + 0.5 &&
          open.close === true &&
          open.chips === true &&
          open.canvas === 'CANVAS' &&
          inView(long) &&
          long.panel.top < open.panel.top &&
          long.notice.bottom <= long.panel.top + 0.5 &&
          long.close === true &&
          long.scrolls === true &&
          scrolled > 0 &&
          kept &&
          closed &&
          Math.abs(after.notice.bottom - alone.notice.bottom) < 1 &&
          closedByPointer,
        alone,
        open,
        long,
        scrolled,
        after,
      };
    },
    // From 640px the side panel leaves the notice where it was, also when
    // a phone turns to landscape with the panel open, and a side panel
    // that becomes the bottom sheet while open lifts it (#429).
    async 'workspace-panel-notices-wide'() {
      const same = (a, b) =>
        ['top', 'right', 'bottom', 'left'].every(
          (edge) => Math.abs(a[edge] - b[edge]) < 0.5,
        );
      const runs = [];
      for (const [width, height] of [
        [1280, 800],
        [844, 390],
      ]) {
        await load(width, height, '&notices');
        await showNotice();
        const alone = await layout();
        await toggle.click();
        await panel.waitFor();
        await settle(page);
        const side = await layout();
        await page.setViewportSize({ width: 375, height: 667 });
        await settle(page);
        const phone = await layout();
        await page.setViewportSize({ width, height });
        await settle(page);
        const open = await layout();
        runs.push({
          width,
          pass:
            side.avoided === false &&
            same(side.notice, alone.notice) &&
            phone.avoided === true &&
            inView(phone) &&
            phone.notice.bottom <= phone.panel.top + 0.5 &&
            phone.close === true &&
            open.avoided === false &&
            inView(open) &&
            same(open.notice, alone.notice) &&
            open.close === true,
          alone,
          side,
          phone,
          open,
        });
      }
      return { pass: runs.every((r) => r.pass), runs };
    },
  };
  const results = [];
  for (const [id, run] of Object.entries(checks))
    results.push(await attemptOn(errors, id, run));
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/**
 * The search bar with suggestions (SuggestField) on `?screen=search`: its
 * keyboard, its states as announced and its layout. The checks set what the
 * app's search found through `window.searchGate`.
 */
async function search({ browser, origin }) {
  const { context, page, errors } = await newPage(browser);
  const field = page.getByRole('combobox', {
    name: /^(Address or search|Adresse oder Suche)$/,
  });
  const listbox = page.getByRole('listbox');
  const status = page.getByRole('status');
  const opened = page.getByRole('list', { name: 'Opened' });
  const suggestion = (id, label, source) => ({
    id: `https://pod.example/${id}`,
    label,
    detail: `https://pod.example/${id}`,
    ...(source ? { source } : {}),
  });
  const alice = suggestion('alice#me', 'Alice', 'Work');
  const bob = suggestion('bob#me', 'Bob');
  const carol = suggestion('carol#me', 'Carol', 'Home');
  const found = (state) =>
    page.evaluate((state) => window.searchGate(state), state);
  // The gate page sets `window.searchGate` in an effect, which WebKit can run
  // after the page has loaded and the field is shown.
  const gateReady = (on) =>
    on.waitForFunction(() => typeof window.searchGate === 'function');
  /** The announcement once it says `text`, or what it says after 3s. */
  const announced = async (text) => {
    await page
      .waitForFunction(
        (text) =>
          document.querySelector('[role="status"][data-live-announcer]')
            ?.textContent === text,
        text,
        { timeout: 3000 },
      )
      .catch(() => {});
    return status.textContent();
  };
  const open = async ({ width = 1280, lang = 'en', mode } = {}) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(
      origin +
        `/?screen=search${lang === 'de' ? '&lang=de' : ''}${
          mode ? `&mode=${mode}` : ''
        }`,
    );
    await field.waitFor();
    await gateReady(page);
  };
  /**
   * The label of the suggestion the keyboard is on in `input`, if any; with
   * `expected`, once it is that label, or what it is after 3s. React can
   * render the active suggestion after a key press has returned, later on
   * a loaded runner.
   */
  const activeIn = async (input, expected) => {
    const read = () =>
      input.evaluate((el) => {
        const id = el.getAttribute('aria-activedescendant');
        const option = id ? document.getElementById(id) : null;
        return option?.querySelector('[slot="label"]')?.textContent ?? null;
      });
    let label = await read();
    const end = Date.now() + 3000;
    while (expected !== undefined && label !== expected && Date.now() < end) {
      await input.page().waitForTimeout(50);
      label = await read();
    }
    return label;
  };
  /** The same in the search field. */
  const active = (expected) => activeIn(field, expected);
  const focused = () =>
    page.evaluate(() => document.activeElement?.getAttribute('role') ?? null);
  const log = async () =>
    (await opened.getByRole('listitem').allTextContents()).map((t) => t.trim());
  /**
   * Records, until `heard`, how often a suggestion list is in the page and
   * what any live region says: the field's own and React Aria's announcer.
   */
  const listen = (on = page) =>
    on.evaluate(() => {
      const seen = { lists: 0, said: [] };
      const live = '[aria-live], [role="status"], [role="log"], [role="alert"]';
      const read = (records) => {
        if (document.querySelector('[role="listbox"]')) seen.lists++;
        for (const record of records) {
          const target =
            record.target instanceof Element
              ? record.target
              : record.target.parentElement;
          if (!target?.closest(live)) continue;
          const texts =
            record.type === 'characterData'
              ? [record.target.textContent]
              : [...record.addedNodes]
                  .filter((node) => node.isConnected)
                  .map((node) => node.textContent);
          for (const text of texts)
            if (text?.trim()) seen.said.push(text.trim());
        }
      };
      // What a region still holds once the task's microtasks have run, as
      // assistive technology reads it: SuggestField takes React Aria's
      // count out again when React Aria creates its announcer with it.
      const observer = new MutationObserver((records) =>
        window.queueMicrotask(() => read(records)),
      );
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
      window.liveHeard = () => {
        read(observer.takeRecords());
        observer.disconnect();
        return seen;
      };
    });
  // React Aria's announcer speaks up to 100ms late the first time.
  const heard = async (on = page) => {
    await settle(on);
    await on.waitForTimeout(300);
    return on.evaluate(() => window.liveHeard());
  };
  /**
   * What every live region says while a search for "x" loads and `steps`
   * set its results, each once the field's status says its text, and then
   * as the keyboard moves to the first suggestion of the last results; on
   * `on`, a page in the browser locale of its own.
   */
  const searchHeard = async (on, lang, steps) => {
    await on.goto(origin + `/?screen=search${lang === 'de' ? '&lang=de' : ''}`);
    await gateReady(on);
    await on.evaluate(() => window.searchGate({ items: [], loading: true }));
    const input = on.getByRole('combobox');
    await input.click();
    await listen(on);
    await on.keyboard.type('x');
    for (const [state, text] of steps) {
      if (state) await on.evaluate((s) => window.searchGate(s), state);
      await on.waitForFunction(
        (text) =>
          document.querySelector('[role="status"][data-live-announcer]')
            ?.textContent === text,
        text,
        { timeout: 3000 },
      );
    }
    await on.keyboard.press('ArrowDown');
    const results = steps.findLast(([state]) => state)?.[0].items ?? [];
    const active = await activeIn(input, results[0]?.label ?? null);
    // React Aria leaves the active option to the screen reader, also on Apple
    // devices: since react-aria 3.54 it says only a section change.
    return { active, ...(await heard(on)) };
  };
  const checks = {
    // Typing opens the suggestions; arrows move, Enter chooses one and the
    // focus stays in the field.
    async 'search-arrow-enter-chooses'() {
      await open();
      await field.click();
      await page.keyboard.type('a');
      await found({ items: [alice, bob] });
      await listbox.waitFor();
      await page.keyboard.press('ArrowDown');
      const first = await active('Alice');
      await page.keyboard.press('ArrowDown');
      const second = await active('Bob');
      await page.keyboard.press('Enter');
      await hidden(listbox);
      const entries = await log();
      return {
        pass:
          first === 'Alice' &&
          second === 'Bob' &&
          entries.join() === 'select ' + bob.id &&
          (await focused()) === 'combobox',
        first,
        second,
        entries,
      };
    },
    // Enter with no suggestion active submits the typed address, while
    // suggestions show and without them.
    async 'search-enter-submits-text'() {
      await open();
      await field.click();
      await page.keyboard.type('https://pod.example/dan');
      await found({ items: [alice] });
      await listbox.waitFor();
      await page.keyboard.press('Enter');
      await hidden(listbox);
      await page.keyboard.press('End');
      await page.keyboard.type('#me');
      await found({ items: [] });
      await page.keyboard.press('Enter');
      const entries = await log();
      return {
        pass:
          entries.join() ===
          'submit https://pod.example/dan,submit https://pod.example/dan#me',
        entries,
      };
    },
    // Escape closes the suggestions and keeps the focus and the text in the
    // field.
    async 'search-escape-keeps-focus'() {
      await open();
      await field.click();
      await page.keyboard.type('bo');
      await found({ items: [bob] });
      await listbox.waitFor();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Escape');
      await hidden(listbox);
      const value = await field.inputValue();
      const entries = await log();
      return {
        pass:
          value === 'bo' &&
          (await focused()) === 'combobox' &&
          entries.length === 0,
        value,
        entries,
      };
    },
    // Results that arrive and reorder keep the suggestion the keyboard is
    // on.
    async 'search-reorder-keeps-active'() {
      await open();
      await field.click();
      await page.keyboard.type('o');
      await found({ items: [alice, bob], loading: true });
      await listbox.waitFor();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      const before = await active('Bob');
      await found({ items: [carol, bob, alice] });
      await listbox.getByRole('option').nth(2).waitFor();
      const after = await active();
      await page.keyboard.press('ArrowDown');
      const next = await active('Alice');
      return {
        pass: before === 'Bob' && after === 'Bob' && next === 'Alice',
        before,
        after,
        next,
      };
    },
    // Each state is announced, also while the suggestions hide the rest of
    // the page from assistive technology.
    async 'search-states-announced'() {
      await open();
      await field.click();
      await page.keyboard.type('x');
      const seen = {};
      await found({ items: [], loading: true });
      seen.loading = await announced('Searching …');
      seen.openWhileLoading = await listbox.isVisible();
      await found({ items: [] });
      seen.empty = await announced('No suggestions.');
      await found({ items: [alice], loading: true, failed: 'some' });
      seen.partial = await announced(
        '1 suggestion. Searching for more … Some sources could not be searched.',
      );
      await found({ items: [], failed: 'all' });
      seen.failed = await announced('The search failed.');
      await open({ lang: 'de' });
      await field.click();
      await page.keyboard.type('x');
      await found({ items: [], loading: true });
      seen.german = await announced('Suche läuft …');
      return {
        pass:
          seen.loading === 'Searching …' &&
          seen.openWhileLoading &&
          seen.empty === 'No suggestions.' &&
          seen.partial ===
            '1 suggestion. Searching for more … Some sources could not be searched.' &&
          seen.failed === 'The search failed.' &&
          seen.german === 'Suche läuft …',
        ...seen,
      };
    },
    // Only the field's status speaks about its suggestions, in every live
    // region, React Aria's announcer included, and in the provider's
    // language: a search still loading says that it searches, not "0
    // options available.", and each result once, without React Aria's
    // count beside it, also in a German browser. On Apple devices React
    // Aria still says the active suggestion, for VoiceOver (#326).
    async 'search-live-regions'() {
      const english = [
        [null, 'Searching …'],
        [
          { items: [alice], loading: true },
          '1 suggestion. Searching for more …',
        ],
        [{ items: [alice, bob] }, '2 suggestions.'],
        [{ items: [bob] }, '1 suggestion.'],
        [{ items: [] }, 'No suggestions.'],
        [{ items: [alice, carol] }, '2 suggestions.'],
      ];
      const en = await searchHeard(page, 'en', english);
      const de = await newPage(browser, { locale: 'de-DE' });
      const german = await searchHeard(de.page, 'de', [
        [null, 'Suche läuft …'],
        [{ items: [alice, bob] }, '2 Vorschläge.'],
      ]);
      await de.context.close();
      return {
        pass:
          en.active === 'Alice' &&
          en.said.join('|') === english.map(([, text]) => text).join('|') &&
          german.active === 'Alice' &&
          german.said.join('|') === 'Suche läuft …|2 Vorschläge.' &&
          de.errors.length === 0,
        en,
        german,
        errors: de.errors,
      };
    },
    // At 375px: 44px targets, labels on at most two lines, the exact address
    // on one cut-off line, nothing wider than the screen, one focus cue.
    async 'search-phone-layout'() {
      await open({ width: 375 });
      await field.click();
      await page.keyboard.type('a');
      const long = {
        ...suggestion(
          'a-very-long-resource-name-without-any-spaces-that-keeps-going#it',
          'A very long resource label that goes on and on across more than two lines on a phone screen of 375 pixels',
          'A Pod with a long name',
        ),
      };
      await found({ items: [long, bob] });
      await listbox.waitFor();
      await settle(page);
      const m = await page.evaluate(() => {
        const input = document.querySelector('[role="combobox"]');
        const group = input.closest('[data-slot="input-group"]');
        const options = [...document.querySelectorAll('[role="option"]')];
        const label = options[0].querySelector('[slot="label"]');
        const detail = options[0].querySelector('[slot="description"] span');
        const popover = document.querySelector(
          '[data-slot="combobox-content"]',
        );
        const lineHeight = parseFloat(getComputedStyle(label).lineHeight);
        return {
          input: group.getBoundingClientRect().height,
          options: options.map((o) => o.getBoundingClientRect().height),
          labelLines: Math.round(
            label.getBoundingClientRect().height / lineHeight,
          ),
          detailCut: detail.scrollWidth > detail.clientWidth,
          detailFull: detail.textContent,
          popoverRight: popover.getBoundingClientRect().right,
          pageWidth: document.documentElement.scrollWidth,
          viewport: innerWidth,
          inputOutline: getComputedStyle(input).outlineStyle,
          groupOutline: getComputedStyle(group).outlineStyle,
          groupRing: getComputedStyle(group).boxShadow,
        };
      });
      return {
        pass:
          m.input >= 44 &&
          m.options.every((h) => h >= 44) &&
          m.labelLines <= 2 &&
          m.detailCut &&
          m.detailFull.endsWith('keeps-going#it') &&
          m.popoverRight <= m.viewport &&
          m.pageWidth <= m.viewport &&
          m.inputOutline === 'none' &&
          m.groupOutline === 'solid',
        ...m,
      };
    },
    // A visual per suggestion (#361) at 375 and 1280px, light and dark: a
    // 40px box before the label, hidden from assistive technology, a photo
    // filling it and an icon centred in it; rows with a photo, an icon and
    // none line up; a long label still wraps to two lines, the exact
    // address stays on one, rows are 44px or more and nothing is wider
    // than the screen.
    async 'search-media-layout'() {
      const long = {
        ...suggestion(
          'a-very-long-resource-name-without-any-spaces-that-keeps-going#it',
          'A very long resource label that goes on and on across more than two lines on a phone screen of 375 pixels',
          'A Pod with a long name',
        ),
        picture: 'photo',
      };
      const cases = [];
      for (const width of [375, 1280])
        for (const scheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme: scheme });
          await open({ width });
          await found({ items: [long, { ...bob, picture: 'icon' }, carol] });
          await field.click();
          await page.keyboard.type('a');
          await listbox.waitFor();
          await page.waitForFunction(() =>
            [...document.querySelectorAll('[role="option"] img')].every(
              (img) => img.complete && img.naturalWidth > 0,
            ),
          );
          await settle(page);
          const m = await page.evaluate(() => {
            const rect = (el) => el.getBoundingClientRect();
            const lines = (el) =>
              Math.round(
                rect(el).height / parseFloat(getComputedStyle(el).lineHeight),
              );
            const popover = document.querySelector(
              '[data-slot="combobox-content"]',
            );
            const rows = [...document.querySelectorAll('[role="option"]')].map(
              (o) => {
                const box = o.querySelector('[data-slot="suggestion-media"]');
                const label = o.querySelector('[slot="label"]');
                const detail = o.querySelector('[slot="description"] span');
                const img = box?.querySelector('img');
                const icon = box?.querySelector('svg');
                const centre = (r) => [
                  (r.left + r.right) / 2,
                  (r.top + r.bottom) / 2,
                ];
                return {
                  height: rect(o).height,
                  box: box
                    ? {
                        left: rect(box).left,
                        right: rect(box).right,
                        width: rect(box).width,
                        height: rect(box).height,
                        hidden: box.getAttribute('aria-hidden'),
                      }
                    : null,
                  labelLeft: rect(label).left,
                  labelLines: lines(label),
                  detailLines: detail ? lines(detail) : null,
                  detailCut: detail
                    ? detail.scrollWidth > detail.clientWidth
                    : null,
                  img: img
                    ? { width: rect(img).width, height: rect(img).height }
                    : null,
                  icon: icon
                    ? {
                        width: rect(icon).width,
                        offset: Math.max(
                          ...centre(rect(icon)).map((c, i) =>
                            Math.abs(c - centre(rect(box))[i]),
                          ),
                        ),
                      }
                    : null,
                };
              },
            );
            return {
              rows,
              popoverRight: rect(popover).right,
              pageWidth: document.documentElement.scrollWidth,
              viewport: innerWidth,
            };
          });
          const [first, second, third] = m.rows;
          const same = (values) =>
            values.every((v) => Math.abs(v - values[0]) < 0.5);
          const pass =
            m.rows.length === 3 &&
            m.rows.every(
              (r) =>
                r.height >= 44 &&
                r.box?.width === 40 &&
                r.box.height === 40 &&
                r.box.hidden === 'true' &&
                r.box.right <= r.labelLeft &&
                r.labelLines <= 2 &&
                (r.detailLines === null || r.detailLines === 1),
            ) &&
            same(m.rows.map((r) => r.box.left)) &&
            same(m.rows.map((r) => r.labelLeft)) &&
            (width > 375 || (first.labelLines === 2 && first.detailCut)) &&
            first.img?.width === 40 &&
            first.img.height === 40 &&
            second.icon?.width === 20 &&
            second.icon.offset < 1 &&
            third.img === null &&
            third.icon === null &&
            m.popoverRight <= m.viewport &&
            m.pageWidth <= m.viewport;
          cases.push({ width, scheme, pass, ...m });
        }
      await page.emulateMedia({ colorScheme: null });
      return { pass: cases.every((c) => c.pass), cases };
    },
    // With visuals, assistive technology reads the suggestions as without
    // them (#361): the same accessibility tree, names and descriptions, and
    // the field's announcements unchanged while results with visuals load
    // and arrive.
    async 'search-media-unheard'() {
      const pictured = [
        { ...alice, picture: 'photo' },
        { ...bob, picture: 'icon' },
        carol,
      ];
      await open();
      await field.click();
      await page.keyboard.type('a');
      const read = async (items) => {
        await found({ items });
        await listbox.getByRole('option').nth(2).waitFor();
        await settle(page);
        return {
          tree: await listbox.ariaSnapshot(),
          described: await listbox.evaluate((list) =>
            [...list.querySelectorAll('[role="option"]')].map((o) =>
              (o.getAttribute('aria-describedby') ?? '')
                .split(' ')
                .map((id) => document.getElementById(id)?.textContent ?? '')
                .join('|'),
            ),
          ),
        };
      };
      const plain = await read([alice, bob, carol]);
      const withMedia = await read(pictured);
      const media = await listbox
        .locator('[data-slot="suggestion-media"]')
        .count();
      const steps = [
        [null, 'Searching …'],
        [
          { items: pictured.slice(0, 1), loading: true },
          '1 suggestion. Searching for more …',
        ],
        [{ items: pictured }, '3 suggestions.'],
      ];
      const said = await searchHeard(page, 'en', steps);
      const expected = steps.map(([, text]) => text);
      return {
        pass:
          media === 3 &&
          withMedia.tree === plain.tree &&
          withMedia.described.join() === plain.described.join() &&
          said.active === 'Alice' &&
          said.said.join('|') === expected.join('|'),
        plain,
        withMedia,
        media,
        said,
      };
    },
    // The app's notice (#361) shows under the open suggestions, below the
    // field's own status line, both inside the popover's height while the
    // suggestions scroll, at 375px; it reaches no live region, and it goes
    // with the suggestions.
    async 'search-notice'() {
      const notice = 'Showing the first 30 results.';
      const many = Array.from({ length: 30 }, (_, i) =>
        suggestion(`r${i}`, `Result ${i + 1}`, 'Work'),
      );
      await open({ width: 375 });
      await found({ items: many, loading: true, notice });
      await field.click();
      await listen();
      await page.keyboard.type('a');
      await listbox.waitFor();
      const status = await announced('30 suggestions. Searching for more …');
      const heardNow = await heard();
      const m = await page.evaluate((notice) => {
        const rect = (el) => el.getBoundingClientRect();
        const popover = document.querySelector(
          '[data-slot="combobox-content"]',
        );
        const list = popover.querySelector('[role="listbox"]');
        const line = popover.querySelector('[data-slot="suggest-notice"]');
        const status = line?.previousElementSibling;
        return {
          text: line?.textContent,
          scrolls: list.scrollHeight > list.clientHeight,
          listBottom: rect(list).bottom,
          statusTop: status ? rect(status).top : null,
          statusBottom: status ? rect(status).bottom : null,
          lineTop: line ? rect(line).top : null,
          lineBottom: line ? rect(line).bottom : null,
          popoverBottom: rect(popover).bottom,
          live: !!line?.closest(
            '[aria-live], [role="status"], [role="log"], [role="alert"]',
          ),
          inLive: [
            ...document.querySelectorAll(
              '[aria-live], [role="status"], [role="log"], [role="alert"]',
            ),
          ].some((region) => region.textContent.includes(notice)),
        };
      }, notice);
      await page.keyboard.press('Escape');
      await hidden(listbox);
      const gone = await page.getByText(notice).count();
      return {
        pass:
          m.text === notice &&
          m.scrolls &&
          m.statusTop >= m.listBottom - 0.5 &&
          m.lineTop >= m.statusBottom - 0.5 &&
          m.lineBottom <= m.popoverBottom + 0.5 &&
          !m.live &&
          !m.inLive &&
          status === '30 suggestions. Searching for more …' &&
          heardNow.said.every((text) => !text.includes(notice)) &&
          heardNow.said.at(-1) === status &&
          gone === 0,
        ...m,
        status,
        said: heardNow.said,
        gone,
      };
    },
    // An address bar (#324): for an address and a single character the
    // field neither opens its suggestions nor announces a search, also on
    // the arrow keys; Enter submits and the first Escape reaches the panel.
    // A searchable text suggests in the same input, whose suggestions take
    // the first Escape again; Ctrl/Cmd-K focuses and selects it (`ref`).
    async 'search-address-mode'() {
      await open({ mode: 'address' });
      await listen();
      await field.click();
      await field.evaluate((input) => (window.addressInput = input));
      // The complete address arrives at once, as when it is pasted; its
      // prefixes, typed one by one, are searchable text.
      await page.keyboard.insertText('https://pod.example/dan');
      // Even a search result the app still holds stays unused.
      await found({ items: [] });
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowUp');
      await settle(page);
      const expanded = await field.getAttribute('aria-expanded');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Enter');
      await field.fill('');
      await page.keyboard.type('d');
      await page.keyboard.press('ArrowDown');
      const quiet = await heard();
      const addressLog = await log();
      // Searchable text: the same input suggests again.
      await page.keyboard.type('a');
      await found({ items: [alice, carol] });
      await listbox.waitFor();
      const said = await announced('2 suggestions.');
      const same = await field.evaluate(
        (input) => input === window.addressInput,
      );
      await page.keyboard.press('Escape');
      await hidden(listbox);
      const afterFirst = await log();
      await page.keyboard.type('n');
      await listbox.waitFor();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      const chosen = await active('Carol');
      await page.keyboard.press('Enter');
      await hidden(listbox);
      await page.getByRole('heading', { name: 'Explorer' }).click();
      await page.keyboard.press('ControlOrMeta+k');
      const selected = await field.evaluate((input) => ({
        focused: document.activeElement === input,
        all:
          input.selectionStart === 0 &&
          input.selectionEnd === input.value.length,
        value: input.value,
      }));
      const entries = await log();
      return {
        pass:
          expanded === 'false' &&
          quiet.lists === 0 &&
          quiet.said.length === 0 &&
          addressLog.join() === 'close,submit https://pod.example/dan' &&
          said === '2 suggestions.' &&
          same &&
          afterFirst.length === 2 &&
          chosen === 'Carol' &&
          entries.at(-1) === 'select ' + carol.id &&
          selected.focused &&
          selected.all &&
          selected.value === 'dan',
        expanded,
        quiet,
        addressLog,
        said,
        same,
        afterFirst,
        chosen,
        selected,
        entries,
      };
    },
    // An address pasted over searched text closes the suggestions without
    // an announcement, also React Aria's count ("0 options available"); a
    // touch on the input's exact centre, which React Aria takes for an
    // iPad's virtual click, does not open them either (#324).
    async 'search-address-after-search'() {
      await open({ mode: 'address' });
      await field.click();
      await page.keyboard.type('da');
      await found({ items: [alice, carol] });
      await listbox.waitFor();
      await announced('2 suggestions.');
      // What React Aria says about the search itself has been said.
      await page.waitForTimeout(300);
      await listen();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.insertText('https://pod.example/dan');
      await hidden(listbox);
      const pasted = await heard();
      // React Aria ignores a touch within 500ms of the page's start.
      await page.waitForFunction(() => performance.now() > 600);
      await listen();
      await field.evaluate((input) => {
        const box = input.getBoundingClientRect();
        const event = new Event('touchend', {
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(event, 'changedTouches', {
          value: [
            {
              identifier: 0,
              target: input,
              clientX: Math.ceil(box.left + box.width / 2),
              clientY: Math.ceil(box.top + box.height / 2),
            },
          ],
        });
        input.dispatchEvent(event);
      });
      const touched = await heard();
      const expanded = await field.getAttribute('aria-expanded');
      const focused = await field.evaluate(
        (input) => document.activeElement === input,
      );
      return {
        pass:
          pasted.said.length === 0 &&
          touched.lists === 0 &&
          touched.said.length === 0 &&
          expanded === 'false' &&
          focused,
        pasted,
        touched,
        expanded,
        focused,
      };
    },
    // A press chooses a suggestion too.
    async 'search-press-chooses'() {
      await open();
      await field.click();
      await page.keyboard.type('c');
      await found({ items: [alice, carol] });
      await listbox.getByRole('option', { name: /Carol/ }).click();
      await hidden(listbox);
      const entries = await log();
      return { pass: entries.join() === 'select ' + carol.id, entries };
    },
  };
  const results = [];
  for (const [id, run] of Object.entries(checks))
    results.push(await attemptOn(errors, id, run));
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

const longList = '夏の買い物 / Dinge für die nächste gemeinsame Reise'.repeat(
  2,
);

/** Answers every Context description of the fixture Pods with its label. */
function labelContexts(page, label) {
  return page.route('**/_system/contexts/*', (route) => {
    const iri = route.request().url();
    return route.fulfill({
      json: {
        '@id': iri,
        '@type': ['http://www.w3.org/ns/sparql-service-description#NamedGraph'],
        'http://www.w3.org/ns/sparql-service-description#name': [
          { '@id': iri },
        ],
        'https://schema.sempods.org/public': [{ '@value': false }],
        'http://www.w3.org/2000/01/rdf-schema#label': [
          { '@value': label(iri) },
        ],
      },
    });
  });
}

/**
 * Equal Context labels within one Pod (#290): each row names its quieter
 * qualifier, the trigger keeps the Pod beneath, at 320px in both schemes.
 */
async function contextQualifiers({ browser, origin }) {
  const { context, page, errors } = await newPage(browser, {
    viewport: { width: 320, height: 700 },
  });
  await page.route('**/_system/contexts', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body['https://schema.sempods.org/writableContext'] = body[
      'https://schema.sempods.org/writableContext'
    ].filter((c) => c['@id'].endsWith('/work'));
    await route.fulfill({ json: body });
  });
  await labelContexts(page, () => 'Einkaufsliste');
  const results = [];
  try {
    await signIn(page, origin, '/?screen=contexts&lang=de', { choose: false });
    const trigger = page.getByRole('button', {
      name: 'List: Einkaufsliste · work · Privat',
      exact: true,
    });
    await trigger.waitFor();
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await trigger.click();
      const rows = ['work', 'personal'].map((q) =>
        page.getByRole('menuitemradio', {
          name: `Einkaufsliste · ${q}`,
          exact: true,
        }),
      );
      await rows[1].waitFor();
      await settle(page);
      const popup = page.locator('[role="dialog"]:has([role="menu"])');
      const measured = await popup.evaluate((el) => {
        const quiet = [...el.querySelectorAll('[role=menuitemradio] span')]
          .filter((s) => s.textContent?.startsWith(' · '))
          .map((s) => getComputedStyle(s).color);
        const label = el.querySelector('[role=menuitemradio] [slot=label]');
        return {
          quiet,
          label: label && getComputedStyle(label).color,
          right: Math.max(
            ...[...el.querySelectorAll('[role=menuitemradio]')].map(
              (r) => r.getBoundingClientRect().right,
            ),
          ),
          // The fixture's own target output may be wider; the chooser not.
          popup: el.getBoundingClientRect().right,
          trigger: document
            .querySelector('[data-slot=context-switch] button')
            ?.getBoundingClientRect().right,
        };
      });
      results.push({
        id: `qualifier-${scheme}`,
        pass:
          (await rows[0].count()) === 1 &&
          (await rows[1].count()) === 1 &&
          (await page
            .getByRole('group', { name: 'Privat', exact: true })
            .count()) === 1 &&
          measured.quiet.length === 2 &&
          measured.quiet.every((c) => c !== measured.label) &&
          Math.max(measured.right, measured.popup, measured.trigger) <= 320,
        measured,
      });
      await page.addScriptTag({ content: contrastScript });
      const failing = await popup.evaluate((el) =>
        window.uiContrast(el).filter((r) => !r.pass),
      );
      results.push({
        id: `qualifier-contrast-${scheme}`,
        pass: failing.length === 0,
        failing,
      });
      await page.keyboard.press('Escape');
    }
  } catch (error) {
    results.push({
      id: 'qualifier-journey',
      pass: false,
      error: String(error),
    });
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/**
 * SourceBadge in its four placements (#425), at 375px with a long Context
 * label and, once a second Pod is connected, a long Pod name: under a row's
 * title, in details, directly in a flex row of a grouped confirmation and as
 * the value of the README's destination control, which groups the writable
 * Contexts by Pod and saves in the one chosen. With one Pod a badge names
 * the Context only, with two every badge adds its Pod. In light and dark the
 * badges wrap inside the screen without sideways scroll, keep their row's
 * count on screen, stay whole inside the control, keep their text's
 * contrast, paint two tints that differ from each other and from the page,
 * and are passive (no role, not focusable). In forced colours the tint gives
 * way to the page's colour while text and border stay.
 */
async function sourceBadges({ browser, origin }) {
  const { context, page, errors } = await newPage(browser, {
    viewport: { width: 375, height: 812 },
  });
  const long =
    'Gemeinsame Einkaufsliste für das Ferienhaus am See mit allen Gästen';
  const family = 'Familie Mustermann-Schmidt aus der Gartenstraße';
  await page.route('**/_system/contexts/*', (route) => {
    const iri = route.request().url();
    return route.fulfill({
      json: {
        '@id': iri,
        '@type': ['http://www.w3.org/ns/sparql-service-description#NamedGraph'],
        'http://www.w3.org/ns/sparql-service-description#name': [
          { '@id': iri },
        ],
        'https://schema.sempods.org/public': [{ '@value': false }],
        'http://www.w3.org/2000/01/rdf-schema#label': [
          { '@value': iri.endsWith('/work') ? long : 'Haushalt' },
        ],
      },
    });
  });
  const valueBadge = page.locator(
    '[data-slot=select-trigger] [data-slot=source-badge]',
  );
  const measure = () =>
    page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const paint = canvas.getContext('2d', { willReadFrequently: true });
      // A colour as the browser paints it, whatever syntax it computes to.
      const painted = (css) => {
        paint.clearRect(0, 0, 1, 1);
        paint.fillStyle = css;
        paint.fillRect(0, 0, 1, 1);
        return [...paint.getImageData(0, 0, 1, 1).data].join(',');
      };
      const all = [
        ...document.querySelectorAll('main [data-slot=source-badge]'),
      ];
      const tinted = all.filter((b) => b.hasAttribute('data-tint'));
      const rows = document.querySelectorAll('[aria-label=Rows] li').length;
      const trigger = document.querySelector('[data-slot=select-trigger]');
      const inTrigger = trigger?.querySelector('[data-slot=source-badge]');
      const box = (el) => el.getBoundingClientRect();
      const style = (el) => getComputedStyle(el);
      const line = (b) => parseFloat(style(b).lineHeight);
      return {
        // Each Context in a row and in the confirmation, plus the details
        // and the control's value.
        count: tinted.length,
        expected: rows * 2 + 2,
        inside: tinted.every(
          (b) => box(b).left >= 0 && box(b).right <= innerWidth,
        ),
        counts: [...document.querySelectorAll('[data-count]')].every(
          (c) => box(c).right <= innerWidth,
        ),
        scroll: document.documentElement.scrollWidth - innerWidth,
        wrapped: tinted.every(
          (b) => b.textContent.length < 40 || box(b).height > line(b) * 1.5,
        ),
        texts: tinted.map((b) => b.textContent),
        control: inTrigger
          ? {
              whole:
                box(inTrigger).top >= box(trigger).top &&
                box(inTrigger).bottom <= box(trigger).bottom &&
                box(inTrigger).right <= box(trigger).right,
              badge: box(inTrigger).toJSON(),
              trigger: box(trigger).toJSON(),
            }
          : null,
        passive: all.every(
          (b) =>
            !b.hasAttribute('role') &&
            !b.hasAttribute('tabindex') &&
            b.tabIndex === -1,
        ),
        placeholder: all.find((b) => !b.hasAttribute('data-tint'))?.textContent,
        tints: [...new Set(tinted.map((b) => b.dataset.tint))],
        // The rows' badges by Pod: each Pod's Contexts paint apart.
        podsApart: Object.values(
          Object.groupBy(
            [...document.querySelectorAll('[aria-label=Rows] li')],
            (li) => li.dataset.connection,
          ),
        ).every((lis) => {
          const own = lis.map((li) =>
            painted(
              style(li.querySelector('[data-slot=source-badge]'))
                .backgroundColor,
            ),
          );
          return new Set(own).size === own.length;
        }),
        backgrounds: tinted.map((b) => painted(style(b).backgroundColor)),
        page: painted(style(document.body).backgroundColor),
        text: tinted.map((b) => painted(style(b).color)),
        pageText: painted(style(document.body).color),
        borders: tinted.map((b) => [
          style(b).borderTopStyle,
          parseFloat(style(b).borderTopWidth),
        ]),
      };
    });
  const results = [];
  try {
    await signIn(page, origin, '/?screen=contexts&part=sources&lang=de', {
      choose: false,
    });
    await valueBadge.getByText(long, { exact: true }).waitFor();
    const one = await measure();
    // One Pod: the Context's label alone, on every badge.
    results.push({
      id: 'source-badges-one-pod',
      pass:
        one.count === one.expected &&
        one.count > 0 &&
        one.texts.every((t) => t === long || t === 'Haushalt'),
      texts: one.texts,
    });
    await page.getByRole('button', { name: 'Connect second Pod' }).click();
    await page
      .locator('main [data-slot=source-badge]')
      .getByText(`${long} · ${family}`, { exact: true })
      .first()
      .waitFor();
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme, forcedColors: 'none' });
      await settle(page);
      const measured = await measure();
      await page.addScriptTag({ content: contrastScript });
      // Each tinted badge in view in turn, so every one is measured.
      const tinted = page.locator('main [data-slot=source-badge][data-tint]');
      const contrast = [];
      for (let i = 0; i < (await tinted.count()); i++) {
        await tinted.nth(i).scrollIntoViewIfNeeded();
        contrast.push(
          await tinted.nth(i).evaluate((b) => window.uiContrast(b)),
        );
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      const failing = contrast.flat().filter((r) => !r.pass);
      results.push({
        id: `source-badges-${scheme}`,
        pass:
          measured.count === measured.expected &&
          // Two Pods: every badge adds its Pod.
          measured.texts.every(
            (t) => t.endsWith(' · Privat') || t.endsWith(` · ${family}`),
          ) &&
          measured.inside &&
          measured.counts &&
          measured.scroll <= 0 &&
          measured.wrapped &&
          measured.control?.whole === true &&
          measured.passive &&
          measured.placeholder === '…' &&
          measured.backgrounds.every((bg) => bg !== measured.page) &&
          // Each tint index paints its own colour; Contexts of one Pod differ.
          new Set(measured.backgrounds).size === measured.tints.length &&
          measured.podsApart,
        measured,
      });
      results.push({
        id: `source-badges-contrast-${scheme}`,
        // Every tinted badge's text was measured, and none falls short.
        pass:
          contrast.length === measured.count &&
          contrast.every((r) => r.length > 0) &&
          failing.length === 0,
        measured: contrast.map((r) => r.length),
        failing,
      });
    }
    // The destination control groups by Pod and saves in the chosen one.
    await page.locator('[data-slot=select-trigger]').click();
    const listbox = page.getByRole('listbox');
    await listbox.waitFor();
    const groups = await listbox
      .locator('[data-slot=select-label]')
      .allTextContents();
    // Every option shows its whole text: a long one wraps inside the list
    // instead of running past its edge, where the list clips it.
    const options = await listbox.evaluate((list) => {
      const edge = list.getBoundingClientRect();
      return [...list.querySelectorAll('[role=option]')].map((option) => {
        const text = option.querySelector(':scope > span');
        const box = text.getBoundingClientRect();
        const line = Number.parseFloat(getComputedStyle(text).lineHeight);
        return {
          text: text.textContent,
          whole:
            text.scrollWidth <= text.clientWidth + 1 &&
            box.left >= edge.left - 1 &&
            box.right <= edge.right + 1,
          lines: Math.round(box.height / line),
        };
      });
    });
    results.push({
      id: 'source-badges-destination-options',
      pass:
        options.length === 4 &&
        options.every((o) => o.whole) &&
        options.some((o) => o.text.startsWith(long) && o.lines > 1),
      options,
    });
    await listbox
      .getByRole('option', { name: `${long} · ${family}`, exact: true })
      .click();
    await hidden(listbox);
    const chosen = await valueBadge.textContent();
    results.push({
      id: 'source-badges-destination',
      pass:
        groups.length === 2 &&
        groups.includes('Privat') &&
        groups.includes(family) &&
        chosen === `${long} · ${family}`,
      groups,
      chosen,
    });
    await page.emulateMedia({ colorScheme: 'light', forcedColors: 'active' });
    await settle(page);
    const forced = await measure();
    results.push({
      id: 'source-badges-forced-colors',
      pass:
        forced.count === forced.expected &&
        forced.count > 0 &&
        // The page's colour, or none where an engine only matches the query.
        forced.backgrounds.every(
          (bg) => bg === forced.page || bg.endsWith(',0'),
        ) &&
        forced.text.every((c) => c === forced.pageText) &&
        forced.borders.every(([kind, width]) => kind === 'solid' && width >= 1),
      forced,
    });
    await page.emulateMedia({ colorScheme: null, forcedColors: null });
  } catch (error) {
    results.push({
      id: 'source-badges-journey',
      pass: false,
      error: String(error),
    });
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/**
 * The app's settings in the access gate (#282): a corner button opens them
 * above the gate, which stays open; language and appearance change in place;
 * Escape closes only the settings, also on repeated presses; on a phone they
 * are a bottom sheet. Then the gate of a remembered Pod: the same settings,
 * and Forget without a write to the Pod.
 */
async function accessSettings({ browser, origin, engine }) {
  const results = [];
  const { context, page, errors } = await newPage(browser);
  const gateOpen = () =>
    page.evaluate(() => {
      const gate = document.querySelector('dialog[data-sempods-ui="gate"]');
      return Boolean(gate?.open && gate.matches(':modal'));
    });
  const settings = page.locator('dialog[data-sempods-ui="settings"]');
  const button = page.locator(
    'dialog[data-sempods-ui="gate"] > .sp-access-settings',
  );
  try {
    await fetch(origin + '/__reset');
    await page.goto(origin + '/');
    await page.locator('dialog[data-sempods-ui="gate"]').waitFor();
    results.push(
      await attempt('settings-button-in-corner', async () => {
        const box = await button.boundingBox();
        const name = await button.getAttribute('aria-label');
        // The gate opens on its own sign-in view, not on the settings button.
        const focus = await page.evaluate(() => ({
          inView: Boolean(
            document.activeElement?.closest(
              'dialog[data-sempods-ui="gate"] [data-sempods-access]',
            ),
          ),
          tag: document.activeElement?.tagName,
        }));
        return {
          pass:
            name === 'Settings' &&
            box !== null &&
            box.width >= 44 &&
            box.height >= 44 &&
            box.x + box.width >= 1280 - 60 &&
            box.y <= 60 &&
            focus.inView,
          name,
          box,
          focus,
        };
      }),
    );
    results.push(
      await attempt('settings-above-the-open-gate', async () => {
        await button.click();
        await settings.waitFor();
        const top = await settings.evaluate((dialog) => {
          const box = dialog.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          );
          return {
            hit: dialog.contains(hit),
            focusInside: dialog.contains(document.activeElement),
            modal: dialog.matches(':modal'),
          };
        });
        return {
          pass: top.hit && top.focusInside && top.modal && (await gateOpen()),
          ...top,
        };
      }),
    );
    results.push(
      // Plain fieldsets and radio labels, without app CSS (#339): one choice
      // per 44px row, the groups apart.
      await attempt('plain-choices-one-per-row', async () => {
        const rows = await settings.evaluate((dialog) =>
          [...dialog.querySelectorAll('fieldset')].map((fieldset) => ({
            top: fieldset.getBoundingClientRect().top,
            bottom: fieldset.getBoundingClientRect().bottom,
            labels: [...fieldset.querySelectorAll('label')].map((label) => {
              const box = label.getBoundingClientRect();
              return { top: box.top, height: box.height };
            }),
          })),
        );
        const stacked = rows.every((group) =>
          group.labels.every(
            (label, i) =>
              label.height >= 44 &&
              (i === 0 || label.top >= group.labels[i - 1].top + 44 - 0.5),
          ),
        );
        const apart = rows.every(
          (group, i) => i === 0 || group.top >= rows[i - 1].bottom + 8,
        );
        return { pass: rows.length === 2 && stacked && apart, rows };
      }),
    );
    results.push(
      await attempt('language-and-appearance-in-place', async () => {
        await page.evaluate(() => {
          window.sameDocument = true;
        });
        await settings.getByRole('radio', { name: 'Deutsch' }).check();
        await page.getByRole('dialog', { name: 'Einstellungen' }).waitFor();
        await settings.getByRole('radio', { name: 'Dunkel' }).check();
        const after = await page.evaluate(() => {
          const gate = document.querySelector('dialog[data-sempods-ui="gate"]');
          const rgb = getComputedStyle(gate)
            .backgroundColor.match(/[\d.]+/g)
            .slice(0, 3)
            .map(Number);
          return {
            sameDocument: window.sameDocument === true,
            signIn: [...gate.querySelectorAll('button')].some(
              (b) => b.textContent === 'Anmelden',
            ),
            dark: rgb.reduce((a, b) => a + b, 0) < 150,
            rgb,
          };
        });
        return {
          pass:
            after.sameDocument &&
            after.signIn &&
            after.dark &&
            (await gateOpen()),
          ...after,
        };
      }),
    );
    results.push(
      await attempt('escape-closes-only-the-settings', async () => {
        await page.keyboard.press('Escape');
        const closed = await gone(settings);
        const focus = await focusUntil(page, /Einstellungen/, (p) =>
          p.evaluate(
            () => document.activeElement?.getAttribute('aria-label') ?? '',
          ),
        );
        // No activation in between: a close watcher lets a repeated close
        // request through uncancelled; the gate shows again, focus kept.
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(100);
        const kept = await page.evaluate(
          () => document.activeElement?.getAttribute('aria-label') ?? '',
        );
        return {
          pass:
            closed &&
            focus === 'Einstellungen' &&
            kept === 'Einstellungen' &&
            (await gateOpen()),
          closed,
          focus,
          kept,
        };
      }),
    );
    results.push(
      await attempt('phone-bottom-sheet-and-backdrop', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        const corner = await button.boundingBox();
        await button.click();
        await settings.waitFor();
        const sheet = await settings.boundingBox();
        // A press beside the sheet, on its backdrop, closes it.
        await page.mouse.click(187, 20);
        const closed = await gone(settings);
        return {
          pass:
            corner !== null &&
            corner.x + corner.width <= 375 &&
            sheet !== null &&
            Math.abs(sheet.width - 375) <= 1 &&
            Math.abs(sheet.y + sheet.height - 812) <= 2 &&
            closed &&
            (await gateOpen()),
          corner,
          sheet,
          closed,
        };
      }),
    );
  } finally {
    await context.close();
  }
  // The gate's cause ends while its settings are open: both dialogs go and
  // the focus target outside them gets the focus, which a still modal
  // settings dialog would otherwise keep inert.
  const ending = await newPage(browser);
  try {
    const q = ending.page;
    results.push(
      await attempt('cause-ends-with-settings-open', async () => {
        await fetch(origin + '/__reset');
        await q.goto(origin + '/?screen=gate-settings');
        const gate = q.locator('dialog[data-sempods-ui="gate"]');
        await gate.getByRole('button', { name: 'Settings' }).click();
        const dialog = q.locator('dialog[data-sempods-ui="settings"]');
        await dialog.getByRole('radio', { name: 'English' }).focus();
        // Opening a Pod to read without a token ends the gate in place.
        await q.evaluate(
          (pod) => window.gateRuntime.connect(pod),
          origin + '/alice',
        );
        const closed = (await gone(gate)) && (await gone(dialog));
        const focus = await focusUntil(q, /gate-focus-target/, (p) =>
          p.evaluate(() => document.activeElement?.id || 'BODY'),
        );
        return {
          pass: closed && focus === 'gate-focus-target',
          closed,
          focus,
        };
      }),
    );
  } finally {
    await ending.context.close();
  }
  // A remembered Pod: signed in, then signed out keeping its address, as an
  // app's own panel does (`usePodActions({ signOut: true })`, #499).
  const remembered = await newPage(browser);
  try {
    const p = remembered.page;
    results.push(
      await attempt(
        'remembered-pod-gate-and-forget-without-writes',
        async () => {
          await signIn(p, origin);
          await p.evaluate(async () => {
            const [entry] = window.gateRuntime.getSnapshot();
            await window.gateRuntime.disconnect(entry.id);
          });
          const gate = p.locator('dialog[data-sempods-ui="gate"]');
          await gate
            .getByRole('button', { name: 'Sign in', exact: true })
            .waitFor();
          await gate.getByRole('button', { name: 'Settings' }).click();
          const dialog = p.locator('dialog[data-sempods-ui="settings"]');
          await dialog.getByRole('radio', { name: 'Deutsch' }).check();
          await dialog.getByRole('button', { name: 'Schließen' }).click();
          await gone(dialog);
          await gate.getByRole('button', { name: 'Pod auswählen' }).click();
          await gate
            .getByText('Gespeicherte Pods verwalten', { exact: true })
            .click();
          const list = gate.getByRole('list', {
            name: 'Pods auf diesem Gerät',
          });
          const kept = await shown(list);
          const writes = [];
          p.on('request', (request) => {
            if (request.method() !== 'GET' && request.url().startsWith(origin))
              writes.push(request.method() + ' ' + request.url());
          });
          await list
            .getByRole('button', { name: 'Von diesem Gerät entfernen' })
            .click();
          const forgotten = await gone(list);
          await p.waitForTimeout(200);
          return {
            pass: kept && forgotten && writes.length === 0,
            kept,
            forgotten,
            writes,
          };
        },
      ),
    );
  } finally {
    await remembered.context.close();
  }
  results.push({
    id: 'no-page-errors',
    pass:
      errors.length === 0 &&
      ending.errors.length === 0 &&
      remembered.errors.length === 0,
    errors: [...errors, ...ending.errors, ...remembered.errors],
    engine,
  });
  return results;
}

/**
 * The startup screen while a saved session restores (#304): at 375px and on
 * a desktop, light and dark, with the Pod's discovery held. It covers the
 * viewport without controls or overflow, keeps the content inert, measures
 * its contrast, adds its status after the delay and gives way to the app.
 * With SEMPODS_UI_SCREENSHOTS set to a directory, each state is saved there.
 */
async function startup({ browser, origin, engine }) {
  const results = [];
  const { context, page, errors } = await newPage(browser);
  const shots = process.env.SEMPODS_UI_SCREENSHOTS;
  let release = () => {};
  let held = Promise.resolve();
  await page.route('**/.well-known/oauth-protected-resource', async (route) => {
    await held;
    await route.continue();
  });
  try {
    await signIn(page, origin);
    const layer = page.locator('[data-sempods-startup]');
    for (const [width, height] of [
      [375, 812],
      [1280, 800],
    ])
      for (const scheme of ['light', 'dark']) {
        const id = `${width}-${scheme}`;
        held = new Promise((resolve) => (release = resolve));
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(origin + '/');
        await layer.waitFor();
        results.push(
          await attemptOn(errors, `screen-${id}`, async () => {
            const status = layer.getByRole('status');
            await status.filter({ hasText: 'Starting…' }).waitFor();
            await settle(page);
            if (shots)
              await page.screenshot({
                path: `${shots}/startup-${engine}-${id}.png`,
              });
            const measured = await page.evaluate(() => {
              const el = document.querySelector('[data-sempods-startup]');
              const box = el.getBoundingClientRect();
              const heading = el.querySelector('h1').getBoundingClientRect();
              return {
                covers:
                  box.left <= 0 &&
                  box.top <= 0 &&
                  box.right >= innerWidth &&
                  box.bottom >= innerHeight,
                centred:
                  Math.abs(heading.left + heading.width / 2 - innerWidth / 2) <=
                  2,
                overflow:
                  document.scrollingElement.scrollWidth > innerWidth ||
                  el.scrollWidth > el.clientWidth,
                controls: el.querySelectorAll(
                  'button, a, input, select, textarea, [tabindex]',
                ).length,
                inert: Boolean(
                  document.querySelector('main')?.closest('[inert]'),
                ),
                gate: Boolean(
                  document.querySelector('[data-sempods-ui="gate"]'),
                ),
                focusInside: el.contains(document.activeElement),
              };
            });
            await page.addScriptTag({ content: contrastScript });
            const failing = await layer.evaluate((el) =>
              window.uiContrast(el).filter((r) => !r.pass),
            );
            return {
              pass:
                measured.covers &&
                measured.centred &&
                !measured.overflow &&
                measured.controls === 0 &&
                measured.inert &&
                !measured.gate &&
                !measured.focusInside &&
                failing.length === 0,
              measured,
              failing,
            };
          }),
        );
        results.push(
          await attemptOn(errors, `ends-${id}`, async () => {
            release();
            await loaded(page);
            await layer.waitFor({ state: 'detached' });
            const inert = await page.evaluate(() =>
              Boolean(document.querySelector('main')?.closest('[inert]')),
            );
            if (shots)
              await page.screenshot({
                path: `${shots}/started-${engine}-${id}.png`,
              });
            return { pass: !inert, inert };
          }),
        );
      }
    // An app that loads its theme while startup is pending (#315 review): a
    // `:root` token that changes is followed by the startup screen.
    held = new Promise((resolve) => (release = resolve));
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(origin + '/');
    await layer.waitFor();
    results.push(
      await attemptOn(errors, 'follows-root-theme', async () => {
        const background = () =>
          layer.evaluate((el) => getComputedStyle(el).backgroundColor);
        await page.evaluate(() =>
          document.documentElement.style.setProperty(
            '--sempods-bg',
            'rgb(1, 2, 3)',
          ),
        );
        const before = await background();
        await page.evaluate(() =>
          document.documentElement.style.setProperty(
            '--sempods-bg',
            'rgb(4, 5, 6)',
          ),
        );
        const after = await background();
        const still = await layer.count();
        return {
          pass:
            before === 'rgb(1, 2, 3)' &&
            after === 'rgb(4, 5, 6)' &&
            still === 1,
          before,
          after,
        };
      }),
    );
    release();
    await loaded(page);
  } finally {
    release();
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/**
 * A multi-Pod app's sources panel on `?screen=add-pod` (#329): the SDK's
 * PodChooser adds another Pod while signed in, with the sign-in's field,
 * keyboard and labels, in the app's own nonmodal panel.
 */
async function addPod({ browser, origin, engine }) {
  const results = [];
  const { context, page, errors } = await newPage(browser);
  const shots = process.env.SEMPODS_UI_SCREENSHOTS;
  const panel = page.getByRole('region', { name: 'Sources' });
  const group = page.getByRole('group', { name: 'Connect another Pod' });
  const field = group.getByRole('combobox', { name: 'Pod address' });
  const primary = group.locator('.sp-access-primary');
  const pods = page.getByRole('list', { name: 'Connected Pods' });
  const closed = () => page.getByTestId('panel-closed').textContent();
  try {
    await signIn(page, origin, '/?screen=add-pod', { choose: false });
    await field.waitFor();
    for (const [width, height] of [
      [375, 812],
      [1280, 800],
    ])
      for (const scheme of ['light', 'dark']) {
        const id = `${width}-${scheme}`;
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: scheme });
        await settle(page);
        results.push(
          await attemptOn(errors, `in-panel-${id}`, async () => {
            if (shots)
              await page.screenshot({
                path: `${shots}/add-pod-${engine}-${id}.png`,
              });
            const measured = await group.evaluate((el) => {
              const style = getComputedStyle(el);
              const box = el.getBoundingClientRect();
              const parent = getComputedStyle(el.parentElement);
              const host =
                el.parentElement.clientWidth -
                parseFloat(parent.paddingLeft) -
                parseFloat(parent.paddingRight);
              return {
                padding: style.padding,
                align: style.textAlign,
                background: style.backgroundColor,
                fills: Math.abs(box.width - host) <= 1,
                host,
                width: box.width,
                overflow:
                  document.scrollingElement.scrollWidth > innerWidth ||
                  el.scrollWidth > el.clientWidth,
              };
            });
            await page.addScriptTag({ content: contrastScript });
            const failing = await group.evaluate((el) =>
              window.uiContrast(el).filter((r) => !r.pass),
            );
            return {
              pass:
                (await field.inputValue()) === 'https://sempods.org/' &&
                (await primary.textContent()) === 'Sign in' &&
                (await primary.isDisabled()) &&
                measured.padding === '0px' &&
                measured.align === 'start' &&
                measured.background === 'rgba(0, 0, 0, 0)' &&
                measured.fills &&
                !measured.overflow &&
                failing.length === 0,
              measured,
              failing,
            };
          }),
        );
      }
    await page.setViewportSize({ width: 375, height: 812 });
    await page.emulateMedia({ colorScheme: 'light' });
    results.push(
      await attemptOn(errors, 'escape-closes-only-the-list', async () => {
        await field.focus();
        await page.keyboard.press('ArrowDown');
        await group.getByRole('option').first().waitFor();
        const expanded = await field.getAttribute('aria-expanded');
        const options = await group.getByRole('option').count();
        await page.keyboard.press('Escape');
        await settle(page);
        const after = await field.getAttribute('aria-expanded');
        return {
          pass:
            expanded === 'true' &&
            options === 1 &&
            after === 'false' &&
            (await closed()) === '0' &&
            (await panel.isVisible()) &&
            (await field.evaluate((el) => el === document.activeElement)),
          expanded,
          options,
          after,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'matches-a-connected-pod', async () => {
        await field.fill(origin + '/alice/');
        const label = await primary.textContent();
        const count = await pods.getByRole('listitem').count();
        return {
          pass: label === 'Change access …' && count === 1,
          label,
          count,
        };
      }),
    );
    results.push(
      await attemptOn(
        errors,
        'signs-in-to-another-pod-by-keyboard',
        async () => {
          await field.focus();
          await field.press('ControlOrMeta+a');
          await page.keyboard.type(origin + '/bob');
          await page.keyboard.press('Enter');
          await pods
            .locator('li[data-session="active"]')
            .nth(1)
            .waitFor({ timeout: 15000 });
          const listed = (
            await pods.getByRole('listitem').allTextContents()
          ).sort();
          await field.waitFor();
          return {
            pass:
              listed.length === 2 &&
              listed[0] === origin + '/alice' &&
              listed[1] === origin + '/bob' &&
              (await field.inputValue()) === 'https://sempods.org/',
            listed,
          };
        },
      ),
    );
  } finally {
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * The kit's Checkbox (#337) on `?screen=checkbox`: a 44px target around its
 * 20px box, Space and a press tick it, a solid focus outline for the
 * keyboard (also with forced colors),
 * a disabled box stays as it is, and its check mark does not rest on colour;
 * then the same box inside a plain SDK editor (#441).
 */
async function checkbox({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser);
  const box = (name) => page.getByRole('checkbox', { name, exact: true });
  const checked = (name) => box(name).isChecked();
  const results = [];
  try {
    await page.goto(origin + '/?screen=checkbox');
    await box('Done: Buy milk').waitFor({ state: 'attached' });
    results.push(
      await attempt('target-44-around-the-box', async () => {
        const hits = await page.evaluate(() => {
          const el = document.querySelector('[data-slot="checkbox"]');
          const r = el.getBoundingClientRect();
          const cx = r.x + r.width / 2;
          const cy = r.y + r.height / 2;
          const at = (x, y) => el.contains(document.elementFromPoint(x, y));
          return {
            box: [r.width, r.height],
            edges: [
              at(cx - 21, cy),
              at(cx + 21, cy),
              at(cx, cy - 21),
              at(cx, cy + 21),
            ],
          };
        });
        return {
          pass:
            hits.box[0] === 20 &&
            hits.box[1] === 20 &&
            hits.edges.every(Boolean),
          ...hits,
        };
      }),
    );
    results.push(
      await attempt('press-at-the-edge-ticks', async () => {
        const r = await page
          .locator('[data-slot="checkbox"]')
          .first()
          .boundingBox();
        await page.mouse.click(r.x + r.width / 2 + 20, r.y + r.height / 2);
        const after = await checked('Done: Buy milk');
        return { pass: after === true, after };
      }),
    );
    results.push(
      await attempt('space-ticks-with-a-focus-outline', async () => {
        // Keyboard from the top of the page: the first two boxes.
        await page.locator('body').click({ position: { x: 1, y: 700 } });
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        const focused = await page.evaluate(() =>
          document.activeElement?.getAttribute('aria-label'),
        );
        // The visible box draws a solid outline, in ordinary and in forced
        // colors, where the ring's box shadow is dropped (#348 review).
        const outline = {};
        for (const forcedColors of ['none', 'active']) {
          await page.emulateMedia({ forcedColors });
          outline[forcedColors] = await page.evaluate(() => {
            const el = document.activeElement?.closest(
              '[data-slot="checkbox"]',
            );
            const style = el ? getComputedStyle(el) : null;
            return style
              ? `${style.outlineStyle} ${style.outlineWidth}`
              : 'no box';
          });
        }
        await page.emulateMedia({ forcedColors: null });
        const before = await checked('Done: Buy bread');
        await page.keyboard.press('Space');
        const after = await checked('Done: Buy bread');
        return {
          pass:
            focused === 'Done: Buy bread' &&
            outline.none === 'solid 2px' &&
            outline.active === 'solid 2px' &&
            before === true &&
            after === false,
          focused,
          outline,
          before,
          after,
        };
      }),
    );
    results.push(
      await attempt('disabled-stays', async () => {
        await page
          .locator('[data-slot="checkbox"]')
          .nth(2)
          .click({ force: true });
        const after = await checked('Done: Locked');
        return { pass: after === true, after };
      }),
    );
    results.push(
      await attempt('check-mark-and-visible-label', async () => {
        await page.locator('[data-slot="checkbox"]').last().click();
        const state = await page.evaluate(() => {
          const boxes = [
            ...document.querySelectorAll('[data-slot="checkbox"]'),
          ];
          return boxes.map((el) => ({
            selected: el.hasAttribute('data-selected'),
            mark: Boolean(el.querySelector('svg')),
          }));
        });
        const remember = await checked('Remember this device');
        return {
          pass:
            remember &&
            state.every((s) => s.selected === s.mark) &&
            state.some((s) => s.mark),
          remember,
          state,
        };
      }),
    );
  } finally {
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  results.push(...(await checkboxInEditor({ browser, origin, engine })));
  return results;
}

/**
 * The kit's Checkbox inside a plain SDK editor (#441) on
 * `?screen=checkbox&part=editor` at 320px: the same 20px box, 44px target
 * and room for the title and the row's action as in a creation form without
 * an editor; a press at the target's edge and Space after keyboard focus,
 * with its solid outline, tick it, while a native checkbox's label in the
 * editor keeps the SDK's 44px target.
 */
async function checkboxInEditor({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser, {
    viewport: { width: 320, height: 800 },
  });
  const title = 'Call the plumber about the kitchen tap';
  const row = (id) => page.getByTestId(id);
  const box = (id) =>
    row(id).getByRole('checkbox', { name: `Done: ${title}`, exact: true });
  const results = [];
  try {
    await signIn(page, origin, '/?screen=checkbox&part=editor', {
      choose: false,
    });
    await chooser(page).selectOption({ label: 'work' });
    await box('editing').waitFor({ state: 'attached', timeout: 15000 });
    await settle(page);
    results.push(
      await attemptOn(errors, 'editor-keeps-the-box-and-target', async () => {
        const measure = (id) =>
          row(id).evaluate((el) => {
            const label = el.querySelector('[data-slot="checkbox"]');
            const r = label.getBoundingClientRect();
            const cx = r.x + r.width / 2;
            const cy = r.y + r.height / 2;
            const at = (x, y) =>
              label.contains(document.elementFromPoint(x, y));
            const action = el.querySelector('button').getBoundingClientRect();
            return {
              inEditor: Boolean(label.closest('[data-sempods-ui="editor"]')),
              box: [r.width, r.height],
              edges: [
                at(cx - 21, cy),
                at(cx + 21, cy),
                at(cx, cy - 21),
                at(cx, cy + 21),
              ],
              title: el.querySelector(':scope > span').getBoundingClientRect()
                .width,
              row: el.getBoundingClientRect().height,
              actionInRow: action.right <= el.getBoundingClientRect().right,
            };
          });
        const creation = await measure('creation');
        const editing = await measure('editing');
        const native = await page.getByTestId('native').evaluate((el) => {
          const r = el.getBoundingClientRect();
          return [r.width >= 44, r.height >= 44];
        });
        return {
          pass:
            !creation.inEditor &&
            editing.inEditor &&
            [creation, editing].every(
              (m) =>
                m.box[0] === 20 &&
                m.box[1] === 20 &&
                m.edges.every(Boolean) &&
                m.actionInRow,
            ) &&
            editing.title === creation.title &&
            editing.row === creation.row &&
            native.every(Boolean),
          creation,
          editing,
          native,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'editor-box-ticks-by-press-and-key', async () => {
        const before = await box('editing').isChecked();
        const r = await row('editing')
          .locator('[data-slot="checkbox"]')
          .boundingBox();
        await page.mouse.click(r.x + r.width / 2 + 20, r.y + r.height / 2);
        const pressed = await box('editing').isChecked();
        // Back from the row's action to the box by keyboard.
        await row('editing').getByRole('button', { name: 'Plan' }).focus();
        await page.keyboard.press(`Shift+${tabKey(engine)}`);
        const focused = await page.evaluate(() =>
          document.activeElement?.getAttribute('aria-label'),
        );
        const outline = await row('editing')
          .locator('[data-slot="checkbox"]')
          .evaluate((el) => {
            const s = getComputedStyle(el);
            return `${s.outlineStyle} ${s.outlineWidth}`;
          });
        await page.keyboard.press('Space');
        const keyed = await box('editing').isChecked();
        return {
          pass:
            pressed === !before &&
            focused === `Done: ${title}` &&
            outline === 'solid 2px' &&
            keyed === before,
          before,
          pressed,
          focused,
          outline,
          keyed,
        };
      }),
    );
  } finally {
    results.push({
      id: 'editor-no-page-errors',
      pass: errors.length === 0,
      errors,
    });
    await context.close();
  }
  return results;
}

/**
 * The README's views as links on `?screen=tabs` (#342, #343): `nav.link`
 * marks the link to the shown view with `aria-current="page"` through clicks,
 * Back and a task's screen over a view, which marks neither view. The current
 * ghost link has the same text colour as the other one, a surface of its own
 * and an underline, rest and hovered, apart from the other link hovered,
 * under both palettes, all six action variants and both schemes.
 */
async function viewTabs({ browser, origin }) {
  const { context, page, errors } = await newPage(browser, {
    reducedMotion: 'reduce',
  });
  const link = (name) => page.getByRole('link', { name, exact: true });
  const marked = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('a[aria-current]')].map(
        (el) => `${el.textContent} ${el.getAttribute('aria-current')}`,
      ),
    );
  const at = (path) => page.waitForURL((url) => url.pathname === path);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const results = [];
  try {
    await page.goto(origin + '/?screen=tabs');
    await link('Zen').waitFor();
    results.push(
      await attemptOn(errors, 'current-follows-the-shown-view', async () => {
        const start = await marked();
        await link('List').click();
        await at('/list');
        const list = await marked();
        await page.goBack();
        await at('/');
        const back = await marked();
        return {
          pass:
            same(start, ['Zen page']) &&
            same(list, ['List page']) &&
            same(back, ['Zen page']),
          start,
          list,
          back,
        };
      }),
    );
    results.push(
      await attemptOn(
        errors,
        'a-screen-over-a-view-marks-neither',
        async () => {
          await link('Open a task').click();
          await page.locator('#tabs-place', { hasText: 'task' }).waitFor();
          const over = await marked();
          await page.goBack();
          await at('/');
          const back = await marked();
          return {
            pass: same(over, ['Open a task page']) && same(back, ['Zen page']),
            over,
            back,
          };
        },
      ),
    );
    // The look of both links, rest and hovered, as the browser paints it.
    const look = () =>
      page.evaluate(() => {
        const of = (name) => {
          const el = [...document.querySelectorAll('nav a')].find(
            (a) => a.textContent === name,
          );
          const s = getComputedStyle(el);
          return {
            color: s.color,
            background: s.backgroundColor,
            underline: s.textDecorationLine.includes('underline'),
            text: window.uiContrast(el).filter((m) => m.kind === 'text'),
          };
        };
        return { zen: of('Zen'), list: of('List') };
      });
    await context.addInitScript(contrastScript);
    for (const theme of ['default', 'fresh'])
      for (const actions of ['solid', 'inverted'])
        for (const secondary of ['tonal', 'outline', 'text'])
          for (const scheme of ['light', 'dark'])
            results.push(
              await attemptOn(
                errors,
                `current-link-chosen ${theme}/${actions}/${secondary} ${scheme}`,
                async () => {
                  await page.emulateMedia({ colorScheme: scheme });
                  await page.goto(
                    origin +
                      `/?screen=tabs&theme=${theme}&actions=${actions}&secondary=${secondary}`,
                  );
                  await link('Zen').waitFor();
                  await page.mouse.move(1, 1);
                  await settle(page);
                  const rest = await look();
                  await link('List').hover();
                  await settle(page);
                  const otherHovered = (await look()).list;
                  await link('Zen').hover();
                  await settle(page);
                  const currentHovered = (await look()).zen;
                  const { zen, list } = rest;
                  const texts = [zen, currentHovered].flatMap((l) => l.text);
                  return {
                    pass:
                      zen.color === list.color &&
                      zen.underline &&
                      !list.underline &&
                      !otherHovered.underline &&
                      zen.background !== list.background &&
                      currentHovered.underline &&
                      currentHovered.background === zen.background &&
                      texts.length === 2 &&
                      texts.every((m) => m.pass),
                    rest,
                    otherHovered,
                    currentHovered,
                  };
                },
              ),
            );
  } finally {
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * The app's value on a history entry on `?screen=entries` (#444): one task's
 * address in two editions as two entries. A direct entry has no value, a
 * reload and a return from another document keep the shown entry's, Back and
 * Forward between the two identical addresses show each entry's, and a
 * replace at the same address changes the value in place.
 */
async function entryState({ browser, origin }) {
  const { context, page, errors } = await newPage(browser);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const read = () =>
    page.evaluate(() => ({
      path: location.pathname,
      place: document.querySelector('#entries-place')?.textContent,
      state: document.querySelector('#entries-state')?.textContent,
      length: history.length,
    }));
  /**
   * Waits until the page shows `place` with `state`; `ok` says whether it
   * did in time.
   */
  const showing = async (place, state) => {
    const ok = await until(page, async () => {
      const now = await read();
      return now.place === place && now.state === state;
    });
    return { ...(await read()), ok };
  };
  const results = [];
  try {
    await page.goto(origin + '/?screen=entries');
    await button('Edition 1').waitFor();
    let start;
    /** The task's one address. */
    let task;
    results.push(
      await attemptOn(errors, 'direct-entry-has-no-value', async () => {
        start = await showing('zen', 'null');
        return { pass: start.ok, start };
      }),
    );
    results.push(
      await attemptOn(errors, 'two-editions-two-entries', async () => {
        await button('Edition 1').click();
        const first = await showing('task', '{"edition":1}');
        task = first.path;
        await button('Edition 2').click();
        const second = await showing('task', '{"edition":2}');
        return {
          pass:
            first.ok &&
            second.ok &&
            first.path.startsWith('/tasks/') &&
            second.path === first.path &&
            second.length === start.length + 2,
          first,
          second,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'reload-keeps-the-value', async () => {
        await page.reload();
        const reloaded = await showing('task', '{"edition":2}');
        return { pass: reloaded.ok && reloaded.path === task, reloaded };
      }),
    );
    results.push(
      await attemptOn(errors, 'back-forward-same-address', async () => {
        await page.goBack();
        const back = await showing('task', '{"edition":1}');
        await page.goForward();
        const forward = await showing('task', '{"edition":2}');
        await page.goBack();
        await page.goBack();
        const zen = await showing('zen', 'null');
        await page.goForward();
        const again = await showing('task', '{"edition":1}');
        return {
          pass:
            [back, forward, zen, again].every((at) => at.ok) &&
            back.path === task &&
            forward.path === task &&
            zen.path === '/' &&
            again.path === task,
          back,
          forward,
          zen,
          again,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'replace-at-same-address', async () => {
        const before = await read();
        await button('Edition 3 in place').click();
        const replaced = await showing('task', '{"edition":3}');
        await page.goForward();
        const next = await showing('task', '{"edition":2}');
        await page.goBack();
        const kept = await showing('task', '{"edition":3}');
        return {
          pass:
            [replaced, next, kept].every((at) => at.ok) &&
            replaced.path === task &&
            replaced.length === before.length,
          replaced,
          next,
          kept,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'return-from-another-document', async () => {
        // Possibly from the back/forward cache: no reload, no popstate. The
        // other document is this screen again, at the list's address.
        await page.goto(origin + '/list');
        const list = await showing('list', 'null');
        await page.goBack();
        const back = await showing('task', '{"edition":3}');
        return {
          pass: list.ok && back.ok && back.path === task,
          list,
          back,
        };
      }),
    );
  } finally {
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * The README's views on one baseline on `?screen=strip` (#384). A tap on a
 * touch screen switches to List and back, a pointer click and leaving keep
 * the bar on the current link, and in forced colors Tab and Enter switch with
 * a focus outline apart from the bar. Throughout, both links rest and stay
 * chosen without a surface or a text underline, the labels cannot be
 * selected and draw no tap highlight, and only the current link has a bar on
 * the row's baseline, which forced colors keep; Filter, reached by Tab, has
 * its own outline. At 320 and 375px with long counts, at a root font size of
 * 100% and 125%, the strip and its trailing Filter action stay inside the
 * screen, every count on one line, with targets of 2.75rem. WebKit matches forced colors without forcing the
 * colours, so there the check shows the keyboard path only.
 */
async function viewStrip({ browser, origin, engine }) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const clear = (color) =>
    !color || /^(rgba\(\d+, \d+, \d+, 0\)|transparent)$/.test(color);
  /** The strip as the browser draws it. */
  const read = (page) =>
    page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Views"]');
      const row = nav.parentElement;
      const rowBox = row.getBoundingClientRect();
      const rowStyle = getComputedStyle(row);
      const rem = parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      const links = [...nav.querySelectorAll('a')].map((a) => {
        const s = getComputedStyle(a);
        const after = getComputedStyle(a, '::after');
        const box = a.getBoundingClientRect();
        const parts = [...a.children].map((part) => {
          const range = document.createRange();
          range.selectNodeContents(part);
          return {
            text: part.textContent,
            box: part.getBoundingClientRect().toJSON(),
            lines: new Set(
              [...range.getClientRects()].map((r) => Math.round(r.top)),
            ).size,
          };
        });
        return {
          name: a.textContent,
          current: a.getAttribute('aria-current'),
          focused: a === document.activeElement,
          anchored: s.position === 'relative',
          color: s.color,
          background: s.backgroundColor,
          underline: s.textDecorationLine.includes('underline'),
          outline:
            s.outlineStyle === 'none' || s.outlineWidth === '0px'
              ? null
              : { width: parseFloat(s.outlineWidth), color: s.outlineColor },
          select: s.userSelect || s.webkitUserSelect,
          tap: s.webkitTapHighlightColor ?? null,
          // A border on a pseudo-element without content draws nothing.
          bar:
            after.content === 'none' ||
            after.content === 'normal' ||
            after.borderBottomStyle === 'none' ||
            after.borderBottomWidth === '0px'
              ? null
              : {
                  width: parseFloat(after.borderBottomWidth),
                  color: after.borderBottomColor,
                  edge:
                    after.position === 'absolute' &&
                    after.left === '0px' &&
                    after.right === '0px' &&
                    after.bottom === '-1px',
                },
          box: box.toJSON(),
          parts,
        };
      });
      const button = document.querySelector('[aria-label="Filter"]');
      const buttonStyle = getComputedStyle(button);
      const action = {
        ...button.getBoundingClientRect().toJSON(),
        focused: button === document.activeElement,
        outline:
          buttonStyle.outlineStyle === 'none' ||
          buttonStyle.outlineWidth === '0px'
            ? null
            : parseFloat(buttonStyle.outlineWidth),
      };
      return {
        place: document.querySelector('#strip-place').textContent,
        filtered: document.querySelector('#strip-filtered').textContent,
        actionInNav: Boolean(nav.querySelector('[aria-label="Filter"]')),
        selection: window.getSelection()?.toString() ?? '',
        forced: window.matchMedia('(forced-colors: active)').matches,
        page: getComputedStyle(document.body).backgroundColor,
        rem,
        width: innerWidth,
        overflow: document.documentElement.scrollWidth > innerWidth,
        baseline: {
          width: parseFloat(rowStyle.borderBottomWidth),
          style: rowStyle.borderBottomStyle,
          bottom: rowBox.bottom,
        },
        nav: nav.getBoundingClientRect().toJSON(),
        action,
        links,
      };
    });
  /**
   * Only `current` is marked and has a bar on the baseline, which `page`
   * shows apart from the page; no link has a surface or a text underline,
   * a selectable label or a tap highlight.
   */
  const drawn = (state, current) =>
    state.links.length === 2 &&
    state.baseline.style === 'solid' &&
    state.baseline.width >= 1 &&
    state.links.every(
      (l) =>
        (l.current === 'page') === l.name.startsWith(current) &&
        Boolean(l.bar) === (l.current === 'page') &&
        (!l.bar ||
          (l.bar.edge &&
            l.anchored &&
            l.bar.width >= 3 &&
            !clear(l.bar.color) &&
            l.bar.color !== state.page)) &&
        Math.abs(
          l.box.bottom - (state.baseline.bottom - state.baseline.width),
        ) <= 0.5 &&
        clear(l.background) &&
        !l.underline &&
        l.select === 'none' &&
        (l.tap === null || clear(l.tap)),
    ) &&
    state.selection === '';
  const results = [];

  // A tap on a touch screen, from Zen to List and back.
  {
    const { context, page, errors } = await newPage(browser, {
      viewport: { width: 375, height: 812 },
      hasTouch: true,
      reducedMotion: 'reduce',
    });
    try {
      results.push(
        await attemptOn(errors, 'strip-touch-switch', async () => {
          await page.goto(origin + '/?screen=strip');
          const link = (name) =>
            page.getByRole('link', { name: new RegExp(`^${name} \\d`) });
          await link('Zen').waitFor();
          const start = await read(page);
          await link('List').tap();
          await page.waitForURL((url) => url.pathname === '/list');
          await settle(page);
          const list = await read(page);
          await link('Zen').tap();
          await page.waitForURL((url) => url.pathname === '/');
          await settle(page);
          const zen = await read(page);
          // The accessible names keep the space between label and count.
          const names = await page
            .getByRole('navigation', { name: 'Views' })
            .getByRole('link')
            .count();
          const named = await Promise.all(
            ['Zen 3', 'List 12'].map((name) =>
              page.getByRole('link', { name, exact: true }).count(),
            ),
          );
          return {
            pass:
              names === 2 &&
              same(named, [1, 1]) &&
              // No hover colour stays on List after the tap back to Zen.
              same(
                zen.links.map((l) => l.color),
                start.links.map((l) => l.color),
              ) &&
              drawn(start, 'Zen') &&
              list.place === 'list' &&
              drawn(list, 'List') &&
              zen.place === 'zen' &&
              drawn(zen, 'Zen'),
            named,
            start,
            list,
            zen,
          };
        }),
      );
    } finally {
      results.push({
        id: 'strip-touch-no-page-errors',
        pass: errors.length === 0,
        errors,
      });
      await context.close();
    }
  }

  const { context, page, errors } = await newPage(browser, {
    reducedMotion: 'reduce',
  });
  const link = (name) =>
    page.getByRole('link', { name: new RegExp(`^${name} \\d`) });
  const filter = page.getByRole('button', { name: 'Filter', exact: true });
  try {
    // A pointer: hovering List, clicking it and leaving; then Filter.
    for (const scheme of ['light', 'dark'])
      results.push(
        await attemptOn(errors, `strip-pointer-switch ${scheme}`, async () => {
          await page.emulateMedia({ colorScheme: scheme });
          await page.goto(origin + '/?screen=strip');
          await link('Zen').waitFor();
          await page.mouse.move(1, 1);
          await settle(page);
          const rest = await read(page);
          await link('List').hover();
          await settle(page);
          const hovered = await read(page);
          await link('List').click();
          await page.waitForURL((url) => url.pathname === '/list');
          await settle(page);
          const pressed = await read(page);
          await page.mouse.move(1, 1);
          await settle(page);
          const left = await read(page);
          await filter.click();
          await page.locator('#strip-filtered', { hasText: '1' }).waitFor();
          const filtered = await read(page);
          const [zen, list] = rest.links;
          return {
            pass:
              drawn(rest, 'Zen') &&
              // Hovering a link lightens its text, without a bar.
              drawn(hovered, 'Zen') &&
              hovered.links[1].color === zen.color &&
              list.color !== zen.color &&
              pressed.place === 'list' &&
              drawn(pressed, 'List') &&
              drawn(left, 'List') &&
              // A pointer leaves no focus outline on the links.
              [rest, hovered, pressed, left].every((state) =>
                state.links.every((l) => !l.outline),
              ) &&
              filtered.filtered === '1' &&
              filtered.place === 'list' &&
              !filtered.actionInNav &&
              drawn(filtered, 'List'),
            rest,
            hovered,
            pressed,
            left,
            filtered,
          };
        }),
      );
    // The keyboard in forced colors: Tab to each link, Enter on List, Tab to
    // Filter, back with Shift+Tab and Enter on Zen.
    results.push(
      await attemptOn(errors, 'strip-keyboard-forced-colors', async () => {
        const tab = tabKey(engine);
        const back = tab.replace('Tab', 'Shift+Tab');
        await page.emulateMedia({
          colorScheme: 'light',
          forcedColors: 'active',
        });
        await page.goto(origin + '/?screen=strip');
        await link('Zen').waitFor();
        const steps = {};
        await page.keyboard.press(tab);
        await settle(page);
        steps.zen = await read(page);
        await page.keyboard.press(tab);
        await settle(page);
        steps.list = await read(page);
        await page.keyboard.press('Enter');
        await page.waitForURL((url) => url.pathname === '/list');
        await settle(page);
        steps.listCurrent = await read(page);
        await page.keyboard.press(tab);
        await page.keyboard.press('Enter');
        await page.locator('#strip-filtered', { hasText: '1' }).waitFor();
        steps.filtered = await read(page);
        await page.keyboard.press(back);
        await page.keyboard.press(back);
        await settle(page);
        steps.zenAgain = await read(page);
        await page.keyboard.press('Enter');
        await page.waitForURL((url) => url.pathname === '/');
        await settle(page);
        steps.zenCurrent = await read(page);
        /** `focused` alone has a focus outline of 2px or more. */
        const ring = (state, focused) =>
          state.links.every(
            (l) =>
              l.focused === l.name.startsWith(focused) &&
              Boolean(l.outline) === l.focused &&
              (!l.outline || l.outline.width >= 2),
          );
        return {
          pass:
            Object.values(steps).every((s) => s.forced) &&
            drawn(steps.zen, 'Zen') &&
            ring(steps.zen, 'Zen') &&
            // The focus on List and the bar on Zen: two indicators apart.
            drawn(steps.list, 'Zen') &&
            ring(steps.list, 'List') &&
            steps.listCurrent.place === 'list' &&
            drawn(steps.listCurrent, 'List') &&
            ring(steps.listCurrent, 'List') &&
            steps.filtered.filtered === '1' &&
            steps.filtered.action.focused &&
            steps.filtered.action.outline >= 2 &&
            steps.filtered.links.every((l) => !l.focused && !l.outline) &&
            drawn(steps.zenAgain, 'List') &&
            ring(steps.zenAgain, 'Zen') &&
            steps.zenCurrent.place === 'zen' &&
            drawn(steps.zenCurrent, 'Zen') &&
            ring(steps.zenCurrent, 'Zen'),
          ...steps,
        };
      }),
    );
    await page.emulateMedia({ colorScheme: null, forcedColors: null });
    // Long counts on narrow screens, also with a larger root font size.
    for (const width of [320, 375])
      for (const font of ['100%', '125%'])
        results.push(
          await attemptOn(
            errors,
            `strip-long-counts ${width}px ${font}`,
            async () => {
              await page.setViewportSize({ width, height: 800 });
              await page.goto(origin + '/?screen=strip&counts=long');
              await link('Zen').waitFor();
              await page.evaluate((size) => {
                document.documentElement.style.fontSize = size;
              }, font);
              await settle(page);
              const state = await read(page);
              const target = 2.75 * state.rem - 0.5;
              const inside = (inner, outer) =>
                inner.left >= outer.left - 0.5 &&
                inner.right <= outer.right + 0.5 &&
                inner.top >= outer.top - 0.5 &&
                inner.bottom <= outer.bottom + 0.5;
              const screen = {
                left: 0,
                top: 0,
                right: state.width,
                bottom: 800,
              };
              const counts = state.links.map((l) => l.parts[1]?.text);
              return {
                pass:
                  !state.overflow &&
                  drawn(state, 'Zen') &&
                  same(counts, ['1,234,567', '1,234,567']) &&
                  state.links.every(
                    (l) =>
                      l.box.height >= target &&
                      inside(l.box, state.nav) &&
                      l.parts.length === 2 &&
                      l.parts.every((p) => inside(p.box, l.box)) &&
                      // A count never breaks inside the number.
                      l.parts[1].lines === 1,
                  ) &&
                  inside(state.nav, screen) &&
                  inside(state.action, screen) &&
                  state.action.left >= state.nav.right &&
                  state.action.width >= target &&
                  state.action.height >= target,
                state,
              };
            },
          ),
        );
  } finally {
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * A short confirmation with long German labels and a long unbroken list name
 * (#368), on `?screen=confirm`: the README's `ConfirmDialog` and, with
 * `&footer=pill`, the same parts holding `ActionButton` pills. At 1280, 375
 * and 320px (1280px at 400% browser zoom), light and dark: the dialog and
 * every text in it inside the screen and the dialog, its actions inside the
 * footer with room for their focus rings, 44px targets (56px pills), Cancel
 * before the answer in reading order (left of it, or above it once they
 * wrap), and side by side on the desktop for the README's buttons. By
 * keyboard, Tab reaches Cancel, then the answer, which Enter gives.
 */
async function confirmation({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser);
  const dialog = page.getByRole('dialog', {
    name: 'Gekaufte Artikel löschen?',
  });
  const results = [];
  try {
    for (const footer of ['button', 'pill']) {
      const address =
        origin + `/?screen=confirm${footer === 'pill' ? '&footer=pill' : ''}`;
      results.push(
        await attempt(`confirm-footer-inside-${footer}`, async () => {
          const cases = [];
          try {
            for (const width of [1280, 375, 320])
              for (const scheme of ['light', 'dark']) {
                await page.setViewportSize({ width, height: 800 });
                await page.emulateMedia({ colorScheme: scheme });
                await page.goto(address);
                await dialog.waitFor();
                await settle(page);
                const m = await page.evaluate(() => {
                  const content = document.querySelector(
                    '[data-slot=dialog-content]',
                  );
                  const frame = content.getBoundingClientRect();
                  const foot = content
                    .querySelector('[data-slot=dialog-footer]')
                    .getBoundingClientRect();
                  const within = (r, f, pad = 0) =>
                    r.left - pad >= f.left - 0.5 &&
                    r.right + pad <= f.right + 0.5 &&
                    r.top - pad >= f.top - 0.5 &&
                    r.bottom + pad <= f.bottom + 0.5;
                  // Each line of text inside the dialog, and a label inside
                  // its button.
                  const walker = document.createTreeWalker(
                    content,
                    4, // NodeFilter.SHOW_TEXT
                  );
                  const spilled = [];
                  for (let node; (node = walker.nextNode());) {
                    if (!node.textContent.trim()) continue;
                    const range = document.createRange();
                    range.selectNodeContents(node);
                    const owner =
                      node.parentElement.closest('button') ?? content;
                    const box = owner.getBoundingClientRect();
                    for (const line of range.getClientRects())
                      if (!within(line, box))
                        spilled.push(node.textContent.slice(0, 24));
                  }
                  const buttons = [
                    ...content.querySelectorAll(
                      '[data-slot=dialog-footer] > button',
                    ),
                  ].map((b) => ({
                    label: b.textContent,
                    pill: b.dataset.shape === 'pill',
                    rect: b.getBoundingClientRect().toJSON(),
                  }));
                  const [cancel, answer] = buttons.map((b) => b.rect);
                  const sideBySide =
                    Math.abs(cancel.top - answer.top) < 1 &&
                    cancel.right <= answer.left;
                  return {
                    labels: buttons.map((b) => b.label),
                    targets: buttons.map((b) => [
                      Math.round(b.rect.width),
                      Math.round(b.rect.height),
                    ]),
                    sized: buttons.every(
                      (b) =>
                        b.rect.width >= 44 &&
                        b.rect.height >= (b.pill ? 56 : 44),
                    ),
                    // React Aria's focus ring is 3px outside the button.
                    rings: buttons.every((b) => within(b.rect, foot, 3)),
                    footerInside: within(foot, frame),
                    dialogInside:
                      frame.left >= 16 - 0.5 &&
                      frame.right <= innerWidth - 16 + 0.5,
                    noSideScroll:
                      document.documentElement.scrollWidth <= innerWidth,
                    spilled,
                    sideBySide,
                    inOrder: sideBySide || cancel.bottom <= answer.top + 0.5,
                  };
                });
                cases.push({ width, scheme, ...m });
              }
          } finally {
            await page.emulateMedia({ colorScheme: null });
            await page.setViewportSize({ width: 1280, height: 800 });
          }
          return {
            pass:
              cases.length === 6 &&
              cases.every(
                (c) =>
                  c.labels.join('|') === 'Abbrechen|Gekaufte Artikel löschen' &&
                  c.sized &&
                  c.rings &&
                  c.footerInside &&
                  c.dialogInside &&
                  c.noSideScroll &&
                  c.spilled.length === 0 &&
                  c.inOrder &&
                  (footer === 'pill' || c.width !== 1280 || c.sideBySide),
              ),
            cases,
          };
        }),
      );
      results.push(
        await attempt(`confirm-keyboard-${footer}`, async () => {
          const tab = tabKey(engine);
          await page.goto(address);
          await dialog.waitFor();
          await settle(page);
          const focused = [];
          for (let i = 0; i < 2; i++) {
            await page.keyboard.press(tab);
            focused.push(
              await page.evaluate(() => document.activeElement?.textContent),
            );
          }
          await page.keyboard.press('Enter');
          const closed = await gone(dialog);
          const answer = await page
            .locator('output')
            .getAttribute('data-answer');
          return {
            pass:
              focused.join('|') === 'Abbrechen|Gekaufte Artikel löschen' &&
              closed &&
              answer === 'confirmed',
            focused,
            closed,
            answer,
          };
        }),
      );
    }
  } finally {
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * A menu action that asks first (#391): the README's confirmation opens while
 * the menu is still in its exit animation and is answered at once, by pointer
 * or by keyboard. The menu opened again by pointer right away, or by Enter
 * once the focus is back on its button, takes the focus, moves with the arrow
 * keys, closes with Escape and hands the focus back to its button; at 375px,
 * in both colour schemes. A menu closed without a dialog still plays its exit
 * animation. `menuDialogTouch` repeats the reopening on a touch screen.
 */
async function menuDialog({ browser, origin, engine }) {
  const tab = tabKey(engine);
  const { context, page, errors } = await newPage(browser, {
    viewport: { width: 375, height: 812 },
  });
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const confirm = page.getByRole('dialog', { name: 'Delete bought items?' });
  // Whether the menu that opened the confirmation is still leaving.
  const exiting = () =>
    page.evaluate(() =>
      Boolean(
        document.querySelector(
          '[data-slot=dropdown-menu-content][data-exiting]',
        ),
      ),
    );
  const results = [];
  try {
    for (const scheme of ['light', 'dark'])
      for (const how of ['pointer', 'keyboard-answer', 'keyboard']) {
        results.push(
          await attemptOn(errors, `menu-dialog-${how}-${scheme}`, async () => {
            await page.emulateMedia({ colorScheme: scheme });
            await page.goto(origin + '/?screen=menu-confirm');
            await menu.waitFor();
            await settle(page);
            // Ask and answer without waiting for the menu's exit.
            if (how === 'pointer') {
              await menu.click();
              await page
                .getByRole('menuitem', { name: 'Delete bought items' })
                .click();
              await confirm.getByRole('button', { name: 'Delete' }).click();
            } else {
              await menu.focus();
              await page.keyboard.press('Enter');
              await page
                .getByRole('menuitem', { name: 'Rename list' })
                .waitFor();
              await focusItem(page, 'Delete bought items');
              await page.keyboard.press('Enter');
              await confirm.waitFor();
              await page.keyboard.press(tab);
              await page.keyboard.press(tab);
              await page.keyboard.press('Enter');
            }
            let duringExit = await exiting();
            let returned = null;
            if (how === 'keyboard') {
              // The focus goes back to the button, where Enter opens again.
              returned = await focusUntil(page, /Menu/, focused);
              duringExit = await exiting();
              await page.keyboard.press('Enter');
            } else await menu.click();
            const answered = await page
              .locator('output')
              .getAttribute('data-done');
            const menuShown = await shown(
              page.getByRole('menuitem', { name: 'Rename list' }),
            );
            const reopened = await focusUntil(
              page,
              /^menuitem|^menu /,
              focused,
            );
            await page.keyboard.press('ArrowDown');
            await page.waitForTimeout(100);
            const first = await focused(page);
            await page.keyboard.press('ArrowDown');
            await page.waitForTimeout(100);
            const second = await focused(page);
            await page.keyboard.press('Escape');
            const closed = await gone(page.getByRole('menu'), 3000);
            const back = await focusUntil(page, /Menu/, focused);
            return {
              pass:
                answered === 'deleted' &&
                menuShown &&
                /^menuitem|^menu /.test(reopened) &&
                first !== second &&
                /^menuitem/.test(first) &&
                /^menuitem/.test(second) &&
                closed &&
                back === 'button "Menu"' &&
                (how !== 'keyboard' || returned === 'button "Menu"'),
              answered,
              duringExit,
              returned,
              menuShown,
              reopened,
              arrows: [first, second],
              closed,
              back,
            };
          }),
        );
      }
    // Ordinary dismissal keeps the menu's exit animation.
    results.push(
      await attemptOn(errors, 'menu-dialog-plain-exit', async () => {
        await page.emulateMedia({ colorScheme: null });
        await page.goto(origin + '/?screen=menu-confirm');
        await menu.click();
        await page.getByRole('menuitem', { name: 'Rename list' }).waitFor();
        await settle(page);
        const exits = [];
        for (const close of ['Escape', 'action']) {
          if (close === 'action') {
            await menu.click();
            await page.getByRole('menuitem', { name: 'Rename list' }).waitFor();
            await settle(page);
          }
          const popover = page.locator('[data-slot=dropdown-menu-content]');
          const animated = popover.evaluate(
            (el) =>
              new Promise((done) => {
                const seen = () =>
                  el.hasAttribute('data-exiting') &&
                  el.getAnimations().length > 0;
                if (seen()) return done(true);
                const observer = new MutationObserver(() => {
                  if (!seen()) return;
                  observer.disconnect();
                  done(true);
                });
                observer.observe(el, { attributes: true });
                setTimeout(() => done(false), 3000);
              }),
          );
          if (close === 'Escape') await page.keyboard.press('Escape');
          else
            await page.getByRole('menuitem', { name: 'Rename list' }).click();
          exits.push({ close, animated: await animated });
          await gone(page.getByRole('menu'));
        }
        return { pass: exits.every((e) => e.animated), exits };
      }),
    );
  } finally {
    await page.emulateMedia({ colorScheme: null });
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  results.push(...(await menuDialogTouch({ browser, origin, engine })));
  return results;
}

/**
 * Gives headless WebKit an iPhone's five touch points; it reports none. Only
 * with touch points does React Aria defer a popover's reveal. On a Mac host
 * React Aria also takes the page for an iPad.
 */
const iPhoneTouchPoints = (context) =>
  context.addInitScript(() =>
    Object.defineProperty(window.Navigator.prototype, 'maxTouchPoints', {
      get: () => 5,
      configurable: true,
    }),
  );

/**
 * Records in `document.body.dataset.raced` whether Escape came while the
 * popover with this `data-slot` was still hidden: until React Aria reveals
 * it, an inline opacity of 0 hides it. A popover that already leaves does
 * not count.
 */
const recordRace = (page, slot) =>
  page.evaluate(
    (slot) =>
      window.addEventListener(
        'keydown',
        (event) => {
          if (event.key !== 'Escape') return;
          const el = document.querySelector(
            `[data-slot=${slot}]:not([data-exiting])`,
          );
          document.body.dataset.raced = String(el?.style.opacity === '0');
        },
        true,
      ),
    slot,
  );

/**
 * Presses Escape from the page one frame after a new popover with this
 * `data-slot` is placed, a frame before React Aria reveals it on a device
 * with touch points. On loaded runners a key from Playwright missed those
 * two frames five times in a row (#452, #494). A popover already in the
 * page, such as one still leaving, does not count.
 */
const escapeInFrame = (page, slot) =>
  page.evaluate((slot) => {
    const selector = `[data-slot=${slot}]`;
    const earlier = new Set(document.querySelectorAll(selector));
    const press = () =>
      requestAnimationFrame(() => {
        const target = document.activeElement ?? document.body;
        for (const type of ['keydown', 'keyup'])
          target.dispatchEvent(
            new window.KeyboardEvent(type, {
              key: 'Escape',
              code: 'Escape',
              bubbles: true,
              cancelable: true,
            }),
          );
      });
    const observer = new MutationObserver(() => {
      const placed = [...document.querySelectorAll(selector)].some(
        (el) => !earlier.has(el),
      );
      if (!placed) return;
      observer.disconnect();
      press();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }, slot);

/**
 * On a touch screen (#426), a menu tapped open again after its dialog was
 * dismissed, or tapped open on its own, and closed with Escape at once: the
 * popover leaves and the focus returns to the menu's button, in both colour
 * schemes. In Chromium and WebKit Escape must come before React Aria
 * reveals the popover; there the old popover stayed with `data-exiting` and
 * kept the focus.
 */
async function menuDialogTouch({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser, {
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: engine !== 'firefox',
  });
  if (engine === 'webkit') await iPhoneTouchPoints(context);
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const slot = 'dropdown-menu-content';
  const popover = page.locator(`[data-slot=${slot}]`);
  // With touch points React Aria shows the popover two frames after placing
  // it and hides it until then with an inline opacity of 0. Firefox's touch
  // points are not emulated; there the case is an ordinary Escape.
  const mustRace = engine !== 'firefox';
  /** One run of the sequence; `raced` when Escape came before the reveal. */
  const run = async (scheme, how) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(origin + '/?screen=menu-confirm');
    await menu.waitFor();
    await settle(page);
    await recordRace(page, slot);
    if (how === 'after-dialog') {
      // Dismiss the dialog without waiting for the menu's exit.
      await menu.tap();
      await page.getByRole('menuitem', { name: 'Delete bought items' }).tap();
      await page
        .getByRole('dialog', { name: 'Delete bought items?' })
        .getByRole('button', { name: 'Cancel' })
        .tap();
    }
    await escapeInFrame(page, slot);
    await menu.tap();
    await page.waitForFunction(() => 'raced' in document.body.dataset);
    const raced =
      (await page.evaluate(() => document.body.dataset.raced)) === 'true';
    const closed = await gone(popover, 3000);
    const back = await focusUntil(page, /Menu/, focused);
    return { raced, closed, back };
  };
  const results = [];
  try {
    for (const scheme of ['light', 'dark'])
      for (const how of ['after-dialog', 'plain']) {
        results.push(
          await attemptOn(errors, `menu-touch-${how}-${scheme}`, async () => {
            // Should a run still pass without landing before the reveal, it
            // runs again, up to five times. A run that failed ends the
            // check.
            const ok = (o) => o.closed && o.back === 'button "Menu"';
            let outcome;
            let runs = 0;
            do {
              outcome = await run(scheme, how);
              runs++;
            } while (mustRace && !outcome.raced && ok(outcome) && runs < 5);
            return {
              pass: (outcome.raced || !mustRace) && ok(outcome),
              runs,
              ...outcome,
            };
          }),
        );
      }
  } finally {
    await page.emulateMedia({ colorScheme: null });
    results.push({
      id: 'menu-touch-no-page-errors',
      pass: errors.length === 0,
      errors,
    });
    await context.close();
  }
  return results;
}

/**
 * The kit's other popovers on a touch screen (#452), as `menuDialogTouch`
 * checks the menu's: a DateChooser (Popover), a Select and a SuggestField
 * (Combobox), each tapped open and closed with Escape at once, leave and
 * keep the focus on their trigger, in both colour schemes. In WebKit, and
 * in Chromium except for the SuggestField, Escape must come before React
 * Aria reveals the popover; there the old popovers stayed with
 * `data-exiting`. The SuggestField's list closes
 * as the on-screen keyboard opens; it stayed only in WebKit, where React
 * Aria reveals it while the list's new placement still transitions.
 */
async function popoverTouch({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser, {
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: engine !== 'firefox',
  });
  // For a text field React Aria waits until the on-screen keyboard opens; in
  // WebKit it shows the list as soon as the screen shrinks, while the list's
  // own transitions still run.
  if (engine === 'webkit') await iPhoneTouchPoints(context);
  const kinds = {
    popover: {
      slot: 'popover-content',
      trigger: page.getByRole('button', { name: /^Due:/ }),
      open: (trigger) => trigger.tap(),
      inFrame: true,
    },
    select: {
      slot: 'select-content',
      trigger: page.locator('[data-slot=select-trigger]'),
      open: (trigger) => trigger.tap(),
      inFrame: true,
    },
    combobox: {
      slot: 'combobox-content',
      trigger: page.getByRole('combobox', { name: 'Person' }),
      // Typed at once, while React Aria still waits for the on-screen
      // keyboard; then the keyboard opens: the screen loses 312px and React
      // Aria places the list again before it shows it. Escape comes from
      // Playwright right after.
      open: async (trigger) => {
        await trigger.tap();
        await page.keyboard.type('a');
        await page.getByRole('option', { name: 'Alice' }).waitFor();
        await page.setViewportSize({ width: 375, height: 500 });
      },
      inFrame: false,
    },
  };
  // With touch points React Aria shows a popover at least two frames after
  // placing it and hides it until then with an inline opacity of 0.
  // Firefox's touch points are not emulated; there the case is an ordinary
  // Escape. Chromium reports the keyboard 150ms after the screen shrinks,
  // when the list's transitions have ended; its SuggestField never stayed,
  // so the race is not required there.
  const mustRace = (kind) =>
    engine === 'webkit' || (engine === 'chromium' && kind !== 'combobox');
  /** One run; `raced` when Escape came before the reveal. */
  const run = async (scheme, kind) => {
    const { slot, trigger, open, inFrame } = kinds[kind];
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(origin + '/?screen=popovers');
    await trigger.waitFor();
    await settle(page);
    await recordRace(page, slot);
    if (inFrame) await escapeInFrame(page, slot);
    await open(trigger);
    if (inFrame)
      await page.waitForFunction(() => 'raced' in document.body.dataset);
    else await page.keyboard.press('Escape');
    const raced =
      (await page.evaluate(() => document.body.dataset.raced)) === 'true';
    const closed = await gone(page.locator(`[data-slot=${slot}]`), 3000);
    const back =
      (await focusUntil(page, /true/, () =>
        trigger.evaluate((el) => String(el === document.activeElement)),
      )) === 'true';
    return { raced, closed, back, focus: await focused(page) };
  };
  const results = [];
  try {
    for (const scheme of ['light', 'dark'])
      for (const kind of Object.keys(kinds)) {
        results.push(
          await attemptOn(errors, `${kind}-touch-${scheme}`, async () => {
            // Under load Escape can miss the reveal; a run that passed
            // without landing before it runs again, up to five times. A run
            // that failed ends the check.
            const ok = (o) => o.closed && o.back;
            let outcome;
            let runs = 0;
            do {
              outcome = await run(scheme, kind);
              runs++;
            } while (
              mustRace(kind) &&
              !outcome.raced &&
              ok(outcome) &&
              runs < 5
            );
            return {
              pass: (outcome.raced || !mustRace(kind)) && ok(outcome),
              runs,
              ...outcome,
            };
          }),
        );
      }
  } finally {
    await page.emulateMedia({ colorScheme: null });
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * The README's "Not today" action (`?screen=date-choice`, #400): a
 * DateChoice in a ScreenDialog, with today fixed at 19 November 2026 and a
 * stored day of 25 November. A preset selects and closes at once; a typed or
 * picked day waits for Apply; a day that does not exist or comes before the
 * minimum is marked and disables Apply; Escape keeps the stored day and
 * returns the focus; Tab stays in the dialog; on a phone every target is
 * 44px without horizontal overflow.
 */
async function dateChoice({ browser, origin, engine }) {
  const tab = tabKey(engine);
  const { context, page, errors } = await newPage(browser);
  const dialog = page.getByRole('dialog', { name: 'Not today' });
  const trigger = page.getByRole('button', { name: 'Not today', exact: true });
  const entry = dialog.getByRole('textbox', { name: 'Day (YYYY-MM-DD)' });
  const apply = dialog.getByRole('button', { name: 'Apply', exact: true });
  const stored = () =>
    page.locator('output[data-until]').getAttribute('data-until');
  /** Opens the action by keyboard, past useDialog's 500ms refocus. */
  const open = async (viewport = { width: 1280, height: 800 }) => {
    await page.setViewportSize(viewport);
    await page.goto(origin + '/?screen=date-choice');
    await trigger.focus();
    const opened = Date.now();
    await page.keyboard.press('Enter');
    await entry.waitFor();
    await settle(page);
    await page.waitForTimeout(Math.max(0, 600 - (Date.now() - opened)));
  };
  /** Closed, with the focus back on the action. */
  const closed = async () => {
    const away = await gone(dialog);
    const back = await focusUntil(page, /Not today/, focused);
    return { away, back, ok: away && back === 'button "Not today"' };
  };
  const results = [];
  try {
    for (const [name, viewport] of [
      ['phone', { width: 375, height: 667 }],
      ['desktop', { width: 1280, height: 800 }],
    ]) {
      results.push(
        await attemptOn(errors, `date-choice-preset-${name}`, async () => {
          await open(viewport);
          await dialog.getByRole('button', { name: 'Tomorrow' }).click();
          const after = await closed();
          const until = await stored();
          return {
            pass: after.ok && until === '2026-11-20',
            ...after,
            until,
          };
        }),
      );
      results.push(
        await attemptOn(errors, `date-choice-typed-${name}`, async () => {
          await open(viewport);
          await entry.fill('2026-12-24');
          await settle(page);
          const beforeApply = await stored();
          const invalid = await entry.getAttribute('aria-invalid');
          // The calendar follows the typed day to its month.
          const heading = await dialog.locator('h2').last().textContent();
          await apply.click();
          const after = await closed();
          const until = await stored();
          return {
            pass:
              beforeApply === '2026-11-25' &&
              invalid === null &&
              /December 2026/.test(heading ?? '') &&
              after.ok &&
              until === '2026-12-24',
            beforeApply,
            invalid,
            heading,
            ...after,
            until,
          };
        }),
      );
    }
    results.push(
      await attemptOn(errors, 'date-choice-invalid-and-min', async () => {
        await open();
        const marked = async () => ({
          invalid: await entry.getAttribute('aria-invalid'),
          applyDisabled: await apply.isDisabled(),
          message: await entry.evaluate((el) =>
            (el.getAttribute('aria-describedby') ?? '')
              .split(' ')
              .map((id) => document.getElementById(id)?.textContent ?? '')
              .join(' ')
              .trim(),
          ),
          value: await entry.inputValue(),
        });
        await entry.fill('2026-02-30');
        const impossible = await marked();
        await entry.fill('2026-11-19');
        const early = await marked();
        // Today is before the minimum: shown, but out of reach.
        const todayCell = await dialog
          .locator('[role=gridcell] [aria-label*="19 November 2026"]')
          .getAttribute('aria-disabled');
        const tomorrowCell = await dialog
          .locator('[role=gridcell] [aria-label*="20 November 2026"]')
          .getAttribute('aria-disabled');
        await page.keyboard.press('Escape');
        const after = await closed();
        const until = await stored();
        return {
          pass:
            impossible.invalid === 'true' &&
            impossible.applyDisabled &&
            /YYYY-MM-DD/.test(impossible.message) &&
            impossible.value === '2026-02-30' &&
            early.invalid === 'true' &&
            early.applyDisabled &&
            /^Choose .*20.* or later\.$/.test(early.message) &&
            early.value === '2026-11-19' &&
            todayCell === 'true' &&
            tomorrowCell === null &&
            after.ok &&
            until === '2026-11-25',
          impossible,
          early,
          todayCell,
          tomorrowCell,
          ...after,
          until,
        };
      }),
    );
    // A day picked by keyboard and then Escape: the stored day stays.
    results.push(
      await attemptOn(errors, 'date-choice-escape-keyboard', async () => {
        await open();
        let day = '';
        // The stored day by its date: on the real 25 November the calendar
        // names it "Today, …", and the shortened name loses the year.
        for (let i = 0; i < 10 && !/\b25 November\b/.test(day); i++) {
          await page.keyboard.press(tab);
          day = await focused(page);
        }
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('Enter');
        await settle(page);
        const picked = await entry.inputValue();
        const beforeEscape = await stored();
        // Tab moves around the dialog and stays in it.
        let inside = true;
        const stops = [];
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press(tab);
          // As in focus-trapped-in-dialog: the wrap can take a moment.
          await page.waitForTimeout(50);
          stops.push(await focused(page));
          inside &&= await dialog.evaluate((el) =>
            el.contains(document.activeElement),
          );
        }
        await page.keyboard.press('Escape');
        const after = await closed();
        const until = await stored();
        return {
          pass:
            /\b25 November\b/.test(day) &&
            picked === '2026-11-26' &&
            beforeEscape === '2026-11-25' &&
            inside &&
            after.ok &&
            until === '2026-11-25',
          day,
          picked,
          beforeEscape,
          inside,
          stops,
          ...after,
          until,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'date-choice-clear', async () => {
        await open();
        await dialog
          .getByRole('button', { name: 'Remove date', exact: true })
          .click();
        const after = await closed();
        const until = await stored();
        // Without a stored day there is nothing to remove or apply yet.
        await trigger.click();
        await entry.waitFor();
        const remove = await dialog
          .getByRole('button', { name: 'Remove date', exact: true })
          .count();
        const applyDisabled = await apply.isDisabled();
        const value = await entry.inputValue();
        await page.keyboard.press('Escape');
        await gone(dialog);
        return {
          pass:
            after.ok &&
            until === 'none' &&
            remove === 0 &&
            applyDisabled &&
            value === '',
          ...after,
          until,
          remove,
          applyDisabled,
          value,
        };
      }),
    );
    // Enter in a typed day submits no form around the choice and applies
    // nothing; Apply does.
    results.push(
      await attemptOn(errors, 'date-choice-enter-in-form', async () => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.goto(origin + '/?screen=date-choice');
        const choice = page.getByRole('group', { name: 'Start' });
        const typed = choice.getByRole('textbox', { name: 'Day (YYYY-MM-DD)' });
        const out = page.locator('output[data-start]');
        await typed.fill('2026-12-24');
        await typed.press('Enter');
        await page.waitForTimeout(100);
        const afterEnter = {
          start: await out.getAttribute('data-start'),
          submitted: await out.getAttribute('data-submitted'),
          value: await typed.inputValue(),
        };
        await choice
          .getByRole('button', { name: 'Apply', exact: true })
          .click();
        const afterApply = {
          start: await out.getAttribute('data-start'),
          submitted: await out.getAttribute('data-submitted'),
        };
        return {
          pass:
            afterEnter.start === '2026-11-25' &&
            afterEnter.submitted === '0' &&
            afterEnter.value === '2026-12-24' &&
            afterApply.start === '2026-12-24' &&
            afterApply.submitted === '0',
          afterEnter,
          afterApply,
        };
      }),
    );
    for (const [width, height] of [
      [375, 667],
      [360, 640],
    ])
      results.push(
        await attemptOn(
          errors,
          `date-choice-targets-${width}x${height}`,
          async () => {
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await open({ width, height });
            const boxes = await dialog.evaluate((el) => {
              const min = (list) =>
                Math.min(
                  ...list
                    .map((e) => e.getBoundingClientRect())
                    .filter((r) => r.width > 0)
                    .map((r) => Math.min(r.width, r.height)),
                );
              const scroller = el.querySelector('.overflow-y-auto') ?? el;
              return {
                buttons: min([...el.querySelectorAll('button')]),
                days: min([...el.querySelectorAll('[role=gridcell] > *')]),
                entry: min([...el.querySelectorAll('input')]),
                fullScreen:
                  Math.round(el.getBoundingClientRect().width) === innerWidth,
                overflow:
                  document.scrollingElement.scrollWidth > innerWidth ||
                  scroller.scrollWidth > scroller.clientWidth ||
                  [...el.querySelectorAll('*')].some(
                    (e) => e.getBoundingClientRect().right > innerWidth + 0.5,
                  ),
              };
            });
            await apply.scrollIntoViewIfNeeded();
            const box = await apply.boundingBox();
            // Scrolled to its edge, a box can end a fraction past it.
            const applyVisible =
              !!box && box.y >= 0 && box.y + box.height <= height + 0.5;
            await page.keyboard.press('Escape');
            const after = await closed();
            return {
              pass:
                boxes.buttons >= 44 &&
                boxes.days >= 44 &&
                boxes.entry >= 44 &&
                boxes.fullScreen &&
                !boxes.overflow &&
                applyVisible &&
                after.ok,
              ...boxes,
              applyVisible,
              applyBox: box,
              ...after,
            };
          },
        ),
      );
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

export const suites = {
  contexts,
  contextFilter,
  contextQualifiers,
  sourceBadges,
  gate,
  roundtrip,
  interaction,
  integration,
  contrast,
  routing,
  theme,
  compact,
  insets,
  screenFooter,
  review,
  workspace,
  search,
  accessSettings,
  startup,
  addPod,
  checkbox,
  confirmation,
  menuDialog,
  popoverTouch,
  viewTabs,
  viewStrip,
  entryState,
  ghost,
  solid,
  notices,
  dateChoice,
  editorFooter,
  rename,
  deleteIcon,
  markdown,
  photoViewer,
};

/** The shipped chooser, with two fixture Pods and SDK draft guards. */
async function contexts({ browser, origin }) {
  const { context, page, errors } = await newPage(browser, {
    viewport: { width: 375, height: 812 },
  });
  let failed = false;
  let emptyBob = false;
  await page.route('**/_system/contexts', async (route) => {
    if (failed && route.request().url().includes('/bob/'))
      return route.fulfill({ status: 503, body: '{}' });
    const response = await route.fetch();
    const body = await response.json();
    body['https://schema.sempods.org/writableContext'] = body[
      'https://schema.sempods.org/writableContext'
    ].filter((c) => c['@id'].endsWith('/work'));
    if (emptyBob && route.request().url().includes('/bob/')) {
      body['http://www.w3.org/ns/sparql-service-description#namedGraph'] = [];
      body['https://schema.sempods.org/readableContext'] = [];
      body['https://schema.sempods.org/writableContext'] = [];
    }
    await route.fulfill({ json: body });
  });
  await labelContexts(page, (iri) =>
    iri.endsWith('/work') ? 'Einkaufsliste' : longList,
  );
  const trigger = () => page.getByRole('button', { name: /^List:/ });
  const results = [];
  // The step that runs, so that a timeout names the wait it ended in.
  let step = 'sign-in';
  try {
    await signIn(page, origin, '/?screen=contexts&lang=de', { choose: false });
    await page
      .getByRole('button', { name: 'List: Einkaufsliste · Privat' })
      .waitFor();
    const mark = trigger().getByText('K', { exact: true });
    const markBox = await mark.locator('..').boundingBox();
    const singleTitle = await trigger()
      .getByText('Einkaufsliste', { exact: true })
      .boundingBox();
    const singleMark = await mark.boundingBox();
    await page.getByRole('button', { name: 'Connect second Pod' }).click();
    await page
      .getByRole('button', { name: 'List: Einkaufsliste · Familie/' })
      .waitFor();
    const doubleMark = await mark.boundingBox();
    const title = await trigger()
      .getByText('Einkaufsliste', { exact: true })
      .boundingBox();
    const subtitle = await trigger()
      .getByText('Familie/', { exact: true })
      .boundingBox();
    const singleCenterOffset =
      singleMark.y +
      singleMark.height / 2 -
      (singleTitle.y + singleTitle.height / 2);
    const lineGap = subtitle.y - (title.y + title.height);
    const chevron = await trigger().locator('svg').boundingBox();
    const titleCenter = title.y + title.height / 2;
    const chevronCenter = chevron.y + chevron.height / 2;
    const gap = chevron.x - (title.x + title.width);
    results.push({
      id: 'trigger-title-layout',
      pass:
        singleMark.height === doubleMark.height &&
        markBox.height >= 40 &&
        Math.abs(singleCenterOffset) <= 1 &&
        Math.abs(lineGap) <= 0.5 &&
        Math.abs(chevronCenter - titleCenter) <= 1 &&
        gap >= 0 &&
        gap <= 8,
      markBox,
      singleMark,
      doubleMark,
      singleCenterOffset,
      lineGap,
      gap,
      titleCenter,
      chevronCenter,
    });
    for (const scheme of ['light', 'dark']) {
      step = `grouped-${scheme}`;
      await page.emulateMedia({ colorScheme: scheme });
      await trigger().focus();
      await page.keyboard.press('Enter');
      const rows = page.getByRole('menuitemradio');
      await rows.first().waitFor();
      const geometry = await rows.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { height: r.height, left: r.left, right: r.right };
        }),
      );
      const rect = await trigger().boundingBox();
      // Only the two read-only rows carry a visible mark (#365); there is no
      // legend, address disclosure or sharing while every Pod shares lists.
      const marks = page.getByText('Nur lesen', { exact: true });
      const marked = await marks.evaluateAll((els) =>
        els.map((el) => ({
          row: el.closest('[role=menuitemradio]')?.textContent,
          hidden: el.getAttribute('aria-hidden'),
          right: el.getBoundingClientRect().right,
        })),
      );
      results.push({
        id: `grouped-${scheme}`,
        pass:
          (await rows.count()) === 4 &&
          (await page
            .getByRole('menuitemradio', { name: 'Einkaufsliste', exact: true })
            .count()) === 2 &&
          geometry.every(
            (r) => r.height >= 44 && r.left >= 0 && r.right <= 375,
          ) &&
          rect.height >= 64 &&
          marked.length === 2 &&
          marked.every(
            (m) =>
              m.row && !m.row.startsWith('Einkaufsliste') && m.right <= 375,
          ) &&
          (await page.getByText('Kann bearbeiten', { exact: true }).count()) ===
            0 &&
          (await page.getByRole('menuitem').count()) === 0 &&
          (await page.getByRole('region').count()) === 0,
        geometry,
        marked,
      });
      await page.addScriptTag({ content: contrastScript });
      const failing = await page
        .locator('[role="dialog"]:has([role="menu"])')
        .evaluate((el) => window.uiContrast(el).filter((r) => !r.pass));
      results.push({
        id: `grouped-contrast-${scheme}`,
        pass: failing.length === 0,
        failing,
      });
      step = `escape-${scheme}`;
      await page.keyboard.press('Escape');
      await page.waitForFunction(() =>
        document.activeElement?.getAttribute('aria-label')?.startsWith('List:'),
      );
      results.push({
        id: `escape-${scheme}`,
        pass: await trigger().evaluate((el) => el === document.activeElement),
      });
    }
    // Contrast, keyboard navigation and selection are checked above. Verify
    // the hierarchy as rendered by the packed CSS, including the portal.
    for (const width of [375, 960]) {
      await page.setViewportSize({ width, height: 812 });
      for (const rootSize of [16, 18]) {
        for (const dir of ['ltr', 'rtl']) {
          await page.evaluate((size) => {
            document.documentElement.style.fontSize = size + 'px';
          }, rootSize);
          await page
            .getByRole('checkbox', { name: 'Right-to-left layout' })
            .setChecked(dir === 'rtl');
          await trigger().click();
          const menu = page.getByRole('menu');
          await menu.waitFor();
          const measured = await menu.evaluate((el, dir) => {
            const edge = dir === 'ltr' ? 'left' : 'right';
            const sign = dir === 'ltr' ? 1 : -1;
            return Array.from(el.querySelectorAll('[role=group]'), (group) => {
              const heading = group.querySelector(
                '[data-slot=dropdown-menu-label]',
              );
              const range = document.createRange();
              range.selectNodeContents(heading);
              const headingEdge = range.getBoundingClientRect()[edge];
              return Array.from(
                group.querySelectorAll('[role=menuitemradio]'),
                (row) => {
                  const label = row.querySelector('[slot=label]');
                  const badge = row.querySelector('[data-slot=badge]');
                  const indicator = row.querySelector(
                    '[data-slot=dropdown-menu-radio-item-indicator]',
                  );
                  const preceding = (badge ?? label).getBoundingClientRect();
                  const check = indicator.getBoundingClientRect();
                  return {
                    height: row.getBoundingClientRect().height,
                    short: label.textContent === 'Einkaufsliste',
                    indent:
                      sign *
                      (label.getBoundingClientRect()[edge] - headingEdge),
                    trailingGap:
                      dir === 'ltr'
                        ? check.left - preceding.right
                        : preceding.left - check.right,
                  };
                },
              );
            }).flat();
          }, dir);
          const groupGap = await menu
            .getByRole('group')
            .evaluateAll(
              ([first, second]) =>
                second.getBoundingClientRect().top -
                first.getBoundingClientRect().bottom,
            );
          results.push({
            id: `context-layout-${width}-${rootSize}-${dir}`,
            groupGap,
            pass:
              groupGap >= rootSize / 2 - 1 &&
              measured.length === 4 &&
              measured.every(
                (row) =>
                  Math.abs(row.indent - rootSize / 2) < 1 &&
                  row.trailingGap >= 0 &&
                  (row.short
                    ? Math.abs(row.height - rootSize * 2.75) < 1
                    : row.height >= rootSize * 2.75),
              ),
            measured,
          });
          await page.keyboard.press('Escape');
        }
      }
    }
    await page
      .getByRole('checkbox', { name: 'Right-to-left layout' })
      .uncheck();
    await page.evaluate(() =>
      document.documentElement.style.removeProperty('font-size'),
    );
    step = 'keyboard-reaches-last-row';
    // A short phone viewport: the long names wrap and the popup scrolls.
    await page.setViewportSize({ width: 375, height: 400 });
    await trigger().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitemradio').first().waitFor();
    await settle(page);
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
      const rows = document.querySelectorAll('[role=menuitemradio]');
      const last = rows[rows.length - 1];
      const popup = last?.closest('[role="dialog"]');
      if (!last || !popup || document.activeElement !== last) return false;
      const r = last.getBoundingClientRect(),
        p = popup.getBoundingClientRect();
      return (
        r.bottom <= Math.min(p.bottom, innerHeight) + 1 &&
        r.top >= Math.max(p.top, 0)
      );
    });
    results.push({ id: 'keyboard-reaches-last-row', pass: true });
    step = 'declined-cross-pod-draft';
    await page.keyboard.press('Escape');
    await page.waitForFunction(() =>
      document.activeElement?.getAttribute('aria-label')?.startsWith('List:'),
    );
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole('button', { name: 'Keep a draft' }).click();
    await trigger().click();
    await page
      .getByRole('menuitemradio', { name: 'Einkaufsliste', exact: true })
      .filter({ hasText: 'Privat ·' })
      .click();
    await page
      .getByRole('button', { name: 'Weiter bearbeiten', exact: true })
      .click();
    results.push({
      id: 'declined-cross-pod-draft',
      pass:
        (await page.getByLabel('target').textContent()).includes('/bob/') &&
        (await page.getByLabel('draft').textContent()) === 'dirty',
    });
    step = 'accepted-cross-pod-draft';
    await trigger().click();
    await page
      .getByRole('menuitemradio', { name: 'Einkaufsliste', exact: true })
      .filter({ hasText: 'Privat ·' })
      .click();
    await page
      .getByRole('button', { name: /Verwerfen und fortfahren/i })
      .click();
    results.push({
      id: 'accepted-cross-pod-draft',
      pass:
        (await page.getByLabel('target').textContent()).includes('/alice/') &&
        (await page.getByLabel('draft').textContent()) === 'clean',
    });
    step = 'partial-failure';
    failed = true;
    await page.getByRole('button', { name: 'Reload second Pod' }).click();
    await trigger().click();
    await page.getByText('Kontexte konnten nicht geladen werden.').waitFor();
    results.push({
      id: 'partial-failure',
      pass:
        (await page.getByRole('menuitemradio', { disabled: true }).count()) ===
          2 &&
        (await page.getByRole('menuitemradio', { disabled: false }).count()) ===
          2,
    });
    step = 'per-pod-retry';
    failed = false;
    await page.getByRole('menuitem', { name: /Familie/ }).click();
    await page
      .getByText('Kontexte konnten nicht geladen werden.')
      .waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () => !document.querySelector('[role=menuitemradio][aria-disabled=true]'),
    );
    results.push({
      id: 'per-pod-retry',
      pass:
        (await page.getByRole('menuitemradio', { disabled: true }).count()) ===
        0,
    });
    step = 'read-only-target';
    await page
      .getByRole('menuitemradio')
      .filter({ hasText: 'Familie/ · Nur lesen' })
      .click();
    await page.waitForFunction(() =>
      document
        .querySelector('[aria-label=target]')
        ?.textContent?.endsWith('/bob/_system/contexts/personal'),
    );
    results.push({
      id: 'read-only-target',
      pass: (await page.getByLabel('target').textContent()).endsWith(
        '/personal',
      ),
    });
    step = 'one-group-per-ready-or-empty-pod';
    await trigger().click();
    await page
      .getByRole('menuitemradio', { name: 'Einkaufsliste', exact: true })
      .filter({ hasText: 'Privat ·' })
      .click();
    await page
      .getByRole('button', {
        name: 'List: Einkaufsliste · Privat',
        exact: true,
      })
      .waitFor();
    emptyBob = true;
    await page.getByRole('button', { name: 'Reload second Pod' }).click();
    await trigger().click();
    await page.getByText('Keine lesbaren Kontexte freigegeben.').waitFor();
    const groups = page.getByRole('group');
    results.push({
      id: 'one-group-per-ready-or-empty-pod',
      pass:
        (await groups.count()) === 2 &&
        (await page
          .getByRole('group', { name: 'Familie/', exact: true })
          .count()) === 1,
    });
    const share = page.getByRole('menuitem', {
      name: 'Kontexte freigeben …: Familie/',
      exact: true,
    });
    step = 'empty-pod-sharing-keeps-declined-draft';
    // A dirty draft must still guard sharing on the inactive empty Pod.
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Keep a draft' }).click();
    await trigger().click();
    await share.click();
    await page
      .getByRole('button', { name: 'Weiter bearbeiten', exact: true })
      .click();
    results.push({
      id: 'empty-pod-sharing-keeps-declined-draft',
      pass:
        (await page.getByLabel('target').textContent()).includes('/alice/') &&
        (await page.getByLabel('draft').textContent()) === 'dirty',
    });
    step = 'share-empty-inactive-pod';
    await trigger().click();
    await share.click();
    emptyBob = false;
    const authorization = page.waitForRequest((request) =>
      new URL(request.url()).pathname.endsWith('/_system/auth/authorize'),
    );
    await page
      .getByRole('button', { name: 'Verwerfen und fortfahren', exact: true })
      .click();
    const requested = await authorization;
    await page.waitForFunction(() =>
      document
        .querySelector('[aria-label="target"]')
        ?.textContent.includes('/bob/'),
    );
    results.push({
      id: 'share-empty-inactive-pod',
      pass: new URL(requested.url()).pathname === '/bob/_system/auth/authorize',
    });
  } catch (error) {
    results.push({
      id: 'chooser-journey',
      pass: false,
      step,
      error: String(error),
      details: await page.evaluate(() => {
        const rows = document.querySelectorAll('[role=menuitemradio]');
        const last = rows[rows.length - 1];
        const popup = last?.closest('[role="dialog"]');
        return {
          viewport: { width: innerWidth, height: innerHeight },
          popup: popup && {
            ...popup.getBoundingClientRect().toJSON(),
            scroll: popup.scrollTop,
            scrollHeight: popup.scrollHeight,
            clientHeight: popup.clientHeight,
          },
          focus: document.activeElement?.outerHTML.slice(0, 250),
          items: Array.from(document.querySelectorAll('[role="menuitem"]')).map(
            (el) => ({
              text: el.textContent,
              label: el.getAttribute('aria-label'),
              labelledBy: el.getAttribute('aria-labelledby'),
            }),
          ),
          last: last?.getBoundingClientRect().toJSON(),
        };
      }),
    });
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/**
 * The chooser as a view's filter (#522): All first and apart from the Pods, a
 * choice that moves no target and asks about no draft, remembered over a
 * reload, and a line once the chosen Context is gone. Its last entry opens
 * management (#523).
 */
async function contextFilter({ browser, origin }) {
  const { context, page, errors } = await newPage(browser, {
    viewport: { width: 375, height: 812 },
    hasTouch: true,
  });
  let removed = false;
  await page.route('**/_system/contexts', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (removed && route.request().url().includes('/bob/'))
      for (const [key, value] of Object.entries(body))
        if (Array.isArray(value))
          body[key] = value.filter((c) => !c['@id']?.endsWith('/personal'));
    await route.fulfill({ json: body });
  });
  await labelContexts(page, (iri) =>
    iri.endsWith('/work') ? 'Einkaufsliste' : longList,
  );
  const address = '/?screen=contexts&part=filter&lang=de';
  const trigger = page.getByRole('button', { name: /^List:/ });
  const all = page.getByRole('button', {
    name: 'List: Alle Listen',
    exact: true,
  });
  const chosen = page.getByRole('button', {
    name: `List: ${longList} · Familie/`,
    exact: true,
  });
  const line = page.getByText(
    'Dieser Kontext ist gerade nicht verfügbar. Alle werden angezeigt.',
  );
  const facts = async () => ({
    target: await page.getByLabel('target').textContent(),
    draft: await page.getByLabel('draft').textContent(),
    asked: await page.getByRole('alertdialog').isVisible(),
  });
  const fits = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth <= document.body.clientWidth,
    );
  // React Aria gives the focus back a frame after the menu closed.
  const focused = () =>
    page
      .waitForFunction(
        () =>
          document.activeElement
            ?.getAttribute('aria-label')
            ?.startsWith('List:'),
        undefined,
        { timeout: 2000 },
      )
      .then(
        () => true,
        () => false,
      );
  const results = [];
  let step = 'sign-in';
  try {
    await signIn(page, origin, address, { choose: false });
    await all.waitFor();
    await page.getByRole('button', { name: 'Connect second Pod' }).click();
    await all.waitFor();
    step = 'filter-layout';
    const text = await trigger.textContent();
    for (const width of [375, 960])
      for (const scheme of ['light', 'dark'])
        for (const dir of ['ltr', 'rtl']) {
          await page.setViewportSize({ width, height: 812 });
          await page.emulateMedia({ colorScheme: scheme });
          await page
            .getByRole('checkbox', { name: 'Right-to-left layout' })
            .setChecked(dir === 'rtl');
          await trigger.click();
          await page.getByRole('menuitemradio').nth(4).waitFor();
          await settle(page);
          const menu = await page.getByRole('menu').evaluate((el, dir) => {
            const edge = dir === 'ltr' ? 'left' : 'right';
            const start = (node) => {
              const range = document.createRange();
              range.selectNodeContents(node);
              return range.getBoundingClientRect()[edge];
            };
            const [first, second] = el.querySelectorAll('[role=group]');
            const row = first.querySelector('[role=menuitemradio]');
            // Management ends the menu, apart from the Pods (#523).
            const manage = el.lastElementChild;
            return {
              manage: {
                name: manage.textContent,
                height: manage.getBoundingClientRect().height,
                apart: manage.previousElementSibling.getAttribute('role'),
                indent:
                  start(manage) -
                  start(
                    second.querySelector('[data-slot=dropdown-menu-label]'),
                  ),
              },
              rows: el.querySelectorAll('[role=menuitemradio]').length,
              alone: first.querySelectorAll('[role=menuitemradio]').length,
              label: row.querySelector('[slot=label]').textContent,
              checked: row.getAttribute('aria-checked'),
              height: row.getBoundingClientRect().height,
              // All starts where the Pod headings do, not indented as a list.
              indent:
                start(row.querySelector('[slot=label]')) -
                start(second.querySelector('[data-slot=dropdown-menu-label]')),
              gap:
                second.getBoundingClientRect().top -
                first.getBoundingClientRect().bottom,
            };
          }, dir);
          const inside = await fits();
          await page.keyboard.press('Escape');
          await page.getByRole('menu').waitFor({ state: 'hidden' });
          results.push({
            id: `filter-layout-${width}-${scheme}-${dir}`,
            pass:
              text === 'KAlle Listen' &&
              menu.rows === 5 &&
              menu.alone === 1 &&
              menu.label === 'Alle Listen' &&
              menu.checked === 'true' &&
              menu.height >= 44 &&
              Math.abs(menu.indent) < 1 &&
              menu.gap >= 7 &&
              menu.manage.name === 'Pods & Zugriff' &&
              menu.manage.height >= 44 &&
              menu.manage.apart === 'separator' &&
              Math.abs(menu.manage.indent) < 1 &&
              inside &&
              (await focused()),
            text,
            inside,
            ...menu,
          });
        }
    await page.setViewportSize({ width: 375, height: 812 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page
      .getByRole('checkbox', { name: 'Right-to-left layout' })
      .uncheck();
    step = 'filter-selects-nothing';
    await page.getByRole('button', { name: 'Keep a draft' }).click();
    const before = await facts();
    await trigger.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitemradio').first().waitFor();
    await settle(page);
    // Down to the other Pod's long name; the runtime decides the Pods' order.
    const target = page
      .getByRole('group', { name: 'Familie/', exact: true })
      .getByRole('menuitemradio', { name: longList, exact: true });
    const reached = () =>
      target.evaluate((el) => el === document.activeElement);
    for (let i = 0; i < 5 && !(await reached()); i++)
      await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await chosen.waitFor();
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    const after = await facts();
    results.push({
      id: 'filter-selects-nothing',
      pass:
        JSON.stringify(before) === JSON.stringify(after) &&
        after.draft === 'dirty' &&
        !after.asked &&
        (await focused()) &&
        (await fits()),
      before,
      after,
    });
    // The last entry only opens management; closing it returns the focus to
    // the trigger, since the entry left with the menu (#523).
    const sheet = page.getByRole('dialog', {
      name: 'Pods & Zugriff',
      exact: true,
    });
    const manage = page.getByRole('menuitem', {
      name: 'Pods & Zugriff',
      exact: true,
    });
    for (const how of ['keyboard', 'touch']) {
      step = `filter-manage-${how}`;
      const opened = page.url();
      if (how === 'keyboard') {
        await trigger.focus();
        await page.keyboard.press('Enter');
        await manage.waitFor();
        await settle(page);
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
      } else {
        await trigger.tap();
        await manage.waitFor();
        await settle(page);
        await manage.tap();
      }
      await sheet.waitFor();
      const menuGone = await gone(page.getByRole('menu'));
      const kept = await facts();
      if (how === 'keyboard') await page.keyboard.press('Escape');
      else await sheet.getByRole('button', { name: 'Schließen' }).tap();
      const closed = await hidden(sheet);
      results.push({
        id: `filter-manage-${how}`,
        pass:
          menuGone &&
          closed &&
          JSON.stringify(kept) === JSON.stringify(after) &&
          page.url() === opened &&
          (await focused()) &&
          (await chosen.isVisible()),
        menuGone,
        closed,
        kept,
      });
    }
    step = 'filter-remembered';
    await page.goto(origin + address);
    await chosen.waitFor();
    results.push({ id: 'filter-remembered', pass: !(await line.isVisible()) });
    step = 'filter-gone';
    removed = true;
    await page.getByRole('button', { name: 'Reload second Pod' }).click();
    await line.waitFor();
    const shownAll = await all.isVisible();
    const inside = await fits();
    const role = await line.getAttribute('role');
    await trigger.click();
    await page.getByRole('menuitemradio', { name: 'Alle Listen' }).click();
    await line.waitFor({ state: 'hidden' });
    results.push({
      id: 'filter-gone',
      pass: shownAll && inside && role === 'status',
      shownAll,
      inside,
      role,
    });
  } catch (error) {
    results.push({
      id: 'filter-journey',
      pass: false,
      step,
      error: String(error),
    });
  }
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  await context.close();
  return results;
}

/**
 * The ghost variant without a host reset (#392) on `?screen=ghost`: a
 * Button, an icon LinkButton, an ActionButton and HeaderMenu's button rest
 * without a surface under the reference screen's Tailwind and under a host
 * without Preflight (no-preflight.css, where a native button keeps its
 * face), in light and dark. At rest, hovered, focused by keyboard and, for
 * the menu, open, they paint the same surface, outline and ring under both
 * hosts, also in forced colors; hovered and open they take a surface.
 */
async function ghost({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser, {
    reducedMotion: 'reduce',
  });
  const tab = tabKey(engine);
  const names = ['Ghost button', 'Ghost link', 'Ghost action', 'Ghost menu'];
  const target = (name) =>
    page.getByRole(name === 'Ghost link' ? 'link' : 'button', {
      name,
      exact: true,
    });
  const clear = (color) =>
    /^(rgba\(\d+, \d+, \d+, 0\)|transparent)$/.test(color);
  const paint = (locator) =>
    locator.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        background: s.backgroundColor,
        outline:
          s.outlineStyle === 'none'
            ? 'none'
            : `${s.outlineWidth} ${s.outlineStyle} ${s.outlineOffset}`,
        outlineColor: s.outlineStyle === 'none' ? 'none' : s.outlineColor,
        shadow: s.boxShadow,
        color: s.color,
      };
    });
  /** Loads the screen with the app's stylesheet or the host's without Preflight. */
  const load = async (host) => {
    await page.goto(origin + '/?screen=ghost');
    await target('Ghost menu').waitFor();
    if (host === 'none')
      await page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const link = document.querySelector('link[rel=stylesheet]');
            link.addEventListener('load', resolve, { once: true });
            link.addEventListener('error', reject, { once: true });
            link.setAttribute('href', '/no-preflight.css');
          }),
      );
    await settle(page);
  };
  const modes = {
    light: { colorScheme: 'light', forcedColors: 'none' },
    dark: { colorScheme: 'dark', forcedColors: 'none' },
    forced: { colorScheme: 'light', forcedColors: 'active' },
  };
  const seen = {};
  const results = [];
  try {
    for (const [mode, media] of Object.entries(modes)) {
      await page.emulateMedia(media);
      for (const host of ['app', 'none']) {
        await load(host);
        const look = { native: await paint(page.locator('#native-button')) };
        for (const name of names)
          look[name] = { rest: await paint(target(name)) };
        // Keyboard focus from the start of the page, in tab order.
        for (const name of names) {
          await page.keyboard.press(tab);
          await settle(page);
          look[name].focus = {
            focused: await target(name).evaluate(
              (el) => el === document.activeElement,
            ),
            ...(await paint(target(name))),
          };
        }
        await page.keyboard.press('Enter');
        await page.getByRole('menu').waitFor();
        await settle(page);
        look['Ghost menu'].open = await paint(target('Ghost menu'));
        await page.keyboard.press('Escape');
        await hidden(page.getByRole('menu'));
        // The menu hands the focus back to its button after it closes; the
        // blur waits for that, so no focus outline is left for the hover.
        await focusUntil(page, /Ghost menu/);
        await page.evaluate(() => document.activeElement?.blur());
        await focusUntil(page, /^body$/);
        for (const name of names) {
          await target(name).hover();
          await settle(page);
          look[name].hover = await paint(target(name));
        }
        await page.mouse.move(1, 1);
        seen[`${mode}-${host}`] = look;
      }
    }
    await page.emulateMedia({ colorScheme: null, forcedColors: null });
    const states = (name) =>
      name === 'Ghost menu'
        ? ['rest', 'focus', 'open', 'hover']
        : ['rest', 'focus', 'hover'];
    for (const [mode, media] of Object.entries(modes)) {
      const forced = media.forcedColors === 'active';
      // What a host's reset decides: the surface, the outline and the ring.
      // In forced colors Firefox draws a link's outline in its text colour,
      // which a host without Preflight leaves as the browser's link colour.
      const drawn = ({ background, outline, outlineColor, shadow }) =>
        JSON.stringify({
          background,
          outline,
          shadow,
          ...(forced ? {} : { outlineColor }),
        });
      const app = seen[`${mode}-app`];
      const none = seen[`${mode}-none`];
      results.push({
        id: `ghost-without-preflight-${mode}`,
        pass:
          // Without Preflight a native button keeps its face.
          (forced ||
            (clear(app.native.background) && !clear(none.native.background))) &&
          names.every(
            (name) =>
              states(name).every(
                (state) => drawn(app[name][state]) === drawn(none[name][state]),
              ) &&
              [app, none].every(
                (look) =>
                  look[name].focus.focused &&
                  look[name].focus.outline !== 'none' &&
                  (forced ||
                    (clear(look[name].rest.background) &&
                      !clear(look[name].hover.background) &&
                      (name !== 'Ghost menu' ||
                        !clear(look[name].open.background)))),
              ),
          ),
        app,
        none,
      });
    }
  } finally {
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * Filled primary controls on curved edges (#440) on `?screen=solid`: the
 * default `Button` and `LinkButton`, `ActionButton` in every shape and an
 * `ActionLink` paint their surface under the border too, so with the solid
 * actions, where both share one colour, no lighter arc shows between them on
 * a circle or a rounded rectangle, in light and dark. The outline,
 * secondary, ghost and destructive variants keep their surface inside the
 * border. Rest, hover, keyboard focus and disabled stay apart, and the
 * inverted actions keep their border apart from their surface.
 */
async function solid({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser, {
    reducedMotion: 'reduce',
  });
  const filled = [
    'Solid button',
    'Solid link button',
    'Solid pill',
    'Solid small round',
    'Solid round',
    'Solid large round',
    'Solid action link',
    'Solid disabled',
  ];
  const inside = [
    'Outline button',
    'Secondary pill',
    'Ghost round',
    'Destructive button',
  ];
  const control = (name) =>
    page.getByRole(/link/.test(name) ? 'link' : 'button', {
      name,
      exact: true,
    });
  const look = (name) =>
    control(name).evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        clip: s.backgroundClip,
        background: s.backgroundColor,
        border: s.borderTopColor,
        shadow: s.boxShadow,
        opacity: s.opacity,
      };
    });
  /**
   * The pixels from 1.5 to 4px inside the control's outer edge, beside the
   * antialiased edge itself, that differ from its surface 6px inside at the
   * start of its middle line, measured in a screenshot.
   */
  const seam = async (name) => {
    const box = await control(name).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        radius: parseFloat(getComputedStyle(el).borderTopLeftRadius),
      };
    });
    const clip = {
      x: Math.floor(box.x),
      y: Math.floor(box.y),
      width: Math.ceil(box.x + box.width) - Math.floor(box.x),
      height: Math.ceil(box.y + box.height) - Math.floor(box.y),
    };
    const png = await page.screenshot({ clip, animations: 'disabled' });
    return page.evaluate(
      async ({ data, box, clip }) => {
        const image = document.createElement('img');
        image.src = 'data:image/png;base64,' + data;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const scale = image.naturalWidth / clip.width;
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const at = (x, y) => {
          const i =
            (Math.floor(y * scale) * canvas.width + Math.floor(x * scale)) * 4;
          return [...pixels.data.slice(i, i + 3)];
        };
        const hw = box.width / 2;
        const hh = box.height / 2;
        const r = Math.min(box.radius, hw, hh);
        // Signed distance of a point to the rounded outer edge, inside > 0.
        const depth = (x, y) => {
          const qx = Math.abs(x - hw) - (hw - r);
          const qy = Math.abs(y - hh) - (hh - r);
          return (
            r -
            Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) -
            Math.min(Math.max(qx, qy), 0)
          );
        };
        const offsetX = box.x - clip.x;
        const offsetY = box.y - clip.y;
        const surface = at(offsetX + 6.5, offsetY + hh);
        let worst = 0;
        let checked = 0;
        const step = 1 / scale;
        for (let y = step / 2; y < clip.height; y += step)
          for (let x = step / 2; x < clip.width; x += step) {
            const d = depth(x - offsetX, y - offsetY);
            if (d < 1.5 || d > 4) continue;
            checked++;
            const p = at(x, y);
            worst = Math.max(
              worst,
              ...p.map((c, i) => Math.abs(c - surface[i])),
            );
          }
        return { surface, worst, checked };
      },
      { data: png.toString('base64'), box, clip },
    );
  };
  const tab = tabKey(engine);
  const results = [];
  try {
    for (const scheme of ['light', 'dark'])
      for (const actions of ['solid', 'inverted']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(origin + `/?screen=solid&actions=${actions}`);
        await control('Solid button').waitFor();
        await page.mouse.move(1, 1);
        await settle(page);
        results.push(
          await attemptOn(
            errors,
            `solid-paint-${actions}-${scheme}`,
            async () => {
              const looks = {};
              for (const name of [...filled, ...inside])
                looks[name] = await look(name);
              const seams = {};
              // Where border and surface share a colour, nothing between them.
              if (actions === 'solid')
                for (const name of filled) seams[name] = await seam(name);
              return {
                pass:
                  filled.every((name) => looks[name].clip === 'border-box') &&
                  inside.every((name) => looks[name].clip === 'padding-box') &&
                  // An arc differs by 20 (disabled) to 75 levels from the
                  // surface; text rendering beside a corner by up to 5.
                  Object.values(seams).every(
                    (s) => s.checked > 0 && s.worst <= 10,
                  ) &&
                  // Inverted: the page-coloured surface inside its own border.
                  (actions === 'solid' ||
                    looks['Solid button'].border !==
                      looks['Solid button'].background),
                looks,
                seams,
              };
            },
          ),
        );
        results.push(
          await attemptOn(
            errors,
            `solid-states-apart-${actions}-${scheme}`,
            async () => {
              const rest = await look('Solid button');
              await control('Solid button').hover();
              await settle(page);
              const hover = await look('Solid button');
              await page.mouse.move(1, 1);
              await page.locator('body').click({ position: { x: 1, y: 1 } });
              await page.keyboard.press(tab);
              await settle(page);
              const focused = await control('Solid button').evaluate(
                (el) => el === document.activeElement,
              );
              const focus = await look('Solid button');
              const disabled = await look('Solid disabled');
              return {
                pass:
                  hover.background !== rest.background &&
                  focused &&
                  focus.shadow !== 'none' &&
                  focus.shadow !== rest.shadow &&
                  disabled.opacity === '0.5',
                rest,
                hover,
                focus,
                disabled,
              };
            },
          ),
        );
      }
  } finally {
    await page.emulateMedia({ colorScheme: null });
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * The shared notification host (#385) on `?screen=notices`: a shopping list
 * with a composer fixed at the bottom and an app dialog. The PWA pilot's
 * update notice at 375 and 1280px in light and dark: outside the flow, no
 * row moves, above the composer and inside the screen, no focus taken,
 * announced once, contrast; with the phone keyboard open (a shrinking
 * viewport) above the composer that holds the focus; repeated failures of
 * one Pod as one warning that retires; while the app's dialog is open the
 * stack waits and covers nothing, and shows and announces once it closes;
 * a replacement renderer's own confirmation in a portal stays open while
 * the stack waits under it, and confirming runs the action once; one in a
 * native dialog inside the notice keeps that notice drawn while a brief
 * notice published under it waits instead of expiring, and so does an ARIA
 * dialog mounted there already modal or kept mounted in a list of the
 * renderer's own and shown through `hidden`; Escape in any of them closes it, not
 * its notice, and a new event under the same key closes it, so Confirm
 * answers only the event it was opened for; with `limit={1}` a warning that
 * takes the slot waits for the open confirmation, also one published in the
 * same task as the press that opens it;
 * Escape dismisses the focused notice; reduced motion; beside AppAccess's
 * own prompt stack (`accessPrompts={false}`) above it, so Sign in takes the
 * press; inside a zoomed visual viewport, also its sides and above a
 * composer kept at its bottom (Chromium); while an app dialog opens and
 * closes through its styles or a class, also one with `display: contents`;
 * above a composer moved through its style; and before sign-in inside the
 * SDK's gate, clear of its sign-in button, its height free of the page's
 * avoided zones, and without polling while nothing waits.
 */
async function notices({ browser, origin, engine }) {
  const { context, page, errors } = await newPage(browser);
  const update =
    'A new version is ready. It is used once every window of this app has been closed.';
  // The page sets `noticesGate` in an effect, after its first paint: each
  // call waits for it.
  const call = async (name, ...args) => {
    await page.waitForFunction(() => window.noticesGate);
    return page.evaluate(
      ([name, args]) => window.noticesGate[name](...args),
      [name, args],
    );
  };
  const toast = page.locator(
    '[data-sempods-ui="notices"]:not([data-placement]) > ul > li',
  );
  /** What the page shows: rows, composer, stack and live regions. */
  const measure = () =>
    page.evaluate(() => {
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      };
      const host = document.querySelector(
        '[data-sempods-ui="notices"]:not([data-placement])',
      );
      // A covered stack keeps its notices mounted, hidden.
      const items = [
        ...(host?.querySelectorAll(':scope > ul > li') ?? []),
      ].filter((li) => !li.closest('[hidden]'));
      const live = (role) =>
        [
          ...document.querySelectorAll(
            `[data-sempods-ui="notices"] [role="${role}"] p`,
          ),
        ].map((p) => p.textContent);
      return {
        rows: [...document.querySelectorAll('.notices-items li')].map(
          (li) => rect(li).top,
        ),
        scroll: document.documentElement.scrollHeight,
        composer: rect(
          document.querySelector('form[data-sempods-notices-avoid]'),
        ),
        position: host ? getComputedStyle(host).position : null,
        items: items.map((li) => ({
          ...rect(li),
          text: li.textContent,
          severity: li.dataset.severity,
          animation: getComputedStyle(li).animationName,
        })),
        width: innerWidth,
        height: innerHeight,
        focus:
          document.activeElement?.getAttribute('aria-label') ??
          document.activeElement?.textContent ??
          null,
        polite: live('status'),
        assertive: live('alert'),
      };
    });
  const inside = (m) =>
    m.items.every(
      (i) =>
        i.left >= 0 && i.right <= m.width && i.top >= 0 && i.bottom <= m.height,
    );
  const aboveComposer = (m) =>
    m.items.every((i) => i.bottom <= m.composer.top + 0.5);
  const results = [];
  try {
    for (const scheme of ['light', 'dark'])
      for (const width of [375, 1280])
        results.push(
          await attemptOn(
            errors,
            `notices-update-${width}-${scheme}`,
            async () => {
              await page.setViewportSize({ width, height: 812 });
              await page.emulateMedia({ colorScheme: scheme });
              await page.goto(origin + '/?screen=notices');
              const input = page.getByLabel('New item', { exact: true });
              await input.waitFor();
              await input.focus();
              const before = await measure();
              await call('update', true);
              await toast.first().waitFor();
              await settle(page);
              const after = await measure();
              await page.addScriptTag({ content: contrastScript });
              const failing = await page
                .locator('[data-sempods-ui="notices"]:not([data-placement])')
                .evaluate((el) => window.uiContrast(el).filter((r) => !r.pass));
              return {
                pass:
                  after.position === 'fixed' &&
                  after.items.length === 1 &&
                  after.items[0].text.includes(update) &&
                  JSON.stringify(after.rows) === JSON.stringify(before.rows) &&
                  after.scroll === before.scroll &&
                  inside(after) &&
                  aboveComposer(after) &&
                  after.focus === 'New item' &&
                  after.polite.length === 1 &&
                  after.polite[0] === update &&
                  failing.length === 0,
                after,
                failing,
              };
            },
          ),
        );
    results.push(
      await attemptOn(errors, 'notices-keyboard-open', async () => {
        await page.emulateMedia({ colorScheme: null });
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(origin + '/?screen=notices');
        const input = page.getByLabel('New item', { exact: true });
        await input.fill('Oat milk');
        await call('update', true);
        await toast.first().waitFor();
        // The keyboard opens over the composer, as a shrinking viewport.
        await page.setViewportSize({ width: 375, height: 420 });
        await settle(page);
        await page.waitForTimeout(100);
        const m = await measure();
        // The composer grows, as an auto-growing field does: the stack moves.
        await page
          .locator('form[data-sempods-notices-avoid]')
          .evaluate((form) => (form.style.paddingTop = '48px'));
        await page.waitForTimeout(150);
        await settle(page);
        const grown = await measure();
        return {
          pass:
            m.items.length === 1 &&
            inside(m) &&
            aboveComposer(m) &&
            m.composer.bottom <= m.height + 0.5 &&
            m.focus === 'New item' &&
            (await input.inputValue()) === 'Oat milk' &&
            grown.composer.top < m.composer.top &&
            aboveComposer(grown),
          m,
          grown,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'notices-repeated-pod-failure', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(origin + '/?screen=notices');
        await page.getByLabel('New item', { exact: true }).waitFor();
        for (let i = 0; i < 3; i++) await call('fail', 'pod.example/alice');
        await toast.first().waitFor();
        await settle(page);
        const failing = await measure();
        await call('recover', 'pod.example/alice');
        const retired = await gone(toast);
        return {
          pass:
            failing.items.length === 1 &&
            failing.items[0].severity === 'warning' &&
            failing.items[0].text.includes('3 attempts so far') &&
            failing.polite.length === 1 &&
            retired,
          failing,
          retired,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'notices-open-dialog', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(origin + '/?screen=notices');
        await page.getByRole('button', { name: 'Edit list' }).click();
        const dialog = page.getByRole('dialog', { name: 'Edit list' });
        await dialog.waitFor();
        await settle(page);
        await call('show', {
          key: 'sync',
          severity: 'error',
          text: 'The list could not be synchronised.',
        });
        await page.waitForTimeout(300);
        const during = await measure();
        // Nothing of the host lies above the dialog's own controls.
        const done = dialog.getByRole('button', { name: 'Done' });
        const box = await done.boundingBox();
        const onTop = await page.evaluate(
          ([x, y]) =>
            document.elementFromPoint(x, y)?.closest('[role="dialog"]') !==
            null,
          [box.x + box.width / 2, box.y + box.height / 2],
        );
        await done.click();
        await hidden(dialog);
        await toast.first().waitFor();
        await settle(page);
        const after = await measure();
        return {
          pass:
            during.items.length === 0 &&
            during.assertive.length === 0 &&
            onTop &&
            after.items.length === 1 &&
            after.items[0].severity === 'error' &&
            after.assertive.length === 1,
          during,
          onTop,
          after,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'notices-renderer-confirmation', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(origin + '/?screen=notices&confirm');
        await page.waitForFunction(() => window.noticesGate);
        await call('undo');
        await toast.first().waitFor();
        await toast.getByRole('button', { name: 'Restore' }).click();
        const dialog = page.getByRole('dialog', { name: 'Restore?' });
        await dialog.waitFor();
        // Long enough for the host to see the modal and wait under it.
        await page.waitForTimeout(400);
        const during = await measure();
        const open = await dialog.isVisible();
        await dialog.getByRole('button', { name: 'Confirm' }).click();
        const closed = await hidden(dialog);
        const settled = await gone(toast);
        const restored = await page.evaluate(() => window.restored ?? 0);
        return {
          pass:
            open &&
            during.items.length === 0 &&
            closed &&
            settled &&
            restored === 1,
          open,
          during,
          closed,
          settled,
          restored,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'notices-renderer-inline-dialog', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(origin + '/?screen=notices&confirm=inline');
        await page.waitForFunction(() => window.noticesGate);
        await call('undo');
        await toast.first().waitFor();
        await toast.getByRole('button', { name: 'Restore' }).click();
        const dialog = page.getByRole('dialog', { name: 'Restore?' });
        await dialog.waitFor();
        // A brief notice published under it: its 1 second passes unseen.
        const brief = 'Saved.';
        await call('show', { key: 'saved', text: brief, duration: 1000 });
        await page.waitForTimeout(1500);
        const during = await measure();
        const open = await dialog.isVisible();
        await dialog.getByRole('button', { name: 'Confirm' }).click();
        const closed = await hidden(dialog);
        const back = await shown(toast.filter({ hasText: brief }), 2000);
        const restored = await page.evaluate(() => window.restored ?? 0);
        return {
          pass:
            open &&
            during.items.length === 1 &&
            !during.items[0].text.includes(brief) &&
            closed &&
            back &&
            restored === 1,
          open,
          during: during.items.map((i) => i.text),
          closed,
          back,
          restored,
        };
      }),
    );
    // Escape inside a renderer's confirmation closes it, not its notice.
    results.push(
      await attemptOn(errors, 'notices-renderer-escape', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        const runs = {};
        for (const confirm of ['portal', 'inline', 'aria']) {
          await page.goto(origin + `/?screen=notices&confirm=${confirm}`);
          await page.waitForFunction(() => window.noticesGate);
          await call('undo');
          const restore = toast.getByRole('button', { name: 'Restore' });
          await restore.click();
          const dialog = page.getByRole('dialog', { name: 'Restore?' });
          await dialog.waitFor();
          await dialog.getByRole('button', { name: 'Confirm' }).focus();
          await page.keyboard.press('Escape');
          const closed = await hidden(dialog);
          await page.waitForTimeout(200);
          const kept = await restore.isVisible();
          const restored = await page.evaluate(() => window.restored ?? 0);
          runs[confirm] = { closed, kept, restored };
        }
        return {
          pass: Object.values(runs).every(
            (run) => run.closed && run.kept && run.restored === 0,
          ),
          runs,
        };
      }),
    );
    // A confirmation answers the event it asked about: a new event under the
    // same key closes it, and Confirm then answers the new one.
    results.push(
      await attemptOn(errors, 'notices-renderer-new-event', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        const runs = {};
        for (const confirm of ['portal', 'inline', 'kept']) {
          await page.goto(origin + `/?screen=notices&confirm=${confirm}`);
          await page.waitForFunction(() => window.noticesGate);
          await call('undo');
          const restore = toast.getByRole('button', { name: 'Restore' });
          await restore.click();
          const dialog = page.getByRole('dialog', { name: 'Restore?' });
          await dialog.waitFor();
          await call('undo', undefined, 'Bread');
          const closed = await hidden(dialog);
          const replaced = await shown(
            toast.filter({ hasText: 'Bread deleted.' }),
            2000,
          );
          // A question still open about Milk would answer Bread.
          if (!closed) {
            runs[confirm] = { closed, replaced };
            continue;
          }
          const before = await page.evaluate(() => window.restoredItems ?? []);
          await restore.click();
          await dialog.getByRole('button', { name: 'Confirm' }).click();
          await hidden(dialog);
          const after = await page.evaluate(() => window.restoredItems ?? []);
          runs[confirm] = { closed, replaced, before, after };
        }
        return {
          pass: Object.values(runs).every(
            (run) =>
              run.closed &&
              run.replaced &&
              run.before.length === 0 &&
              run.after.join() === 'Bread',
          ),
          runs,
        };
      }),
    );
    // A notice that takes the only slot waits for the open confirmation.
    results.push(
      await attemptOn(errors, 'notices-renderer-keeps-slot', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        const runs = {};
        const warning = 'Offline.';
        // Later, once the host has seen the dialog, or in the same task as
        // the press that opens it, before the host's next look.
        for (const [confirm, when] of [
          ['portal', 'later'],
          ['inline', 'later'],
          ['portal', 'same'],
          ['inline', 'same'],
        ]) {
          await page.goto(
            origin + `/?screen=notices&confirm=${confirm}&limit=1`,
          );
          await call('undo', 60000);
          const dialog = page.getByRole('dialog', { name: 'Restore?' });
          const offline = {
            key: 'offline',
            severity: 'warning',
            text: warning,
          };
          if (when === 'same') {
            await toast.getByRole('button', { name: 'Restore' }).waitFor();
            await page.evaluate((notice) => {
              const restore = [
                ...document.querySelectorAll(
                  '[data-sempods-ui="notices"]:not([data-placement]) > ul > li button',
                ),
              ].find((button) => button.textContent === 'Restore');
              restore.click();
              window.noticesGate.show(notice);
            }, offline);
          } else {
            await toast.getByRole('button', { name: 'Restore' }).click();
            await dialog.waitFor();
            await page.waitForTimeout(400);
            await call('show', offline);
          }
          await page.waitForTimeout(400);
          const open = await dialog.isVisible();
          if (open)
            await dialog.getByRole('button', { name: 'Confirm' }).click();
          const restored = await page.evaluate(() => window.restored ?? 0);
          const after = await shown(toast.filter({ hasText: warning }), 2000);
          runs[`${confirm}-${when}`] = { open, restored, after };
        }
        return {
          pass: Object.values(runs).every(
            (run) => run.open && run.restored === 1 && run.after,
          ),
          runs,
        };
      }),
    );
    // An ARIA dialog mounted already modal inside a notice hides the others,
    // and so does one kept mounted in the renderer's own list and shown
    // through `hidden`.
    for (const confirm of ['aria', 'kept'])
      results.push(
        await attemptOn(
          errors,
          `notices-renderer-${confirm}-dialog`,
          async () => {
            await page.setViewportSize({ width: 375, height: 812 });
            await page.goto(origin + `/?screen=notices&confirm=${confirm}`);
            await page.waitForFunction(() => window.noticesGate);
            await call('undo');
            // A brief notice that counts down before the dialog mounts.
            const brief = 'Saved.';
            await call('show', { key: 'saved', text: brief, duration: 1500 });
            await toast.filter({ hasText: brief }).waitFor();
            await page.waitForTimeout(300);
            await toast.getByRole('button', { name: 'Restore' }).click();
            const dialog = page.getByRole('dialog', { name: 'Restore?' });
            await dialog.waitFor();
            await page.waitForTimeout(1700);
            const during = await measure();
            await dialog.getByRole('button', { name: 'Confirm' }).click();
            const closed = await hidden(dialog);
            const back = await shown(toast.filter({ hasText: brief }), 2000);
            const restored = await page.evaluate(() => window.restored ?? 0);
            return {
              pass:
                during.items.length === 1 &&
                !during.items[0].text.includes(brief) &&
                closed &&
                back &&
                restored === 1,
              during: during.items.map((i) => i.text),
              closed,
              back,
              restored,
            };
          },
        ),
      );
    results.push(
      await attemptOn(errors, 'notices-escape-and-motion', async () => {
        await page.setViewportSize({ width: 1280, height: 812 });
        await page.goto(origin + '/?screen=notices');
        const input = page.getByLabel('New item', { exact: true });
        await input.focus();
        await call('update', true);
        await toast.first().waitFor();
        await settle(page);
        const moving = (await measure()).items[0]?.animation;
        await toast.getByRole('button', { name: 'OK' }).focus();
        await page.keyboard.press('Escape');
        const dismissed = await gone(toast);
        // To the host's focusTarget, the list's Edit button.
        const back = await focusUntil(page, /^Edit list$/, async () =>
          page.evaluate(() => document.activeElement?.textContent ?? ''),
        );
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await call('show', { key: 'saved', text: 'Saved.' });
        await toast.first().waitFor();
        const still = (await measure()).items[0]?.animation;
        await page.emulateMedia({ reducedMotion: null });
        return {
          pass:
            moving === 'sp-notice-in' &&
            dismissed &&
            back === 'Edit list' &&
            still === 'none',
          moving,
          dismissed,
          back,
          still,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'notices-beside-access-prompts', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        await fetch(origin + '/__reset');
        await page.goto(origin + '/?screen=notices&beside');
        const gate = page.locator('dialog[data-sempods-ui="gate"]');
        await gate.waitFor();
        // Reading a Pod without a token: AppAccess offers to sign in from
        // its own stack, beside the host (`accessPrompts={false}`).
        await page.evaluate(
          (pod) => window.gateRuntime.connect(pod),
          origin + '/alice',
        );
        await gone(gate);
        const prompts = page.locator('[data-sempods-ui="prompts"]');
        const signIn = prompts.getByRole('button', {
          name: 'Sign in',
          exact: true,
        });
        await signIn.waitFor();
        await call('update', true);
        await toast.first().waitFor();
        await settle(page);
        const box = await signIn.boundingBox();
        const center = [box.x + box.width / 2, box.y + box.height / 2];
        const state = await page.evaluate(([x, y]) => {
          const stack = document
            .querySelector('[data-sempods-ui="prompts"] ul')
            .getBoundingClientRect();
          const notice = document
            .querySelector(
              '[data-sempods-ui="notices"]:not([data-placement]) li',
            )
            .getBoundingClientRect();
          return {
            hit: document.elementFromPoint(x, y)?.closest('button')
              ?.textContent,
            stack: { top: stack.top, bottom: stack.bottom },
            notice: { top: notice.top, bottom: notice.bottom },
            height: innerHeight,
          };
        }, center);
        // The press reaches Sign in; held before it leaves for the provider.
        await page.evaluate(() =>
          window.addEventListener(
            'click',
            (event) => {
              window.pressed = event.target.closest?.('button')?.textContent;
              event.stopPropagation();
              event.preventDefault();
            },
            { capture: true, once: true },
          ),
        );
        await page.mouse.click(...center);
        const pressed = await page.evaluate(() => window.pressed);
        return {
          pass:
            state.hit === 'Sign in' &&
            pressed === 'Sign in' &&
            state.notice.bottom <= state.stack.top + 0.5 &&
            state.notice.top >= 0,
          state,
          pressed,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'notices-visual-viewport', async () => {
        // Only Chromium can shrink the visual viewport alone (DevTools
        // protocol), as a pinch zoom or Chrome's default keyboard does.
        if (engine !== 'chromium')
          return { pass: false, skip: 'no visual viewport emulation' };
        const cdp = await context.newCDPSession(page);
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(origin + '/?screen=notices');
        await page.getByLabel('New item', { exact: true }).waitFor();
        await call('update', true);
        await toast.first().waitFor();
        const read = () =>
          page.evaluate(() => {
            const box = (element) => {
              const r = element.getBoundingClientRect();
              return {
                top: r.top,
                bottom: r.bottom,
                left: r.left,
                right: r.right,
              };
            };
            const item = document.querySelector(
              '[data-sempods-ui="notices"]:not([data-placement]) li',
            );
            const stack = item.parentElement;
            const v = window.visualViewport;
            return {
              layout: innerHeight,
              seen: {
                top: v.offsetTop,
                bottom: v.offsetTop + v.height,
                left: v.offsetLeft,
                right: v.offsetLeft + v.width,
              },
              notice: box(item),
              stack: box(stack),
              scrolls:
                stack.scrollHeight > stack.clientHeight &&
                getComputedStyle(stack).overflowY === 'auto',
              buttons: [...item.querySelectorAll('button')].map(box),
              composer: box(
                document.querySelector('form[data-sempods-notices-avoid]'),
              ),
            };
          });
        // The notice and its buttons, inside what the person sees; beyond
        // the room there, the stack's box, which scrolls to the rest.
        const inside = (m, boxes) =>
          boxes.every(
            (r) =>
              r.top >= m.seen.top - 0.5 &&
              r.bottom <= m.seen.bottom + 0.5 &&
              r.left >= m.seen.left - 0.5 &&
              r.right <= m.seen.right + 0.5,
          );
        const within = (m) => inside(m, [m.notice, ...m.buttons]);
        const zoom = async (pageScaleFactor) => {
          await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor });
          await page.waitForTimeout(150);
          await settle(page);
          return read();
        };
        try {
          const zoomed = await zoom(2);
          // Zoomed further, the app keeps its composer at the visible
          // bottom, as one that follows the visual viewport does.
          await page.evaluate(() => {
            const form = document.querySelector(
              'form[data-sempods-notices-avoid]',
            );
            const v = window.visualViewport;
            const place = () =>
              (form.style.bottom = `${innerHeight - v.offsetTop - v.height}px`);
            v.addEventListener('resize', place);
            v.addEventListener('scroll', place);
          });
          const further = await zoom(2.5);
          const back = await zoom(1);
          return {
            pass:
              zoomed.layout === 812 &&
              zoomed.seen.bottom < 500 &&
              zoomed.seen.right < 200 &&
              within(zoomed) &&
              further.seen.bottom < 406 &&
              Math.abs(further.composer.bottom - further.seen.bottom) < 1 &&
              further.stack.bottom <= further.composer.top + 0.5 &&
              inside(further, [further.stack]) &&
              (within(further) || further.scrolls) &&
              back.seen.bottom === 812 &&
              within(back) &&
              back.notice.bottom > zoomed.notice.bottom,
            zoomed,
            further,
            back,
          };
        } finally {
          await cdp
            .send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
            .catch(() => {});
          await cdp.detach().catch(() => {});
        }
      }),
    );
    results.push(
      await attemptOn(errors, 'notices-dialog-closed-by-css', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(origin + '/?screen=notices');
        await page.getByLabel('New item', { exact: true }).waitFor();
        const runs = {};
        for (const [property, value] of [
          ['display', 'none'],
          ['visibility', 'hidden'],
        ]) {
          // The app's own dialog, kept mounted and closed through a style.
          await page.evaluate(() => {
            const dialog = document.createElement('div');
            dialog.id = 'css-dialog';
            dialog.setAttribute('role', 'dialog');
            dialog.setAttribute('aria-modal', 'true');
            dialog.textContent = 'Edit';
            document.body.append(dialog);
          });
          const text = `Not synchronised (${property}).`;
          await call('show', { key: property, severity: 'error', text });
          await page.waitForTimeout(300);
          const during = await measure();
          await page.evaluate(
            ([property, value]) =>
              (document.getElementById('css-dialog').style[property] = value),
            [property, value],
          );
          // No resize and no observed attribute: the host looks again.
          await toast.filter({ hasText: text }).waitFor({ timeout: 2000 });
          await settle(page);
          const after = await measure();
          runs[property] = {
            during: during.items.length,
            after: after.items.length,
            announced: after.assertive.filter((t) => t === text).length,
          };
          await call('dismiss', property);
          await page.evaluate(() =>
            document.getElementById('css-dialog').remove(),
          );
        }
        // Opened and closed again through a class on a wrapper, as an
        // overlay library does: the stack waits while it is open.
        await page.evaluate(() => {
          const style = document.createElement('style');
          style.textContent = '.css-overlay-closed { display: none; }';
          const wrapper = document.createElement('div');
          wrapper.id = 'css-overlay';
          wrapper.className = 'css-overlay-closed';
          wrapper.innerHTML =
            '<div role="dialog" aria-modal="true">Filter</div>';
          document.head.append(style);
          document.body.append(wrapper);
        });
        const brief = 'Filters saved.';
        await call('show', { key: 'filters', text: brief });
        const item = toast.filter({ hasText: brief });
        await item.waitFor();
        await page.waitForTimeout(100);
        await page.evaluate(() =>
          document
            .getElementById('css-overlay')
            .classList.remove('css-overlay-closed'),
        );
        // Well before its 6 second timer could hide it.
        const waited = await item
          .waitFor({ state: 'hidden', timeout: 1000 })
          .then(
            () => true,
            () => false,
          );
        await page.evaluate(() =>
          document
            .getElementById('css-overlay')
            .classList.add('css-overlay-closed'),
        );
        const back = await item.waitFor({ timeout: 2000 }).then(
          () => true,
          () => false,
        );
        await page.evaluate(() =>
          document.getElementById('css-overlay').remove(),
        );
        // A modal without a box of its own (`display: contents`) around its
        // visible panel covers the page as well.
        await call('dismiss', 'filters');
        await page.evaluate(() => {
          const contents = document.createElement('div');
          contents.id = 'contents-dialog';
          contents.setAttribute('role', 'dialog');
          contents.setAttribute('aria-modal', 'true');
          contents.style.display = 'contents';
          contents.innerHTML =
            '<div style="position:fixed;inset:20%;background:Canvas">Sort</div>';
          document.body.append(contents);
        });
        const sorted = 'Sorted by name.';
        await call('show', { key: 'sorted', text: sorted });
        await page.waitForTimeout(300);
        const behind = (await measure()).items.filter((i) =>
          i.text.includes(sorted),
        ).length;
        await page.evaluate(() =>
          document.getElementById('contents-dialog').remove(),
        );
        const shownAfter = await toast
          .filter({ hasText: sorted })
          .waitFor({ timeout: 2000 })
          .then(
            () => true,
            () => false,
          );
        return {
          pass:
            Object.values(runs).every(
              (run) =>
                run.during === 0 && run.after === 1 && run.announced === 1,
            ) &&
            waited &&
            back &&
            behind === 0 &&
            shownAfter,
          runs,
          waited,
          back,
          behind,
          shownAfter,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'notices-composer-moves', async () => {
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(origin + '/?screen=notices');
        await page.getByLabel('New item', { exact: true }).waitFor();
        await call('update', true);
        await toast.first().waitFor();
        await settle(page);
        const before = await measure();
        // Moved up through its style alone, without resizing.
        await page
          .locator('form[data-sempods-notices-avoid]')
          .evaluate((form) => (form.style.bottom = '80px'));
        await page.waitForTimeout(150);
        await settle(page);
        const after = await measure();
        return {
          pass:
            aboveComposer(before) &&
            after.composer.top < before.composer.top - 70 &&
            aboveComposer(after) &&
            inside(after),
          before,
          after,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'notices-gate-ignores-page-zones', async () => {
        await page.setViewportSize({ width: 667, height: 375 });
        await fetch(origin + '/__reset');
        await page.goto(origin + '/?screen=notices&gate');
        const gate = page.locator('dialog[data-sempods-ui="gate"]');
        await gate.getByRole('button', { name: 'Sign in' }).waitFor();
        // A tall composer behind the gate, marked for the page's stack.
        await page
          .locator('form[data-sempods-notices-avoid]')
          .evaluate((form) => (form.style.paddingTop = '274px'));
        await settle(page);
        // The gate is open and nothing waits: no host looks each frame.
        const queries = await page.evaluate(async () => {
          let count = 0;
          const original = window.Document.prototype.querySelectorAll;
          window.Document.prototype.querySelectorAll = function (...args) {
            count++;
            return original.apply(this, args);
          };
          await new Promise((done) => setTimeout(done, 1000));
          window.Document.prototype.querySelectorAll = original;
          return count;
        });
        await call('update', true);
        const inGate = gate.locator('[data-placement="gate"] li');
        await inGate.first().waitFor();
        await settle(page);
        const list = await gate
          .locator('[data-placement="gate"] ul')
          .evaluate((ul) => ({
            height: ul.clientHeight,
            content: ul.scrollHeight,
            composer: document
              .querySelector('form[data-sempods-notices-avoid]')
              .getBoundingClientRect().height,
          }));
        return {
          pass:
            queries < 10 &&
            list.composer > 300 &&
            list.height > 60 &&
            list.content <= list.height + 1,
          queries,
          list,
        };
      }),
    );
    for (const height of [812, 560])
      results.push(
        await attemptOn(
          errors,
          `notices-before-sign-in-${height}`,
          async () => {
            await page.setViewportSize({ width: 375, height });
            await fetch(origin + '/__reset');
            await page.goto(origin + '/?screen=notices&gate');
            const gate = page.locator('dialog[data-sempods-ui="gate"]');
            const signIn = gate.getByRole('button', { name: 'Sign in' });
            await signIn.waitFor();
            const focusBefore = await page.evaluate(
              () => document.activeElement?.outerHTML.slice(0, 80) ?? '',
            );
            await call('update', true);
            const inGate = gate.locator('[data-placement="gate"] li');
            await inGate.first().waitFor();
            await settle(page);
            await signIn.scrollIntoViewIfNeeded();
            const box = await signIn.boundingBox();
            const state = await page.evaluate(
              ([x, y]) => {
                const gate = document.querySelector(
                  'dialog[data-sempods-ui="gate"]',
                );
                const list = gate.querySelector('[data-placement="gate"] li');
                const r = list.getBoundingClientRect();
                return {
                  clear: Boolean(
                    document.elementFromPoint(x, y)?.closest('button'),
                  ),
                  notice: { top: r.top, bottom: r.bottom },
                  height: innerHeight,
                  reserved: parseFloat(getComputedStyle(gate).paddingBottom),
                  outside: document.querySelectorAll(
                    '[data-sempods-ui="notices"]:not([data-placement]) li',
                  ).length,
                  announced: [
                    ...gate.querySelectorAll(
                      '[data-placement="gate"] [role="status"] p',
                    ),
                  ].map((p) => p.textContent),
                  focus: document.activeElement?.outerHTML.slice(0, 80) ?? '',
                };
              },
              [box.x + box.width / 2, box.y + box.height / 2],
            );
            // Escape on the notice keeps the focus inside the modal gate;
            // the app's focus target behind it is inert.
            await inGate.first().getByRole('button', { name: 'OK' }).focus();
            await page.keyboard.press('Escape');
            const dismissed = await gone(inGate);
            await page.waitForTimeout(100);
            const staysInGate = await gate.evaluate((element) =>
              element.contains(document.activeElement),
            );
            return {
              pass:
                state.clear &&
                state.notice.bottom <= state.height + 0.5 &&
                state.reserved > 0 &&
                state.outside === 0 &&
                state.announced.length === 1 &&
                state.announced[0] === update &&
                state.focus === focusBefore &&
                dismissed &&
                staysInGate,
              state,
              dismissed,
              staysInGate,
              engine,
            };
          },
        ),
      );
  } finally {
    await page.emulateMedia({ colorScheme: null, reducedMotion: null });
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * The SDK editor's actions in a routed `ScreenDialog` (the README's task
 * dialog) and in the compact `Dialog` (the README's quick edit), in German
 * (#401): with long labels, one an unbroken word (`labels=long`), at 1280,
 * 375 and 320px, and with the default labels at 1280 and 320px, where
 * Delete shares its row with the next action at 1280px. For a task and for a missing one, whose blocked editor
 * offers Check again with Delete and Save disabled: Delete first, then Check
 * again when blocked, Cancel and Save last in the DOM; Delete at the row's
 * start, Save at its end, at least 24px between Delete and an action beside
 * it; actions in reading order, 44px targets with room for their focus rings
 * inside the dialog, every label line inside its button and no element
 * between the editor and the dialog wider than its box.
 */
async function editorFooter({ browser, origin }) {
  const { context, page, errors } = await newPage(browser);
  const results = [];
  const sets = {
    long: {
      remove: 'Diese Aufgabe endgültig aus dem Pod löschen',
      refresh: 'Noch einmal beim Pod nachsehen',
      cancel: 'Abbrechen und Bearbeitung schließen',
      save: 'Aufgabenänderungsspeicherungsbestätigung',
    },
    default: {
      remove: 'Löschen',
      refresh: 'Erneut prüfen',
      cancel: 'Abbrechen',
      save: 'Speichern',
    },
  };
  const order = {
    ready: ['remove', 'cancel', 'save'],
    blocked: ['remove', 'refresh', 'cancel', 'save'],
  };
  const disabled = {
    ready: [false, false, true],
    blocked: [true, false, false, true],
  };
  const layouts = [
    ['long', 1280],
    ['long', 375],
    ['long', 320],
    ['default', 1280],
    ['default', 320],
  ];
  const { at } = plumberTask(origin);
  const missing = `/tasks/${Buffer.from(origin + '/alice/tasks/missing', 'utf8').toString('base64url')}`;
  try {
    await signIn(page, origin);
    for (const kind of ['screen', 'compact'])
      results.push(
        await attempt(`editor-footer-${kind}`, async () => {
          const dialog = page.getByRole('dialog', {
            name: kind === 'screen' ? 'Details' : 'Umbenennen',
          });
          const cases = [];
          try {
            for (const state of ['ready', 'blocked'])
              for (const [set, width] of layouts) {
                const labels = sets[set];
                await page.setViewportSize({ width, height: 800 });
                await page.goto(
                  origin +
                    (state === 'ready' ? at : missing) +
                    `?lang=de${set === 'long' ? '&labels=long' : ''}${kind === 'compact' ? '&dialog=compact' : ''}`,
                );
                await dialog
                  .getByRole('button', {
                    name: state === 'ready' ? labels.save : labels.refresh,
                    exact: true,
                  })
                  .waitFor();
                await settle(page);
                const m = await dialog.evaluate((host) => {
                  const editor = host.querySelector(
                    '[data-sempods-ui="editor"]',
                  );
                  const row = editor.querySelector(':scope > .sp-sdk-actions');
                  const frame = host.getBoundingClientRect();
                  // The actions' content box: in the ScreenDialog the row is
                  // the dialog's footer, padded by the dialog's gutter (#428).
                  const rowStyle = getComputedStyle(row);
                  const outer = row.getBoundingClientRect();
                  const box = {
                    top: outer.top,
                    bottom: outer.bottom,
                    left: outer.left + parseFloat(rowStyle.paddingLeft),
                    right: outer.right - parseFloat(rowStyle.paddingRight),
                  };
                  // How far that footer reaches past the editor's right edge.
                  const bleed = Math.max(0, -parseFloat(rowStyle.marginRight));
                  const within = (r, f, pad = 0) =>
                    r.left - pad >= f.left - 0.5 &&
                    r.right + pad <= f.right + 0.5 &&
                    r.top - pad >= f.top - 0.5 &&
                    r.bottom + pad <= f.bottom + 0.5;
                  const buttons = [...row.querySelectorAll(':scope > button')];
                  const rects = buttons.map((b) => b.getBoundingClientRect());
                  const spilled = [];
                  for (const button of buttons) {
                    const range = document.createRange();
                    range.selectNodeContents(button);
                    const own = button.getBoundingClientRect();
                    for (const line of range.getClientRects())
                      if (!within(line, own))
                        spilled.push(button.textContent.slice(0, 24));
                  }
                  // Every box from the editor up to the dialog holds its content.
                  const wider = [];
                  for (
                    let el = editor;
                    el && el !== host.parentElement;
                    el = el.parentElement
                  )
                    if (
                      el.scrollWidth >
                      el.clientWidth + (el === editor ? bleed : 0) + 0.5
                    )
                      wider.push(el.tagName + '.' + el.className.slice(0, 40));
                  const [remove] = rects;
                  const save = rects.at(-1);
                  const sameRow = (a, b) => Math.abs(a.top - b.top) < 1;
                  const beside = rects[1] && sameRow(remove, rects[1]);
                  return {
                    labels: buttons.map((b) => b.textContent),
                    disabled: buttons.map((b) => b.disabled),
                    targets: rects.map((r) => [
                      Math.round(r.width),
                      Math.round(r.height),
                    ]),
                    sized: rects.every((r) => r.width >= 44 && r.height >= 44),
                    // The SDK's focus outline: 2px, 3px outside the button.
                    rings: rects.every((r) => within(r, frame, 5)),
                    rowInside: within(outer, frame),
                    removeAtStart: Math.abs(remove.left - box.left) < 0.5,
                    saveAtEnd: Math.abs(save.right - box.right) < 0.5,
                    beside,
                    apart: !beside || rects[1].left - remove.right >= 23.5,
                    inOrder: rects.every(
                      (r, i) =>
                        i === 0 ||
                        (sameRow(rects[i - 1], r)
                          ? rects[i - 1].right <= r.left
                          : rects[i - 1].bottom <= r.top + 0.5),
                    ),
                    spilled,
                    wider,
                    noSideScroll:
                      document.documentElement.scrollWidth <= innerWidth,
                  };
                });
                cases.push({ state, set, width, ...m });
              }
          } finally {
            await page.setViewportSize({ width: 1280, height: 800 });
          }
          return {
            pass:
              cases.length === 10 &&
              cases.every(
                (c) =>
                  c.labels.join('|') ===
                    order[c.state].map((key) => sets[c.set][key]).join('|') &&
                  c.disabled.join() === disabled[c.state].join() &&
                  // Default labels beside Delete on the desktop: set apart.
                  (c.set === 'long' || c.width !== 1280 || c.beside) &&
                  c.sized &&
                  c.rings &&
                  c.rowInside &&
                  c.removeAtStart &&
                  c.saveAtEnd &&
                  c.apart &&
                  c.inOrder &&
                  c.spilled.length === 0 &&
                  c.wider.length === 0 &&
                  c.noSideScroll,
              ),
            cases,
          };
        }),
      );
  } finally {
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * Rows renamed in place on `?screen=rename` (#394): the README's shopping
 * list with `InlineTextEdit` and the row's `useFieldUpdate` command, and with
 * `&shape=menu` the second shape, renamed from a row's menu. Keyboard and
 * pointer, a touch tap beside the field, dismissal and resumption of a
 * parked draft, an invalid name, a denied write, a change on the Pod, a slow
 * save and where the focus goes after it, read-only access, German names
 * and narrow widths.
 */
async function rename({ browser, origin, engine }) {
  const results = [];
  const tab = tabKey(engine);
  const NEWSLETTER = 'Draft the club newsletter';
  const BOOKS = 'Return the library books';
  const work = origin + '/alice/_system/contexts/work';
  const resource = (n) =>
    `${origin}/alice/_system/resources/${Buffer.from(
      `${origin}/alice/tasks/${n}`,
    ).toString('base64url')}?context=${encodeURIComponent(work)}`;
  /** The stored title of the fixture's task `n`. */
  const title = async (n) =>
    (await storedTasks(origin)).find(
      (t) =>
        t.context === work && t.body['@id'] === `${origin}/alice/tasks/${n}`,
    )?.body['https://schema.org/name'][0]['@value'];
  /** Another client renames task `n` on the Pod. */
  const renameOnPod = async (n, name) => {
    const etag = (await fetch(resource(n))).headers.get('etag');
    await fetch(resource(n), {
      method: 'PATCH',
      headers: { 'if-match': etag, 'content-type': 'application/json' },
      body: JSON.stringify({ 'https://schema.org/name': [{ '@value': name }] }),
    });
  };
  const open = async (
    page,
    address = '/?screen=rename',
    ready = /^(Rename|Umbenennen): /,
  ) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await fetch(origin + '/__reset');
    await page.goto(origin + address);
    await page
      .getByRole('button', { name: ready })
      .first()
      .waitFor({ timeout: 15000 });
  };
  const signedIn = async (page, address = '/?screen=rename') => {
    await signIn(page, origin, address, { choose: false });
    await chooser(page).selectOption({ label: 'work' });
    await page
      .getByRole('button', { name: /^(Rename|Umbenennen): / })
      .first()
      .waitFor({ timeout: 15000 });
  };
  const field = (page) => page.locator('[data-sempods-ui=inline-text-edit]');
  const input = (page) => field(page).getByRole('textbox');
  const trigger = (page, name) =>
    page.getByRole('button', { name: new RegExp(`^Rename: ${name}`) });
  /** The PATCH requests the page sends from now on. */
  const patches = (page) => {
    const sent = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH') sent.push(r.url());
    });
    return sent;
  };
  const focused = (page) =>
    page.evaluate(
      () =>
        document.activeElement?.getAttribute('aria-label') ||
        document.activeElement?.textContent?.trim() ||
        document.activeElement?.tagName,
    );

  /** Polls until `ready` (at most 15s): slow engines settle late. */
  const until = async (page, ready) => {
    for (let end = Date.now() + 15000; Date.now() < end;) {
      if (await ready()) return true;
      await page.waitForTimeout(50);
    }
    return false;
  };
  /** Back in the tab: the list reads again. */
  const visible = (page) =>
    page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const TODAY = 'Return the library books today';
  const TONIGHT = 'Return the library books tonight';
  /** The notice of a name the list reads changed elsewhere, in the field. */
  const renamed = (page, name) =>
    field(page).getByText(`Renamed elsewhere to “${name}”.`);
  /**
   * Continues a rename from the newer name, then saves it: false when there
   * is no newer name to continue from or the field stays open.
   */
  const continueAndSave = async (page) => {
    const offered = await field(page)
      .getByRole('button', { name: 'Continue with my name' })
      .click({ timeout: 5000 })
      .then(
        () => true,
        () => false,
      );
    if (!offered) return false;
    const editable = await until(page, () => input(page).isEditable());
    await input(page).press('Enter');
    return editable && (await gone(field(page), 15000));
  };

  const { context, page, errors } = await newPage(browser);
  const sent = patches(page);
  try {
    await signedIn(page);
    results.push(
      await attemptOn(errors, 'keyboard-rename-returns-focus', async () => {
        await trigger(page, NEWSLETTER).focus();
        await page.keyboard.press('Enter');
        await input(page).waitFor();
        const selected = await input(page).evaluate(
          (el) =>
            el.selectionStart === 0 && el.selectionEnd === el.value.length,
        );
        const name = await input(page).getAttribute('aria-label');
        await page.keyboard.type('Draft the newsletter');
        // Its own controls keep it open, forwards and back.
        await page.keyboard.press(tab);
        const onSave = await focused(page);
        await page.keyboard.press(tab);
        const onCancel = await focused(page);
        await page.keyboard.press(`Shift+${tab}`);
        await page.keyboard.press(`Shift+${tab}`);
        const back = await focused(page);
        const openAfterTabs = await field(page).isVisible();
        await page.keyboard.press('Enter');
        const closed = await gone(field(page));
        const focus = await focusUntil(
          page,
          /^Rename: Draft the newsletter$/,
          focused,
        );
        const stored = await title(2);
        return {
          pass:
            selected &&
            name === `Rename: ${NEWSLETTER}` &&
            onSave === 'Save' &&
            onCancel === 'Cancel' &&
            back === `Rename: ${NEWSLETTER}` &&
            openAfterTabs &&
            closed &&
            focus === 'Rename: Draft the newsletter' &&
            stored === 'Draft the newsletter',
          selected,
          name,
          onSave,
          onCancel,
          back,
          focus,
          stored,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'escape-cancels-without-writing', async () => {
        await open(page);
        const before = sent.length;
        await trigger(page, BOOKS).click();
        await input(page).waitFor();
        await page.keyboard.type('Return the books');
        await page.keyboard.press('Escape');
        const closed = await gone(field(page));
        const focus = await focusUntil(page, /^Rename: /, focused);
        return {
          pass:
            closed &&
            focus === `Rename: ${BOOKS}` &&
            sent.length === before &&
            (await title(4)) === BOOKS,
          focus,
          writes: sent.length - before,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'dismiss-parks-and-resumes', async () => {
        await open(page);
        const before = sent.length;
        await trigger(page, BOOKS).click();
        await input(page).waitFor();
        await page.keyboard.type('Return the books');
        // A press between its buttons, on the field itself, keeps it open.
        const save = await field(page)
          .getByRole('button', { name: 'Save' })
          .boundingBox();
        await page.mouse.click(
          save.x + save.width + 4,
          save.y + save.height / 2,
        );
        await page.waitForTimeout(100);
        const openAfterInside = await field(page).isVisible();
        const typing = await focused(page);
        // A press beside it, on text that takes no focus.
        await page.getByRole('heading', { name: 'Konsum' }).click();
        const closed = await gone(field(page));
        const parked = await trigger(page, BOOKS).getAttribute('aria-label');
        const badge = await page
          .getByText('Not saved', { exact: true })
          .count();
        await trigger(page, BOOKS).click();
        const resumed = await input(page).inputValue();
        // Tab past it dismisses as well.
        await page.keyboard.press(tab);
        await page.keyboard.press(tab);
        await page.keyboard.press(tab);
        const closedByTab = await gone(field(page));
        const stillParked = await page
          .getByText('Not saved', { exact: true })
          .count();
        // Cancel drops the parked draft.
        await trigger(page, BOOKS).click();
        await page.getByRole('button', { name: 'Cancel' }).click();
        const dropped = await page
          .getByText('Not saved', { exact: true })
          .count();
        return {
          pass:
            openAfterInside &&
            closed &&
            parked === `Rename: ${BOOKS} (Not saved)` &&
            badge === 1 &&
            resumed === 'Return the books' &&
            closedByTab &&
            stillParked === 1 &&
            dropped === 0 &&
            sent.length === before &&
            (await title(4)) === BOOKS,
          openAfterInside,
          typing,
          parked,
          resumed,
          closedByTab,
          writes: sent.length - before,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'parked-draft-guards-the-list', async () => {
        await open(page);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        await page.getByRole('heading', { name: 'Konsum' }).click();
        await gone(field(page));
        // Changing the list asks about the parked name.
        await page.getByRole('button', { name: 'Switch list' }).click();
        const asked = await shown(page.getByRole('alertdialog'), 3000);
        if (asked) await answerLeave(page, 'keep');
        const kept = await page.getByText('Not saved', { exact: true }).count();
        return { pass: asked && kept === 1, asked, kept };
      }),
    );
    results.push(
      await attemptOn(errors, 'removed-row-leaves-no-guard', async () => {
        await open(page);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        // Ticking is a press beside the field: it parks the name.
        await page
          .getByRole('checkbox', { name: `Bought: ${BOOKS}` })
          .locator('xpath=ancestor::label[1]')
          .click();
        await gone(field(page));
        await page.getByRole('button', { name: `Delete: ${BOOKS}` }).click();
        await page
          .getByRole('alertdialog')
          .getByRole('button', { name: 'Delete' })
          .click();
        await gone(page.getByRole('button', { name: `Delete: ${BOOKS}` }));
        // Its parked name has nothing left to rename: no question.
        await page.getByRole('button', { name: 'Switch list' }).click();
        const asked = await shown(page.getByRole('alertdialog'), 2000);
        if (asked) await answerLeave(page, 'keep');
        // Back to the first list for the next checks.
        await page.getByRole('button', { name: 'Switch list' }).click();
        await trigger(page, NEWSLETTER).waitFor();
        return { pass: !asked, asked };
      }),
    );
    results.push(
      await attemptOn(errors, 'lost-read-access-keeps-the-guard', async () => {
        await open(page);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        await page.getByRole('heading', { name: 'Konsum' }).click();
        await gone(field(page));
        // The list may no longer be read: its items go, the draft stays.
        await page.route('**/_system/contexts', async (route) => {
          const body = await (await route.fetch()).json();
          for (const key of [
            'https://schema.sempods.org/readableContext',
            'https://schema.sempods.org/writableContext',
            'http://www.w3.org/ns/sparql-service-description#namedGraph',
          ])
            body[key] = [];
          await route.fulfill({ json: body });
        });
        await page.getByRole('button', { name: 'Read access again' }).click();
        const unread = await gone(trigger(page, BOOKS), 15000);
        await page.getByRole('button', { name: 'Switch list' }).click();
        const asked = await shown(page.getByRole('alertdialog'), 3000);
        if (asked) await answerLeave(page, 'keep');
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        return { pass: unread && asked, unread, asked };
      }),
    );
    /** Ticks a row: a press beside an open field, and a write that makes the list read again. */
    const tick = (name) =>
      page
        .getByRole('checkbox', { name: `Bought: ${name}` })
        .locator('xpath=ancestor::label[1]')
        .click();
    results.push(
      await attemptOn(errors, 'newer-name-is-reviewed-first', async () => {
        await open(page);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        // Another client renames it; the list reads it again meanwhile.
        await renameOnPod(4, TODAY);
        await tick(NEWSLETTER);
        await trigger(page, TODAY).waitFor({ timeout: 15000 });
        // The parked rename shows the newer name before anything is saved.
        await trigger(page, TODAY).click();
        const draft = await input(page).inputValue();
        const told = await shown(renamed(page, TODAY), 15000);
        const locked = !(await input(page).isEditable());
        await input(page).press('Enter');
        await page.waitForTimeout(300);
        const kept = await title(4);
        const saved = await continueAndSave(page);
        const after = await title(4);
        return {
          pass:
            draft === 'Return the books' &&
            told &&
            locked &&
            kept === TODAY &&
            saved &&
            after === 'Return the books',
          draft,
          told,
          locked,
          kept,
          saved,
          after,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'tick-keeps-the-parked-rename', async () => {
        await open(page);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        await page.getByRole('heading', { name: 'Konsum' }).click();
        await gone(field(page));
        // The same row's tick writes from the snapshot the rename started from.
        await tick(BOOKS);
        await page
          .getByRole('checkbox', { name: `Bought: ${BOOKS}`, checked: true })
          .waitFor({ timeout: 15000 });
        await page.waitForTimeout(500);
        await trigger(page, BOOKS).click();
        const editable = await input(page).isEditable();
        const draft = await input(page).inputValue();
        await page.keyboard.press('Enter');
        const closed = await gone(field(page), 15000);
        const stored = await title(4);
        return {
          pass:
            editable &&
            draft === 'Return the books' &&
            closed &&
            stored === 'Return the books',
          editable,
          draft,
          closed,
          stored,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'tick-after-a-rename-elsewhere', async () => {
        await open(page);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        await page.getByRole('heading', { name: 'Konsum' }).click();
        await gone(field(page));
        // Renamed elsewhere, then this row's tick: it compares only `done`.
        await renameOnPod(4, TODAY);
        await tick(BOOKS);
        await trigger(page, TODAY).waitFor({ timeout: 15000 });
        await trigger(page, TODAY).click();
        const draft = await input(page).inputValue();
        const told = await shown(renamed(page, TODAY), 15000);
        const saved = await continueAndSave(page);
        const after = await title(4);
        return {
          pass:
            draft === 'Return the books' &&
            told &&
            saved &&
            after === 'Return the books',
          draft,
          told,
          saved,
          after,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'checked-version-binds-the-save', async () => {
        let step = 'conflict';
        try {
          await open(page);
          await trigger(page, BOOKS).click();
          await page.keyboard.type('Return the books');
          await renameOnPod(4, TODAY);
          await page.keyboard.press('Enter');
          step = 'check';
          const check = field(page).getByRole('button', {
            name: 'Check current version',
          });
          await until(page, () => check.isEnabled());
          await check.click({ timeout: 15000 });
          const acknowledge = field(page).getByRole('button', {
            name: 'I have checked the pod',
          });
          await until(page, () => acknowledge.isEnabled());
          // Renamed again after the check, and the list reads that.
          step = 'renamed again';
          await renameOnPod(4, TONIGHT);
          const read = await until(page, async () => {
            await visible(page);
            return (
              (await input(page).getAttribute('aria-label')) ===
              `Rename: ${TONIGHT}`
            );
          });
          step = 'acknowledge';
          await acknowledge.click({ timeout: 15000 });
          // The check compared the first rename: the second is shown too.
          const told = await shown(renamed(page, TONIGHT), 15000);
          const locked = !(await input(page).isEditable());
          await input(page).press('Enter');
          await page.waitForTimeout(300);
          const kept = await title(4);
          step = 'continue';
          const saved = await continueAndSave(page);
          const after = await title(4);
          return {
            pass:
              read &&
              told &&
              locked &&
              kept === TONIGHT &&
              saved &&
              after === 'Return the books',
            read,
            told,
            locked,
            kept,
            saved,
            after,
          };
        } catch (error) {
          throw new Error(`${step}: ${error.message}`, { cause: error });
        }
      }),
    );
    results.push(
      await attemptOn(errors, 'reopened-after-a-save', async () => {
        await open(page);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        // The list's read after the save is held.
        let release;
        const held = new Promise((resolve) => (release = resolve));
        await page.route('**/sparql/query**', async (route) => {
          await held;
          await route.fallback().catch(() => {});
        });
        await page.keyboard.press('Enter');
        await gone(field(page), 15000);
        await trigger(page, 'Return the books').click();
        const value = await input(page).inputValue();
        release();
        const editable = await until(page, () => input(page).isEditable());
        await input(page).press('Escape');
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        return {
          pass: value === 'Return the books' && editable,
          value,
          editable,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'failed-read-keeps-the-way-out', async () => {
        await open(page);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        await page.getByRole('heading', { name: 'Konsum' }).click();
        await gone(field(page));
        await renameOnPod(4, TODAY);
        await tick(NEWSLETTER);
        await trigger(page, TODAY).waitFor({ timeout: 15000 });
        await trigger(page, TODAY).click();
        await shown(renamed(page, TODAY), 15000);
        // The next read fails: the rows stay, and so does the way out.
        await page.route('**/sparql/query**', (route) =>
          route.fulfill({ status: 500, body: '' }),
        );
        await visible(page);
        const retry = await shown(
          page.getByRole('button', { name: 'Try again' }),
          15000,
        );
        const told = await shown(renamed(page, TODAY), 3000);
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        const saved = await continueAndSave(page);
        const after = await title(4);
        return {
          pass: retry && told && saved && after === 'Return the books',
          retry,
          told,
          saved,
          after,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'padded-name-is-unchanged', async () => {
        const PADDED = ` ${BOOKS} `;
        await open(page);
        await renameOnPod(4, PADDED);
        await tick(NEWSLETTER);
        // Names match without their spaces: wait for the padded text.
        const name = trigger(page, BOOKS);
        const read = await until(
          page,
          async () =>
            (await name.evaluate((b) => b.firstChild?.textContent)) === PADDED,
        );
        const before = sent.length;
        // Opened and saved untouched: nothing is written.
        await name.click();
        await input(page).press('Enter');
        const closed = await gone(field(page), 15000);
        const written = sent.length - before;
        // Opened and left untouched: nothing is parked or guarded.
        await name.click();
        await input(page).waitFor();
        await page.getByRole('heading', { name: 'Konsum' }).click();
        await gone(field(page));
        const label = await name.getAttribute('aria-label');
        await page.getByRole('button', { name: 'Switch list' }).click();
        const asked = await shown(page.getByRole('alertdialog'), 2000);
        if (asked) await answerLeave(page, 'keep');
        else {
          await page.getByRole('button', { name: 'Switch list' }).click();
          await name.waitFor();
        }
        const stored = await title(4);
        return {
          pass:
            read &&
            closed &&
            written === 0 &&
            !label?.includes('Not saved') &&
            !asked &&
            stored === PADDED,
          read,
          closed,
          written,
          label,
          asked,
          stored,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'skipped-row-keeps-the-guard', async () => {
        await open(page);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        await page.getByRole('heading', { name: 'Konsum' }).click();
        await gone(field(page));
        // Its name is cleared elsewhere: the list skips it, it still exists.
        await renameOnPod(4, '');
        await tick(NEWSLETTER);
        const skipped = await gone(trigger(page, BOOKS), 15000);
        await page.getByRole('button', { name: 'Switch list' }).click();
        const asked = await shown(page.getByRole('alertdialog'), 3000);
        if (asked) await answerLeave(page, 'keep');
        // Switched without asking: back to the first list for the next checks.
        else {
          await page.getByRole('button', { name: 'Switch list' }).click();
          await trigger(page, NEWSLETTER).waitFor();
        }
        return { pass: skipped && asked, skipped, asked };
      }),
    );
    results.push(
      await attemptOn(errors, 'untouched-dismissal-parks-nothing', async () => {
        await open(page);
        await trigger(page, BOOKS).click();
        await input(page).waitFor();
        await page.getByRole('heading', { name: 'Konsum' }).click();
        await gone(field(page));
        await renameOnPod(4, 'Return the library books today');
        await tick(NEWSLETTER);
        await trigger(page, 'Return the library books today').waitFor({
          timeout: 15000,
        });
        const label = await trigger(
          page,
          'Return the library books today',
        ).getAttribute('aria-label');
        await trigger(page, 'Return the library books today').click();
        const value = await input(page).inputValue();
        await page.keyboard.press('Escape');
        return {
          pass:
            label === 'Rename: Return the library books today' &&
            value === 'Return the library books today',
          label,
          value,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'empty-name-is-invalid', async () => {
        await open(page);
        const before = sent.length;
        await trigger(page, BOOKS).click();
        await page.keyboard.press('Delete');
        await page.keyboard.press('Enter');
        const alert = field(page).getByRole('alert');
        const text = await alert.textContent();
        const invalid = await input(page).getAttribute('aria-invalid');
        const described = await input(page).evaluate(
          (el) =>
            document.getElementById(el.getAttribute('aria-describedby') ?? '')
              ?.textContent,
        );
        const stays = await field(page).isVisible();
        await page.keyboard.type('Return the books');
        const cleared = await alert.count();
        return {
          pass:
            text === 'Enter a name.' &&
            invalid === 'true' &&
            described === 'Enter a name.' &&
            stays &&
            cleared === 0 &&
            sent.length === before,
          text,
          invalid,
          described,
          cleared,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'denied-write-keeps-the-draft', async () => {
        await open(page);
        await page.route('**/_system/resources/**', (route) =>
          route.request().method() === 'PATCH'
            ? route.fulfill({ status: 403, body: '{}' })
            : route.continue(),
        );
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        await page.keyboard.press('Enter');
        const notice = field(page).getByText(
          'The change was not saved. Check access and try again.',
        );
        const told = await shown(notice);
        const draft = await input(page).inputValue();
        const editable = await input(page).isEditable();
        const stored = await title(4);
        await page.unroute('**/_system/resources/**');
        // Trying again is the person's choice; it is sent once more.
        await input(page).press('Enter');
        const closed = await gone(field(page));
        const after = await title(4);
        return {
          pass:
            told &&
            draft === 'Return the books' &&
            editable &&
            stored === BOOKS &&
            closed &&
            after === 'Return the books',
          told,
          draft,
          editable,
          stored,
          after,
        };
      }),
    );
    results.push(
      await attemptOn(
        errors,
        'change-on-the-pod-is-checked-first',
        async () => {
          // The step that runs, so that a timeout names its wait.
          let step = 'open';
          try {
            await open(page);
            await trigger(page, BOOKS).click();
            await page.keyboard.type('Return the books');
            await renameOnPod(4, 'Return the library books today');
            await page.keyboard.press('Enter');
            step = 'conflict notice';
            const told = await shown(
              field(page).getByText(
                'The pod has changed. Compare before continuing.',
              ),
              15000,
            );
            const locked = !(await input(page).isEditable());
            const saveOff = await field(page)
              .getByRole('button', { name: 'Save' })
              .isDisabled();
            // Its notice's controls are part of the field.
            step = 'check';
            const check = field(page).getByRole('button', {
              name: 'Check current version',
            });
            await until(page, () => check.isEnabled());
            await check.click({ timeout: 15000 });
            step = 'acknowledge';
            const acknowledge = field(page).getByRole('button', {
              name: 'I have checked the pod',
            });
            await until(page, () => acknowledge.isEnabled());
            await acknowledge.click({ timeout: 15000 });
            const openAfterCheck = await field(page).isVisible();
            // The current name is read again; the draft stays and is saved
            // on it.
            step = 'editable again';
            await until(page, () => input(page).isEditable());
            const label = await input(page).getAttribute('aria-label');
            const draft = await input(page).inputValue();
            step = 'save';
            await input(page).press('Enter');
            const closed = await gone(field(page), 15000);
            const after = await title(4);
            return {
              pass:
                told &&
                locked &&
                saveOff &&
                openAfterCheck &&
                label === 'Rename: Return the library books today' &&
                draft === 'Return the books' &&
                closed &&
                after === 'Return the books',
              told,
              locked,
              saveOff,
              openAfterCheck,
              label,
              draft,
              after,
            };
          } catch (error) {
            throw new Error(`${step}: ${error.message}`, { cause: error });
          }
        },
      ),
    );
    const slow = async (hold) => {
      let release;
      const held = new Promise((resolve) => (release = resolve));
      await page.route('**/_system/resources/**', async (route) => {
        if (route.request().method() === 'PATCH') await held;
        await route.fallback().catch(() => {});
      });
      return async () => {
        await page.waitForTimeout(hold);
        release();
      };
    };
    results.push(
      await attemptOn(errors, 'slow-save-returns-focus', async () => {
        await open(page);
        const finish = await slow(1500);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        await page.keyboard.press('Enter');
        const save = field(page).getByRole('button', { name: 'Save' });
        await page.waitForTimeout(300);
        const pending = {
          busy: await field(page).getAttribute('aria-busy'),
          save: await save.getAttribute('data-pending'),
          locked: !(await input(page).isEditable()),
          cancelOff: await field(page)
            .getByRole('button', { name: 'Cancel' })
            .isDisabled(),
        };
        // Escape and a second Enter do nothing while it is pending.
        await page.keyboard.press('Escape');
        await page.keyboard.press('Enter');
        const stays = await field(page).isVisible();
        await finish();
        const closed = await gone(field(page));
        const focus = await focusUntil(
          page,
          /^Rename: Return the books$/,
          focused,
        );
        return {
          pass:
            pending.busy === 'true' &&
            pending.save === 'true' &&
            pending.locked &&
            pending.cancelOff &&
            stays &&
            closed &&
            focus === 'Rename: Return the books' &&
            (await title(4)) === 'Return the books',
          pending,
          stays,
          focus,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'slow-save-leaves-a-moved-focus', async () => {
        await open(page);
        const finish = await slow(1500);
        await trigger(page, BOOKS).click();
        await page.keyboard.type('Return the books');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(200);
        // The person moves on while it saves: the field waits for the write.
        await page.getByRole('button', { name: 'After the list' }).focus();
        await page.waitForTimeout(200);
        const waits = await field(page).isVisible();
        await finish();
        const closed = await gone(field(page));
        await page.waitForTimeout(200);
        const focus = await focused(page);
        const parked = await page
          .getByText('Not saved', { exact: true })
          .count();
        return {
          pass:
            waits &&
            closed &&
            focus === 'After the list' &&
            parked === 0 &&
            (await title(4)) === 'Return the books',
          waits,
          focus,
          parked,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'menu-shape-focus', async () => {
        await open(page, '/?screen=rename&shape=menu', / more$/);
        await page.getByRole('button', { name: `${BOOKS}: more` }).click();
        await page.getByRole('menuitem', { name: 'Rename' }).click();
        await input(page).waitFor();
        await settle(page);
        const afterMenu = await focusUntil(page, /^Rename: /, focused);
        const openAfterMenu = await field(page).isVisible();
        // This shape keeps a changed field open on a press beside it.
        await page.keyboard.type('Return the books');
        await page.getByRole('heading', { name: 'Focus' }).click();
        const keptOpen = await field(page).isVisible();
        if (keptOpen) await input(page).press('Escape');
        const closed = await gone(field(page));
        const focus = await focusUntil(page, /: more$/, focused);
        return {
          pass:
            afterMenu === `Rename: ${BOOKS}` &&
            openAfterMenu &&
            keptOpen &&
            closed &&
            focus === `${BOOKS}: more`,
          afterMenu,
          openAfterMenu,
          keptOpen,
          focus,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'menu-shape-keeps-a-newer-name', async () => {
        await open(page, '/?screen=rename&shape=menu', / more$/);
        await page.getByRole('button', { name: `${BOOKS}: more` }).click();
        await page.getByRole('menuitem', { name: 'Rename' }).click();
        await input(page).waitFor();
        await focusUntil(page, /^Rename: /, focused);
        await page.keyboard.type('Return the books');
        // Renamed elsewhere, and the list reads it while the field is open.
        await renameOnPod(4, TODAY);
        const read = await until(page, async () => {
          await visible(page);
          return (
            (await input(page).getAttribute('aria-label')) ===
            `Rename: ${TODAY}`
          );
        });
        const told = await shown(renamed(page, TODAY), 15000);
        await input(page).press('Enter');
        await page.waitForTimeout(300);
        const kept = await title(4);
        const saved = await continueAndSave(page);
        const after = await title(4);
        return {
          pass:
            read &&
            told &&
            kept === TODAY &&
            saved &&
            after === 'Return the books',
          read,
          told,
          kept,
          saved,
          after,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'menu-shape-keeps-each-draft', async () => {
        await open(page, '/?screen=rename&shape=menu', / more$/);
        await page.getByRole('button', { name: `${BOOKS}: more` }).click();
        await page.getByRole('menuitem', { name: 'Rename' }).click();
        await input(page).waitFor();
        await focusUntil(page, /^Rename: /, focused);
        await page.keyboard.type('Return the books');
        // Another row's rename opens beside the changed one.
        await page.getByRole('button', { name: `${NEWSLETTER}: more` }).click();
        await page.getByRole('menuitem', { name: 'Rename' }).click();
        const second = page.getByRole('textbox', {
          name: `Rename: ${NEWSLETTER}`,
        });
        await second.waitFor();
        const fields = await field(page).count();
        const first = await page
          .getByRole('textbox', { name: `Rename: ${BOOKS}` })
          .inputValue();
        await second.press('Escape');
        await page
          .getByRole('textbox', { name: `Rename: ${BOOKS}` })
          .press('Escape');
        return {
          pass: fields === 2 && first === 'Return the books',
          fields,
          first,
        };
      }),
    );
    results.push(
      await attemptOn(errors, 'german-names', async () => {
        await open(page, '/?screen=rename&lang=de');
        await page
          .getByRole('button', { name: `Umbenennen: ${BOOKS}` })
          .click();
        const names = {
          input: await input(page).getAttribute('aria-label'),
          save: await field(page)
            .getByRole('button', { name: 'Speichern' })
            .count(),
          cancel: await field(page)
            .getByRole('button', { name: 'Abbrechen' })
            .count(),
          bought: await page
            .getByRole('checkbox', { name: `Gekauft: ${BOOKS}` })
            .count(),
        };
        await page.keyboard.press('Delete');
        await page.keyboard.press('Enter');
        const error = await field(page).getByRole('alert').textContent();
        await page.keyboard.press('Escape');
        return {
          pass:
            names.input === `Umbenennen: ${BOOKS}` &&
            names.save === 1 &&
            names.cancel === 1 &&
            names.bought === 1 &&
            error === 'Gib einen Namen ein.',
          names,
          error,
        };
      }),
    );
  } finally {
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }

  // A phone: taps, 44px targets and narrow widths.
  for (const width of [320, 375]) {
    const phone = await newPage(browser, {
      viewport: { width, height: 740 },
      hasTouch: true,
      isMobile: engine !== 'firefox',
    });
    try {
      await signedIn(phone.page);
      results.push(
        await attemptOn(phone.errors, `touch-${width}`, async () => {
          const p = phone.page;
          await trigger(p, NEWSLETTER).tap();
          await input(p).waitFor();
          const boxes = await p.evaluate(() => {
            const el = document.querySelector(
              '[data-sempods-ui=inline-text-edit]',
            );
            return [...el.querySelectorAll('input, button')].map((c) => {
              const r = c.getBoundingClientRect();
              return { h: r.height, left: r.left, right: r.right };
            });
          });
          const overflow = await p.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          );
          // A tap on text beside it. Emulated touch moves the focus as a
          // desktop press does; iOS, where it does not, is not covered here
          // (the component's own test sends a press without a focus change).
          await p.getByRole('heading', { name: 'Konsum' }).tap();
          const closed = await gone(field(p));
          return {
            pass:
              boxes.length === 3 &&
              boxes.every(
                (b) => b.h >= 44 && b.left >= 0 && b.right <= width,
              ) &&
              overflow <= 0 &&
              closed,
            boxes,
            overflow,
            closed,
          };
        }),
      );
    } finally {
      results.push({
        id: `no-page-errors-${width}`,
        pass: phone.errors.length === 0,
        errors: phone.errors,
      });
      await phone.context.close();
    }
  }

  // Read-only: the list may be read but not written, so names are text.
  const reader = await newPage(browser);
  try {
    await reader.page.route('**/_system/contexts', async (route) => {
      const body = await (await route.fetch()).json();
      body['https://schema.org/writableContext'] = [];
      body['https://schema.sempods.org/writableContext'] = [];
      await route.fulfill({ json: body });
    });
    await signIn(reader.page, origin, '/?screen=rename', { choose: false });
    await chooser(reader.page).selectOption({ label: 'work' });
    results.push(
      await attemptOn(reader.errors, 'read-only-shows-names', async () => {
        const p = reader.page;
        await p.getByText(BOOKS, { exact: true }).waitFor({ timeout: 15000 });
        const triggers = await p
          .getByRole('button', { name: /^Rename: / })
          .count();
        const boxes = await p
          .getByRole('checkbox')
          .evaluateAll((els) =>
            els.map(
              (el) =>
                el.hasAttribute('disabled') ||
                el.closest('[data-disabled]') !== null,
            ),
          );
        return {
          pass: triggers === 0 && boxes.length > 0 && boxes.every(Boolean),
          triggers,
          boxes,
        };
      }),
    );
  } finally {
    results.push({
      id: 'no-page-errors-read-only',
      pass: reader.errors.length === 0,
      errors: reader.errors,
    });
    await reader.context.close();
  }
  return results;
}

/**
 * The shared delete glyph (#389) on `?screen=delete`, the README's delete
 * actions: a row's RemoveButton without children and the bulk action's
 * DeleteIcon draw the same outline in the button's text colour, 1rem at the
 * default and at a larger root font size, hidden from assistive technology,
 * so each button's name is its own label; the row keeps a 44px target, and
 * a RemoveButton with children shows them instead of the icon, its own icon
 * at its own size (1.25rem).
 */
async function deleteIcon({ browser, origin }) {
  const { context, page, errors } = await newPage(browser);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const look = (name) =>
    button(name).evaluate((el) => {
      const icons = [...el.querySelectorAll('svg')];
      const svg = icons[0];
      const box = svg?.getBoundingClientRect();
      const own = el.getBoundingClientRect();
      return {
        icons: icons.length,
        size: box ? [box.width, box.height] : null,
        hidden: svg?.getAttribute('aria-hidden') ?? null,
        viewBox: svg?.getAttribute('viewBox') ?? null,
        paths: svg
          ? [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d'))
          : [],
        strokeWidth: svg ? getComputedStyle(svg).strokeWidth : null,
        stroke: svg ? getComputedStyle(svg).stroke : null,
        color: getComputedStyle(el).color,
        text: el.textContent,
        target: [own.width, own.height],
      };
    });
  const results = [];
  try {
    await page.goto(origin + '/?screen=delete');
    await button('Delete: Milk').waitFor();
    for (const root of [16, 20])
      results.push(
        await attempt(`delete-glyph-at-${root}px`, async () => {
          await page.evaluate((px) => {
            document.documentElement.style.fontSize = `${px}px`;
          }, root);
          await settle(page);
          const row = await look('Delete: Milk');
          const bulk = await look('Clear done tasks');
          const custom = await look('Remove: Bread');
          const outline = (l) =>
            JSON.stringify([l.viewBox, l.paths, l.strokeWidth]);
          return {
            pass:
              row.icons === 1 &&
              bulk.icons === 1 &&
              row.paths.length === 5 &&
              outline(row) === outline(bulk) &&
              [row, bulk].every(
                (l) =>
                  l.hidden === 'true' &&
                  l.size?.every((side) => Math.abs(side - root) < 0.5) &&
                  l.stroke === l.color,
              ) &&
              row.text === '' &&
              row.target.every((side) => side >= 44) &&
              bulk.text === 'Clear done tasks' &&
              custom.icons === 1 &&
              custom.size?.every(
                (side) => Math.abs(side - root * 1.25) < 0.5,
              ) &&
              custom.text === 'Remove',
            row,
            bulk,
            custom,
          };
        }),
      );
  } finally {
    results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
    await context.close();
  }
  return results;
}

/**
 * The Markdown entry (`?screen=markdown`, #395): the reading view renders in
 * the first paint and fetches nothing, shows each line break once, links
 * open on a press; the field switches presentation in place with the focus
 * and keeps the draft; text in the rich editor's set is written formatted,
 * by pointer, touch and keyboard with undo, also after a preview, a link
 * from Ctrl+K, and typed Markdown characters stay text; Tab leaves the text;
 * a text with HTML is written as Markdown with the preview beside it only
 * when wide; the field fits 320px and follows light and dark; and in an SDK
 * editor, opening and switching write nothing while a saved text is
 * standard Markdown that opens again rendered.
 */
async function markdown({ browser, origin, engine }) {
  const results = [];
  const tab = tabKey(engine);
  const address = (query = '') => origin + '/?screen=markdown' + query;
  const notes = (page) => page.getByRole('group', { name: 'Notes' });
  const toggle = (page) =>
    notes(page).getByRole('button', {
      name: /^(Edit text|Preview|Add text)$/,
    });
  const text = (page) => notes(page).getByRole('textbox', { name: 'Notes' });
  const draft = (page) =>
    page.locator('output[data-draft]').evaluate((el) => ({
      draft: JSON.parse(el.getAttribute('data-draft')),
      changes: Number(el.getAttribute('data-changes')),
    }));
  const box = async (locator) => {
    const b = await locator.boundingBox();
    return b && [b.x, b.y, b.width, b.height].map((n) => Math.round(n));
  };
  const SAMPLE_START = '# Plan\n\nCall **before noon**';
  /** Selects characters `[from, to)` of the rich editor's text. */
  const select = (page, from, to) =>
    text(page).evaluate(
      (el, [a, b]) => {
        const walker = document.createTreeWalker(
          el,
          window.NodeFilter.SHOW_TEXT,
        );
        const range = document.createRange();
        let seen = 0;
        for (let node; (node = walker.nextNode());) {
          const end = seen + node.textContent.length;
          if (a >= seen && a <= end) range.setStart(node, a - seen);
          if (b >= seen && b <= end) {
            range.setEnd(node, b - seen);
            break;
          }
          seen = end;
        }
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      },
      [from, to],
    );
  /** The focus in the rich editor, which arrives once it is loaded. */
  const inText = (page) =>
    page
      .waitForFunction(
        () => document.activeElement?.getAttribute('role') === 'textbox',
        null,
        { timeout: 5000 },
      )
      .catch(() => {})
      .then(() => focused(page));

  {
    const { context, page, errors } = await newPage(browser);
    const media = [];
    page.on('request', (r) => {
      if (r.url().includes('media.example')) media.push(r.url());
    });
    try {
      // The first state of the view that the page ever has.
      await page.addInitScript(() => {
        new MutationObserver((_, observer) => {
          const view = document.querySelector('[data-slot=markdown-view]');
          if (!view) return;
          observer.disconnect();
          Object.assign(window, {
            firstView: {
              heading: view.querySelector('h3')?.textContent ?? null,
              strong: view.querySelector('strong')?.textContent ?? null,
              raw: view.textContent.includes('**'),
            },
          });
        }).observe(document, { childList: true, subtree: true });
      });
      await page.goto(address());
      const details = page.getByRole('region', { name: 'Task details' });
      await details.getByRole('heading', { name: 'Plan' }).waitFor();
      results.push(
        await attemptOn(errors, 'markdown-first-paint', async () => {
          const first = await page.evaluate(() => window.firstView);
          return {
            pass:
              first?.heading === 'Plan' &&
              first.strong === 'before noon' &&
              !first.raw,
            first,
          };
        }),
      );
      results.push(
        await attemptOn(errors, 'markdown-line-breaks', async () => {
          // A hard and a typed line break each start one new line: the two
          // short lines of each paragraph take two line boxes.
          const lines = await details.evaluate((el) =>
            [...el.querySelectorAll('p')]
              .filter((p) => /Bring the key|Call /.test(p.textContent))
              .map((p) => {
                const height = p.getBoundingClientRect().height;
                const line = parseFloat(getComputedStyle(p).lineHeight);
                return Math.round(height / line);
              }),
          );
          return {
            pass: lines.length === 2 && lines.every((n) => n === 2),
            lines,
          };
        }),
      );
      results.push(
        await attemptOn(
          errors,
          'markdown-fetches-and-runs-nothing',
          async () => {
            const run = details.getByText('run', { exact: true });
            await run.click();
            await settle(page);
            const view = await details.evaluate((el) => ({
              images: el.querySelectorAll('img').length,
              bold: el.querySelectorAll('b').length,
              text: el.textContent,
              links: [...el.querySelectorAll('a')].map((a) => [
                a.textContent,
                a.getAttribute('href'),
                a.target,
                a.rel,
              ]),
              hacked: 'hacked' in window,
            }));
            return {
              pass:
                media.length === 0 &&
                view.images === 0 &&
                view.bold === 0 &&
                view.text.includes(
                  '<img src="https://media.example/html.gif" alt="html"> <b>not bold</b>',
                ) &&
                view.text.includes('Photo of the tap') &&
                JSON.stringify(view.links) ===
                  JSON.stringify([
                    [
                      'manual',
                      'https://manual.example/tap',
                      '_blank',
                      'noopener noreferrer',
                    ],
                  ]) &&
                !view.hacked,
              media,
              view: { ...view, text: undefined },
            };
          },
        ),
      );
      results.push(
        await attemptOn(errors, 'markdown-link-opens-on-press', async () => {
          await context.route('https://manual.example/**', (route) =>
            route.fulfill({
              contentType: 'text/html',
              body: '<title>Manual</title>',
            }),
          );
          const [opened] = await Promise.all([
            context.waitForEvent('page'),
            details.getByRole('link', { name: 'manual' }).click(),
          ]);
          await opened.waitForLoadState();
          const opener = await opened.evaluate(() => window.opener === null);
          const url = opened.url();
          await opened.close();
          return {
            pass: url === 'https://manual.example/tap' && opener,
            url,
            opener,
          };
        }),
      );
    } finally {
      results.push({
        id: 'markdown-reading-page-errors',
        pass: errors.length === 0,
        errors,
      });
      await context.close();
    }
  }

  for (const [width, height] of [
    [1280, 800],
    [375, 740],
  ]) {
    const { context, page, errors } = await newPage(browser, {
      viewport: { width, height },
    });
    try {
      await page.goto(address());
      await toggle(page).waitFor();
      results.push(
        await attemptOn(
          errors,
          `markdown-switch-in-place-${width}`,
          async () => {
            const before = await box(toggle(page));
            const reading = await toggle(page).getAttribute('aria-label');
            await toggle(page).click();
            await text(page).waitFor();
            const intoText = await focused(page);
            const writing = await box(toggle(page));
            const source = await text(page).inputValue();
            await toggle(page).click();
            await text(page).waitFor({ state: 'hidden' });
            const back = await focused(page);
            const after = await box(toggle(page));
            // The keyboard way: Enter on the action, then Enter on Preview.
            await toggle(page).press('Enter');
            await text(page).waitFor();
            const keyText = await focused(page);
            await toggle(page).focus();
            await toggle(page).press('Enter');
            await text(page).waitFor({ state: 'hidden' });
            const keyBack = await focused(page);
            const state = await draft(page);
            return {
              pass:
                reading === 'Edit text' &&
                intoText === 'textarea "Notes"' &&
                source.startsWith(SAMPLE_START) &&
                back === 'button "Edit text"' &&
                keyText === 'textarea "Notes"' &&
                keyBack === 'button "Edit text"' &&
                JSON.stringify(before) === JSON.stringify(writing) &&
                JSON.stringify(before) === JSON.stringify(after) &&
                state.changes === 0 &&
                state.draft === source,
              before,
              writing,
              after,
              intoText,
              back,
              keyText,
              keyBack,
              changes: state.changes,
            };
          },
        ),
      );
      results.push(
        await attemptOn(
          errors,
          `markdown-preview-beside-${width}`,
          async () => {
            await toggle(page).click();
            await text(page).waitFor();
            await settle(page);
            const preview = notes(page).getByRole('region', {
              name: 'Preview',
            });
            const beside = await preview.isVisible();
            const source = await box(text(page));
            const rendered = beside ? await box(preview) : null;
            const fit = [];
            for (const narrow of width < 768 ? [375, 320] : [width]) {
              await page.setViewportSize({ width: narrow, height });
              await settle(page);
              fit.push(
                await page.evaluate(() => {
                  const field = document.querySelector(
                    '[data-slot=markdown-field]',
                  );
                  const buttons = [...field.querySelectorAll('button')].map(
                    (b) => b.getBoundingClientRect(),
                  );
                  return {
                    width: innerWidth,
                    overflow: document.documentElement.scrollWidth > innerWidth,
                    targets: buttons.every(
                      (b) => b.width >= 44 && b.height >= 44,
                    ),
                    inside: buttons.every(
                      (b) => b.left >= 0 && b.right <= innerWidth,
                    ),
                  };
                }),
              );
            }
            await page.setViewportSize({ width, height });
            return {
              pass:
                (width >= 1024
                  ? beside &&
                    rendered !== null &&
                    rendered[0] >= source[0] + source[2] &&
                    Math.abs(rendered[1] - source[1]) <= 1
                  : !beside) &&
                fit.every((f) => !f.overflow && f.targets && f.inside),
              beside,
              source,
              rendered,
              fit,
            };
          },
        ),
      );
    } finally {
      results.push({
        id: `markdown-switch-page-errors-${width}`,
        pass: errors.length === 0,
        errors,
      });
      await context.close();
    }
  }

  // In a 375px dialog (#427), under the app's stylesheet and under a host
  // without Preflight, where boxes keep the native content-box sizing: the
  // reading view, the toolbar and the writer, rich with a long draft and
  // source, stay within the field and the field within the dialog, and the
  // focused writer keeps room for its focus ring inside its clip.
  {
    const { context, page, errors } = await newPage(browser, {
      viewport: { width: 375, height: 740 },
    });
    try {
      for (const [mode, query] of [
        ['rich', '&dialog&write&notes=long'],
        ['source', '&dialog&write'],
      ])
        for (const host of ['app', 'none'])
          results.push(
            await attemptOn(
              errors,
              `markdown-dialog-fits-${mode}-${host}`,
              async () => {
                await page.goto(address(query));
                await text(page).waitFor();
                if (host === 'none')
                  await page.evaluate(
                    () =>
                      new Promise((resolve, reject) => {
                        const link = document.querySelector(
                          'link[rel=stylesheet]',
                        );
                        link.addEventListener('load', resolve, { once: true });
                        link.addEventListener('error', reject, { once: true });
                        link.setAttribute('href', '/no-preflight.css');
                      }),
                  );
                await text(page).focus();
                await settle(page);
                const m = await page.evaluate(() => {
                  const edges = (el) => {
                    const r = el.getBoundingClientRect();
                    return [r.left, r.right];
                  };
                  const dialog = document.querySelector(
                    '[data-slot=dialog-content]',
                  );
                  const ds = getComputedStyle(dialog);
                  const [left, right] = edges(dialog);
                  const field = document.querySelector(
                    '[data-slot=markdown-field]',
                  );
                  const editor = document.activeElement;
                  let clip = editor.parentElement;
                  while (clip && getComputedStyle(clip).overflow !== 'hidden')
                    clip = clip.parentElement;
                  const toolbar = field.querySelector('[role=toolbar]');
                  return {
                    viewport: innerWidth,
                    scroll: document.documentElement.scrollWidth,
                    dialog: [left, right],
                    content: [
                      left +
                        parseFloat(ds.borderLeftWidth) +
                        parseFloat(ds.paddingLeft),
                      right -
                        parseFloat(ds.borderRightWidth) -
                        parseFloat(ds.paddingRight),
                    ],
                    field: edges(field),
                    reader: edges(
                      document.querySelector(
                        'section[aria-label="Task details"]',
                      ),
                    ),
                    toolbar: toolbar && edges(toolbar),
                    writer: editor.getAttribute('aria-label'),
                    tag: editor.tagName.toLowerCase(),
                    editor: edges(editor),
                    clip: clip && edges(clip),
                    ring: getComputedStyle(editor).boxShadow,
                  };
                });
                const within = (inner, outer) =>
                  inner[0] >= outer[0] - 0.5 && inner[1] <= outer[1] + 0.5;
                const same = (a, b) =>
                  Math.abs(a[0] - b[0]) <= 0.5 && Math.abs(a[1] - b[1]) <= 0.5;
                // The kit's focus ring is 3px wide.
                const ringed = [m.editor[0] - 3, m.editor[1] + 3];
                return {
                  pass:
                    m.writer === 'Notes' &&
                    m.tag === (mode === 'rich' ? 'div' : 'textarea') &&
                    m.scroll <= m.viewport &&
                    within(m.dialog, [0, m.viewport]) &&
                    within(m.field, m.content) &&
                    same(m.reader, m.field) &&
                    same(m.editor, m.field) &&
                    (mode === 'source' || within(m.toolbar, m.field)) &&
                    m.ring !== 'none' &&
                    m.clip !== null &&
                    within(ringed, m.clip),
                  ...m,
                };
              },
            ),
          );
    } finally {
      results.push({
        id: 'markdown-dialog-page-errors',
        pass: errors.length === 0,
        errors,
      });
      await context.close();
    }
  }

  // `fill` (#439): in a form of fixed height, the field takes what the
  // title and the footer leave, in every presentation, and its text scrolls
  // inside it: the rich text with its toolbar standing, the Markdown source
  // with the preview beside it at the same height, and the rendered text,
  // which then takes the focus. Typing at the end of a long text scrolls
  // the text, not the form.
  for (const [width, height] of [
    [1280, 800],
    [375, 740],
  ]) {
    const { context, page, errors } = await newPage(browser, {
      viewport: { width, height },
    });
    const measure = () =>
      page.evaluate(() => {
        const rect = (el) => {
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return [b.left, b.top, b.right, b.bottom].map(
            (n) => Math.round(n * 2) / 2,
          );
        };
        const scrolls = (el) =>
          el && {
            more: el.scrollHeight > el.clientHeight + 1,
            top: el.scrollTop,
            tab: el.getAttribute('tabindex'),
          };
        const form = document.querySelector('form[aria-label=Fill]');
        const field = form.querySelector('[data-slot=markdown-field]');
        const editor = field.querySelector('[contenteditable=true]');
        const textarea = field.querySelector('textarea');
        const preview = field.querySelector(
          '[role=region][aria-label=Preview]',
        );
        const reader = field.querySelector(':scope > [role=region]');
        const writer = editor ?? textarea;
        let clip = writer?.parentElement;
        while (clip && getComputedStyle(clip).overflow !== 'hidden')
          clip = clip.parentElement;
        const selection = window.getSelection();
        const caret =
          editor &&
          selection.rangeCount &&
          editor.contains(selection.anchorNode)
            ? selection.getRangeAt(0).getBoundingClientRect()
            : null;
        return {
          overflow: form.scrollHeight - form.clientHeight,
          page: document.documentElement.scrollHeight - innerHeight,
          form: rect(form),
          field: rect(field),
          footer: rect(form.querySelector('footer')),
          toolbar: rect(field.querySelector('[role=toolbar]')),
          link: rect(field.querySelector('[data-slot=markdown-link]')),
          editor: rect(editor),
          textarea: rect(textarea),
          preview: rect(preview),
          reader: rect(reader),
          clip: rect(clip),
          scroll: {
            editor: scrolls(editor),
            textarea: scrolls(textarea),
            preview: scrolls(preview),
            reader: scrolls(reader),
          },
          caret: caret && [caret.top, caret.bottom],
        };
      });
    /** The field fills the form between the title and the footer's gap. */
    const fills = (m) =>
      m.overflow <= 1 &&
      m.page <= 1 &&
      Math.abs(m.footer[1] - 16 - m.field[3]) <= 1 &&
      m.footer[3] <= m.form[3] + 1 &&
      m.field[3] - m.field[1] >= 192;
    /** `inner` lies within `outer`, give or take half a pixel. */
    const within = (inner, outer, by = 0) =>
      inner[0] - by >= outer[0] - 0.5 &&
      inner[1] - by >= outer[1] - 0.5 &&
      inner[2] + by <= outer[2] + 0.5 &&
      inner[3] + by <= outer[3] + 0.5;
    try {
      results.push(
        await attemptOn(errors, `markdown-fill-empty-${width}`, async () => {
          await page.goto(address('&fill&notes=empty'));
          await toggle(page).waitFor();
          await settle(page);
          const m = await measure();
          return { pass: fills(m), ...m };
        }),
      );
      results.push(
        await attemptOn(errors, `markdown-fill-read-${width}`, async () => {
          await page.goto(address('&fill&notes=long'));
          await toggle(page).waitFor();
          await settle(page);
          const reading = await measure();
          const reader = notes(page).getByRole('region', { name: 'Notes' });
          await reader.focus();
          await page.keyboard.press('PageDown');
          await settle(page);
          const scrolled = await measure();
          await toggle(page).click();
          await inText(page);
          await settle(page);
          const writing = await measure();
          return {
            pass:
              fills(reading) &&
              reading.scroll.reader.more &&
              reading.scroll.reader.tab === '0' &&
              // Its padding reaches 4px beside the field, for the outline
              // of a focused link, and keeps the text in line with it.
              within(reading.reader, [
                reading.field[0] - 4,
                reading.field[1],
                reading.field[2] + 4,
                reading.field[3],
              ]) &&
              scrolled.scroll.reader.top > 0 &&
              // Switching moves neither the field nor the footer.
              fills(writing) &&
              JSON.stringify(writing.field) === JSON.stringify(reading.field) &&
              JSON.stringify(writing.footer) === JSON.stringify(reading.footer),
            reading,
            scrolled: scrolled.scroll.reader,
            writing: { field: writing.field, footer: writing.footer },
          };
        }),
      );
      results.push(
        await attemptOn(errors, `markdown-fill-rich-${width}`, async () => {
          await page.goto(address('&fill&notes=long&write'));
          await text(page).waitFor();
          await settle(page);
          const before = await measure();
          // The caret to the text's end, then a word typed there.
          await text(page).focus();
          await text(page).evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            range.collapse(false);
            window.getSelection().removeAllRanges();
            window.getSelection().addRange(range);
          });
          await page.keyboard.type(' end');
          await settle(page);
          const after = await measure();
          // The link row opens between the toolbar and the text, which
          // gives up the room.
          await page.keyboard.press('ControlOrMeta+k');
          await notes(page).locator('[data-slot=markdown-link]').waitFor();
          await settle(page);
          const linking = await measure();
          await page.keyboard.press('Escape');
          return {
            pass:
              fills(linking) &&
              linking.link !== null &&
              within(linking.link, linking.field) &&
              linking.editor[1] >= linking.link[3] &&
              within(linking.editor, linking.field) &&
              linking.scroll.editor.more &&
              fills(before) &&
              before.scroll.editor.more &&
              within(before.editor, before.field) &&
              within(before.toolbar, before.field) &&
              within(before.editor, before.clip, 3) &&
              fills(after) &&
              after.scroll.editor.top > 0 &&
              JSON.stringify(after.toolbar) ===
                JSON.stringify(before.toolbar) &&
              JSON.stringify(after.footer) === JSON.stringify(before.footer) &&
              after.caret !== null &&
              after.caret[0] >= after.editor[1] - 0.5 &&
              after.caret[1] <= after.editor[3] + 0.5,
            before,
            after,
            linking,
          };
        }),
      );
      results.push(
        await attemptOn(errors, `markdown-fill-source-${width}`, async () => {
          // A short text that grows by typing until it overflows.
          await page.goto(address('&fill&notes=code&write'));
          await text(page).waitFor();
          await settle(page);
          const short = await measure();
          await text(page).fill(
            'Some `code`\n\n' +
              Array.from({ length: 60 }, (_, i) => `Line ${i}`).join('\n\n'),
          );
          await settle(page);
          const typed = await measure();
          await page.goto(address('&fill&notes=longsource&write'));
          await text(page).waitFor();
          await settle(page);
          const m = await measure();
          const wide = width >= 768;
          const sameRows = (a, b) =>
            Math.abs(a[1] - b[1]) <= 1 && Math.abs(a[3] - b[3]) <= 1;
          return {
            pass:
              fills(m) &&
              m.scroll.textarea.more &&
              within(m.textarea, m.field) &&
              // The text input reaches the field's end, less its clip.
              m.field[3] - m.textarea[3] <= 5 &&
              (wide
                ? m.preview !== null &&
                  sameRows(m.preview, m.textarea) &&
                  m.scroll.preview.more &&
                  m.scroll.preview.tab === '0' &&
                  !short.scroll.preview.more &&
                  short.scroll.preview.tab === null &&
                  typed.scroll.preview.more &&
                  typed.scroll.preview.tab === '0' &&
                  sameRows(typed.preview, typed.textarea)
                : m.preview === null && typed.preview === null),
            short: short.scroll,
            typed: typed.scroll,
            ...m,
          };
        }),
      );
    } finally {
      results.push({
        id: `markdown-fill-page-errors-${width}`,
        pass: errors.length === 0,
        errors,
      });
      await context.close();
    }
  }

  {
    const { context, page, errors } = await newPage(browser);
    try {
      results.push(
        await attemptOn(errors, 'markdown-shortcuts-and-undo', async () => {
          // Text the page starts with, so nothing typed shares the undo
          // step.
          await page.goto(address('&notes=short&write'));
          await text(page).click();
          await page.keyboard.press('End');
          for (let i = 0; i < 4; i++)
            await page.keyboard.press('Shift+ArrowLeft');
          await page.keyboard.press('ControlOrMeta+B');
          const bold = (await draft(page)).draft;
          const shown = await text(page).evaluate(
            (el) => el.querySelector('strong')?.textContent ?? null,
          );
          const selected = await page.evaluate(() =>
            window.getSelection().toString(),
          );
          await page.keyboard.press('ControlOrMeta+Z');
          await settle(page);
          const undone = (await draft(page)).draft;
          await page.keyboard.press('ControlOrMeta+Shift+Z');
          await settle(page);
          const redone = (await draft(page)).draft;
          const raw = await text(page).evaluate((el) =>
            el.textContent.includes('*'),
          );
          return {
            pass:
              bold === 'Buy **milk**' &&
              shown === 'milk' &&
              selected === 'milk' &&
              undone === 'Buy milk' &&
              redone === 'Buy **milk**' &&
              !raw,
            bold,
            shown,
            selected,
            undone,
            redone,
          };
        }),
      );
      results.push(
        await attemptOn(errors, 'markdown-toolbar-keyboard', async () => {
          await text(page).fill('Buy milk');
          await select(page, 4, 8);
          const bold = notes(page).getByRole('button', { name: 'Bold' });
          await bold.focus();
          await page.keyboard.press('ArrowRight');
          const arrow = await focused(page);
          await page.keyboard.press('Enter');
          const italic = (await draft(page)).draft;
          const back = await inText(page);
          const pressed = await notes(page)
            .getByRole('button', { name: 'Italic' })
            .getAttribute('aria-pressed');
          return {
            pass:
              arrow === 'button "Italic"' &&
              italic === 'Buy *milk*' &&
              back === 'textbox "Notes"' &&
              pressed === 'true',
            arrow,
            italic,
            back,
            pressed,
          };
        }),
      );
      results.push(
        await attemptOn(errors, 'markdown-link-and-text', async () => {
          await text(page).fill('Buy milk');
          await select(page, 4, 8);
          await page.keyboard.press('ControlOrMeta+K');
          const address = await focused(page);
          await page.keyboard.type('https://shop.example/milk');
          await page.keyboard.press('Enter');
          const linked = (await draft(page)).draft;
          const back = await inText(page);
          // Markdown's characters typed as text stay text.
          await page.keyboard.press('End');
          await page.keyboard.type(' for 2 * 3 [net]');
          const typed = (await draft(page)).draft;
          return {
            pass:
              address === 'input "Link address"' &&
              linked === 'Buy [milk](https://shop.example/milk)' &&
              back === 'textbox "Notes"' &&
              typed ===
                'Buy [milk](https://shop.example/milk) for 2 \\* 3 \\[net\\]',
            address,
            linked,
            back,
            typed,
          };
        }),
      );
      results.push(
        await attemptOn(errors, 'markdown-undo-after-preview', async () => {
          // A fresh page: the undo history holds only this check's steps.
          await page.goto(address('&notes=short&write'));
          await text(page).focus();
          await select(page, 4, 8);
          await page.keyboard.press('ControlOrMeta+B');
          const bold = (await draft(page)).draft;
          // Preview and back: the same editor, with its history.
          await toggle(page).click();
          await text(page).waitFor({ state: 'hidden' });
          // Kept while reading, but taking no room and out of reach.
          const kept = await notes(page)
            .locator('[contenteditable]')
            .evaluate((el) => ({
              height: el.closest('[inert]')?.getBoundingClientRect().height,
              focused: el.contains(document.activeElement),
            }));
          await toggle(page).click();
          await text(page).waitFor();
          const again = await inText(page);
          await page.keyboard.press('ControlOrMeta+Z');
          await settle(page);
          const undone = (await draft(page)).draft;
          return {
            pass:
              bold === 'Buy **milk**' &&
              undone === 'Buy milk' &&
              again === 'textbox "Notes"' &&
              kept.height === 0 &&
              !kept.focused,
            bold,
            undone,
            again,
            kept,
          };
        }),
      );
      results.push(
        await attemptOn(errors, 'markdown-tab-leaves-text', async () => {
          await text(page).focus();
          await page.keyboard.press(tab);
          const next = await focused(page);
          const value = (await draft(page)).draft;
          await page.keyboard.press('Shift+' + tab);
          const previous = await focused(page);
          return {
            pass:
              next === 'button "After the notes"' &&
              !value.includes('\t') &&
              previous === 'textbox "Notes"',
            next,
            previous,
          };
        }),
      );
      results.push(
        await attemptOn(errors, 'markdown-typed-text-and-lists', async () => {
          // Typed one key at a time, as a person writes.
          await page.goto(address('&notes=empty&write'));
          await text(page).click();
          await page.keyboard.type('Send *urgent* today');
          await page.keyboard.press('Shift+Enter');
          await page.keyboard.press('Shift+Enter');
          await page.keyboard.type('Then');
          await page.keyboard.press('Enter');
          await page.keyboard.type('- one');
          await page.keyboard.press('Enter');
          await page.keyboard.type('two');
          const written = (await draft(page)).draft;
          const italic = await text(page).evaluate(
            (el) => el.querySelectorAll('em').length,
          );
          // Tab in the second item leaves the text, and the list as it is.
          await page.keyboard.press(tab);
          const next = await focused(page);
          const after = (await draft(page)).draft;
          return {
            pass:
              written ===
                'Send \\*urgent\\* today\\\n&#32;\\\nThen\n\n- one\n- two' &&
              italic === 0 &&
              next === 'button "After the notes"' &&
              after === written,
            written,
            italic,
            next,
          };
        }),
      );
      results.push(
        await attemptOn(errors, 'markdown-formatting-survives', async () => {
          // Marks between letters, set from enabled actions, save and show.
          await page.goto(address('&notes=marks&write'));
          await text(page).focus();
          await select(page, 1, 2);
          const strike = notes(page).getByRole('button', {
            name: 'Strikethrough',
          });
          const enabled = await strike.isEnabled();
          await strike.click();
          await select(page, 6, 7);
          await notes(page)
            .getByRole('button', { name: 'Bold', exact: true })
            .click();
          await settle(page);
          const saved = (await draft(page)).draft;
          // Reopened: the preview renders the saved value.
          await toggle(page).click();
          await text(page).waitFor({ state: 'hidden' });
          const shown = await notes(page)
            .locator('[data-slot=markdown-view]')
            .evaluate((el) => ({
              bold: el.querySelectorAll('strong').length,
              struck: el.querySelectorAll('del').length,
              text: el.textContent,
            }));
          return {
            pass:
              enabled &&
              saved === 'a**~~b~~**c ab**~~c~~**' &&
              shown.bold === 2 &&
              shown.struck === 2 &&
              shown.text === 'abc abc',
            enabled,
            saved,
            shown,
          };
        }),
      );
      results.push(
        await attemptOn(errors, 'markdown-link-over-a-break', async () => {
          // A new address changes the whole link, over both lines.
          await page.goto(address('&notes=linebreak&write'));
          await text(page).focus();
          await select(page, 2, 2);
          await page.keyboard.press('ControlOrMeta+K');
          await page.keyboard.type('https://example.net');
          await page.keyboard.press('Enter');
          await settle(page);
          const saved = (await draft(page)).draft;
          await toggle(page).click();
          await text(page).waitFor({ state: 'hidden' });
          const links = await notes(page)
            .locator('[data-slot=markdown-view] a')
            .evaluateAll((all) => all.map((a) => a.getAttribute('href')));
          return {
            pass:
              saved === '[First\\\nSecond](https://example.net)' &&
              JSON.stringify(links) === '["https://example.net"]',
            saved,
            links,
          };
        }),
      );
      results.push(
        await attemptOn(errors, 'markdown-writer-shows-the-draft', async () => {
          // Deleting the space after `**(optional)**` keeps the bold, in
          // the writer and in the draft.
          await page.goto(address('&notes=boundary&write'));
          await text(page).focus();
          await select(page, 16, 16);
          await page.keyboard.press('Backspace');
          await settle(page);
          const joined = (await draft(page)).draft;
          const bold = await text(page).evaluate(
            (el) => el.querySelectorAll('strong').length,
          );
          // A heading over a line break is one line, in the writer as well.
          await page.goto(address('&notes=empty&write'));
          await text(page).click();
          const writing = await inText(page);
          await page.keyboard.type('First');
          await page.keyboard.press('Shift+Enter');
          await page.keyboard.type('Second');
          await notes(page)
            .getByRole('button', { name: 'Heading', exact: true })
            .click();
          await settle(page);
          const heading = (await draft(page)).draft;
          const lines = await text(page).evaluate(
            (el) => el.querySelectorAll('h2 br').length,
          );
          return {
            pass:
              joined === 'Keep **(optional)**&#105;tems' &&
              bold === 1 &&
              writing === 'textbox "Notes"' &&
              heading === '## First Second' &&
              lines === 0,
            joined,
            bold,
            writing,
            heading,
            lines,
          };
        }),
      );
    } finally {
      results.push({
        id: 'markdown-keyboard-page-errors',
        pass: errors.length === 0,
        errors,
      });
      await context.close();
    }
  }

  {
    const { context, page, errors } = await newPage(browser, {
      viewport: { width: 375, height: 740 },
      hasTouch: true,
    });
    try {
      await page.goto(address('&notes=empty'));
      results.push(
        await attemptOn(errors, 'markdown-touch', async () => {
          await toggle(page).tap();
          await text(page).waitFor();
          const add = await inText(page);
          await page.keyboard.type('Buy milk');
          await select(page, 4, 8);
          await notes(page).getByRole('button', { name: 'Bold' }).tap();
          const kept = await focused(page);
          const bold = (await draft(page)).draft;
          await toggle(page).tap();
          await text(page).waitFor({ state: 'hidden' });
          // Without bold in the draft, or without a draft and so without a
          // reading view, the check fails with the draft, not with a
          // timeout (#469).
          const strong = notes(page).locator(
            '[data-slot=markdown-view] strong',
          );
          await strong.waitFor({ timeout: 5000 }).catch(() => {});
          const rendered = await strong.evaluateAll(
            (all) => all[0]?.textContent ?? null,
          );
          await toggle(page).tap();
          await text(page).waitFor();
          const again = await inText(page);
          return {
            pass:
              add === 'textbox "Notes"' &&
              kept === 'textbox "Notes"' &&
              bold === 'Buy **milk**' &&
              rendered === 'milk' &&
              again === 'textbox "Notes"',
            add,
            kept,
            bold,
            rendered,
            again,
          };
        }),
      );
    } finally {
      results.push({
        id: 'markdown-touch-page-errors',
        pass: errors.length === 0,
        errors,
      });
      await context.close();
    }
  }

  {
    const { context, page, errors } = await newPage(browser, {
      viewport: { width: 375, height: 740 },
    });
    try {
      await page.goto(address('&notes=long'));
      await toggle(page).waitFor();
      results.push(
        await attemptOn(errors, 'markdown-long-draft-switches', async () => {
          const initial = (await draft(page)).draft;
          const place = await box(toggle(page));
          const places = [];
          for (let i = 0; i < 12; i++) {
            await toggle(page).click();
            places.push(await box(toggle(page)));
          }
          await settle(page);
          const state = await draft(page);
          const reading = await notes(page).getByRole('heading').count();
          return {
            pass:
              initial.length > 10000 &&
              places.every(
                (p) => JSON.stringify(p) === JSON.stringify(place),
              ) &&
              state.draft === initial &&
              state.changes === 0 &&
              reading === 400,
            place,
            places,
            changes: state.changes,
            reading,
          };
        }),
      );
    } finally {
      results.push({
        id: 'markdown-long-page-errors',
        pass: errors.length === 0,
        errors,
      });
      await context.close();
    }
  }

  results.push(
    await attempt('markdown-light-and-dark', async () => {
      const schemes = {};
      for (const colorScheme of ['light', 'dark']) {
        const { context, page } = await newPage(browser, { colorScheme });
        try {
          await page.goto(address('&write'));
          await text(page).waitFor();
          const source = await page.evaluate(() => {
            const color = (el) => getComputedStyle(el).color;
            const field = document.querySelector('[data-slot=markdown-field]');
            return {
              page: color(document.body),
              background: getComputedStyle(document.body).backgroundColor,
              view: color(
                document.querySelector('[data-slot=markdown-view] p'),
              ),
              text: color(field.querySelector('textarea')),
              preview: color(
                field.querySelector(
                  '[role=region] [data-slot=markdown-view] p',
                ),
              ),
            };
          });
          await page.goto(address('&notes=short&write'));
          await text(page).waitFor();
          const rich = await page.evaluate(
            () =>
              getComputedStyle(document.querySelector('[contenteditable] p'))
                .color,
          );
          schemes[colorScheme] = { ...source, rich };
        } finally {
          await context.close();
        }
      }
      const { light, dark } = schemes;
      return {
        pass:
          light.background !== dark.background &&
          [light, dark].every(
            (s) =>
              s.view === s.page &&
              s.text === s.page &&
              s.preview === s.page &&
              s.rich === s.page,
          ),
        schemes,
      };
    }),
  );

  {
    const { context, page, errors } = await newPage(browser);
    const patches = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH') patches.push(r.url());
    });
    const { iri, work } = plumberTask(origin);
    const description = async () =>
      (await storedTasks(origin)).find(
        (t) => t.context === work && t.body['@id'] === iri,
      );
    // Typed in the rich editor: a line break, then a list from "- ".
    const SAVED = 'Bring the key\\\nand the ladder\n\n- Shut off the water';
    try {
      await signIn(page, origin, '/?screen=markdown&part=editor', {
        choose: false,
      });
      await chooser(page).selectOption({ label: 'work' });
      await toggle(page).waitFor({ timeout: 15000 });
      const save = page.getByRole('button', { name: 'Save', exact: true });
      const discard = page.getByRole('button', {
        name: 'Discard changes',
        exact: true,
      });
      results.push(
        await attemptOn(
          errors,
          'markdown-editor-switch-writes-nothing',
          async () => {
            const before = await description();
            const label = await toggle(page).textContent();
            for (let i = 0; i < 4; i++) await toggle(page).click();
            await settle(page);
            const after = await description();
            return {
              pass:
                label === 'Add text' &&
                (await save.isDisabled()) &&
                (await discard.isDisabled()) &&
                patches.length === 0 &&
                after.version === before.version,
              label,
              patches,
            };
          },
        ),
      );
      results.push(
        await attemptOn(errors, 'markdown-editor-saves-markdown', async () => {
          await toggle(page).click();
          await inText(page);
          await page.keyboard.type('Bring the key');
          await page.keyboard.press('Shift+Enter');
          await page.keyboard.type('and the ladder');
          await page.keyboard.press('Enter');
          await page.keyboard.type('- Shut off the water');
          // Waiting from before the press: the answer can come first.
          await Promise.all([
            page.waitForResponse((r) => r.request().method() === 'PATCH'),
            save.click(),
          ]);
          await settle(page);
          const saved = await description();
          const value =
            saved.body['https://schema.org/description']?.[0]?.['@value'];
          // Opened again, the saved text shows rendered and writes nothing.
          await page.goto(address('&part=editor'));
          await toggle(page).waitFor({ timeout: 15000 });
          const reopened = await toggle(page).getAttribute('aria-label');
          const rendered = await notes(page)
            .locator('[data-slot=markdown-view]')
            .evaluate((el) => ({
              breaks: el.querySelectorAll('p br').length,
              item: el.querySelector('li')?.textContent ?? null,
            }));
          await settle(page);
          const later = await description();
          return {
            pass:
              value === SAVED &&
              reopened === 'Edit text' &&
              rendered.breaks === 1 &&
              rendered.item === 'Shut off the water' &&
              later.version === saved.version &&
              patches.length === 1,
            value,
            reopened,
            rendered,
            patches: patches.length,
          };
        }),
      );
    } finally {
      results.push({
        id: 'markdown-editor-page-errors',
        pass: errors.length === 0,
        errors,
      });
      await context.close();
    }
  }
  return results;
}

/**
 * The README's photo viewer on `?screen=photos` (#445), opened from an
 * article that the list's address opened with an app value of its own. From
 * the keyboard, Enter on a photo opens the viewer and Escape returns the
 * focus to the same photo, the lead's and an inline one's. The viewer is a
 * named modal dialog with `aria-modal`, the page behind it inert and not
 * scrolling, and Tab stays in it. A button that a key disables hands the
 * focus to the photo. The keys, the buttons, the mouse and touch
 * zoom around the right point and pan; the arrow keys at fit and swipes move
 * between photos in the viewer's one history entry, and a zoomed photo pans
 * to its edge before the move goes on to the next photo. Zoom and the strip
 * ease only without reduced motion. Back closes the viewer, Forward opens it
 * again, Back after a move closes it too; leaving the article cleans up; a
 * reload opens it again and Escape still returns to the article's entry; a
 * photo that does not load says so.
 * On a phone and a laptop, light and dark, the photo fits centred and the
 * controls are white 44px targets inside the screen that pass contrast; with
 * an app's actions on a narrow phone, the controls wrap and Close stays
 * inside the screen. In Chromium a real two-finger pinch zooms the photo,
 * not the page.
 */
async function photoViewer({ browser, origin, engine }) {
  const results = [];
  const tab = tabKey(engine);
  const lead = 'Enlarge photo: A harbour at dawn';
  const market = 'Enlarge photo: The market square';
  const bridge = 'Enlarge photo: An old stone bridge';
  const exactly = (text) =>
    new RegExp('^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
  const PHOTO = '[data-slot=photo-viewer-photo]';
  /** The shown photo's scale and offset on the stage, once it is still. */
  const viewOf = async (page) => {
    await settle(page);
    return page.locator(PHOTO).evaluate((img) => {
      const transform = getComputedStyle(img).transform;
      const m = new window.DOMMatrix(
        transform === 'none' ? undefined : transform,
      );
      const round = (n) => Math.round(n * 1000) / 1000;
      return { scale: round(m.a), x: round(m.e), y: round(m.f) };
    });
  };
  const same = (a, b) =>
    !!a &&
    Math.abs(a.scale - b.scale) < 0.002 &&
    Math.abs(a.x - b.x) < 1 &&
    Math.abs(a.y - b.y) < 1;
  /** The photo pixel under a stage point. */
  const pixel = (v, p) => ({
    x: Math.round((p.x - v.x) / v.scale),
    y: Math.round((p.y - v.y) / v.scale),
  });
  /** Opens the article from the list's address, as a new history entry. */
  const article = async (page, press = (l) => l.click()) => {
    await page.goto(origin + '/list?screen=photos');
    await press(page.getByRole('button', { name: 'Read the article' }));
    await page.getByRole('button', { name: lead, exact: true }).waitFor();
  };
  /** Opens the viewer on a photo of the article, by pointer. */
  const openOn = async (page, name = lead, press = (l) => l.click()) => {
    await press(page.getByRole('button', { name, exact: true }));
    await page.locator(PHOTO).waitFor();
    await settle(page);
  };
  // The first photo, 2400 × 1600, fits the 1280 × 800 stage at 0.5:
  // 1200 × 800 at (40, 0).
  const fit = { scale: 0.5, x: 40, y: 0 };

  const { context, page, errors } = await newPage(browser);
  const viewer = page.getByRole('dialog', { name: 'Photo' });
  const stage = viewer.locator('[data-photo-viewer=stage]');
  const count = viewer.locator('[data-slot=photo-viewer-count]');
  const control = (name) => viewer.getByRole('button', { name, exact: true });
  const view = () => viewOf(page);
  const read = () =>
    page.evaluate(() => ({
      path: location.pathname,
      place: document.querySelector('#photos-place')?.textContent,
      state: document.querySelector('#photos-state')?.textContent,
      length: history.length,
    }));
  /** Whether the counter reads `text` in time. */
  const counted = (text) =>
    until(
      page,
      async () => (await count.textContent({ timeout: 500 })) === text,
    );
  const open = (name) => openOn(page, name);
  /** Escape, and whether the viewer closed. */
  const escape = async () => {
    await page.keyboard.press('Escape');
    return hidden(viewer);
  };
  /** Presses Tab until the page's button `name` has the focus (at most 12). */
  const tabTo = async (name) => {
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press(tab);
      if ((await focusInfo(page)) === `button"${name}"@page`) return true;
    }
    return false;
  };
  /**
   * Touch pointers on the stage, as Pointer Events at stage points; each
   * step after `ms`. They are synthetic: what the browser itself does with
   * a touch is the real pinch's check.
   */
  const touch = (steps) =>
    stage.evaluate(async (el, steps) => {
      const r = el.getBoundingClientRect();
      for (const { type, id = 1, x, y, ms = 16 } of steps) {
        if (ms) await new Promise((done) => setTimeout(done, ms));
        el.dispatchEvent(
          new window.PointerEvent(type, {
            pointerId: id,
            pointerType: 'touch',
            isPrimary: id === 1,
            clientX: r.left + x,
            clientY: r.top + y,
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        );
      }
    }, steps);
  const stroke = (from, to, { steps = 10, ms = 16, after = 0 } = {}) => [
    { type: 'pointerdown', ...from, ms: after },
    ...Array.from({ length: steps }, (_, i) => ({
      type: 'pointermove',
      x: from.x + ((to.x - from.x) * (i + 1)) / steps,
      y: from.y + ((to.y - from.y) * (i + 1)) / steps,
      ms,
    })),
    { type: 'pointerup', ...to, ms },
  ];
  const tapAt = (p, after = 0) => [
    { type: 'pointerdown', ...p, ms: after },
    { type: 'pointerup', ...p, ms: 40 },
  ];

  try {
    await article(page);
    for (const [id, alt, index] of [
      ['photo-keyboard-lead', 'A harbour at dawn', 0],
      ['photo-keyboard-inline', 'The market square', 1],
    ])
      results.push(
        await attemptOn(errors, id, async () => {
          const name = `Enlarge photo: ${alt}`;
          const before = await read();
          const reached = await tabTo(name);
          await page.keyboard.press('Enter');
          const opened = await shown(stage);
          const inside = await focusUntil(page, /@dialog$/);
          const during = await read();
          const counter = await count.textContent();
          const shut = await escape();
          const back = await focusUntil(page, exactly(`button"${name}"@page`));
          // Escape went back to the article's own entry: the viewer had an
          // entry of its own. (history.length need not grow: the new entry
          // replaces those ahead of it.)
          const after = await read();
          return {
            pass:
              reached &&
              opened &&
              inside === `div"${alt}"@dialog` &&
              counter === `${index + 1} of 4` &&
              during.state === JSON.stringify({ edition: 2, photo: index }) &&
              during.path === before.path &&
              shut &&
              back === `button"${name}"@page` &&
              after.state === '{"edition":2}' &&
              after.path === before.path,
            before,
            during,
            inside,
            counter,
            back,
            after,
          };
        }),
      );

    results.push(
      await attemptOn(errors, 'photo-modal', async () => {
        await open();
        const m = await page.evaluate(() => {
          const dialog = document.querySelector('[role=dialog]');
          return {
            modal: dialog?.getAttribute('aria-modal'),
            inert: !!document.querySelector('main')?.closest('[inert]'),
            overflow: getComputedStyle(document.documentElement).overflow,
          };
        });
        // At fit on the first photo Tab reaches Zoom in, Close and Next and
        // stays in the dialog. As in focus-trapped-in-dialog, the wrap can
        // take a moment.
        const trail = [];
        for (let i = 0; i < 8; i++) {
          await page.keyboard.press(tab);
          await page.waitForTimeout(50);
          trail.push(await focusInfo(page));
        }
        const shut = await escape();
        return {
          pass:
            m.modal === 'true' &&
            m.inert &&
            m.overflow === 'hidden' &&
            trail.every((f) => f.endsWith('@dialog')) &&
            ['Zoom in', 'Close', 'Next photo'].every((name) =>
              trail.includes(`button"${name}"@dialog`),
            ) &&
            shut,
          ...m,
          trail,
        };
      }),
    );

    results.push(
      await attemptOn(errors, 'photo-keys', async () => {
        await open();
        const before = await read();
        const start = await view();
        await page.keyboard.type('+');
        const one = await view();
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowDown');
        const panned = await view();
        for (let i = 0; i < 2; i++) await page.keyboard.type('+');
        const max = await view();
        const atMax = await control('Zoom in').isDisabled();
        await page.keyboard.type('0');
        const back = await view();
        await page.keyboard.press('ArrowRight');
        const moved = await counted('2 of 4');
        const next = await read();
        const name = await stage.getAttribute('aria-label');
        await page.keyboard.press('ArrowLeft');
        const returned = await counted('1 of 4');
        const shut = await escape();
        return {
          pass:
            same(start, fit) &&
            // 1:1 around the stage's centre, then 80px right and down.
            same(one, { scale: 1, x: -560, y: -400 }) &&
            same(panned, { scale: 1, x: -640, y: -480 }) &&
            max.scale === 4 &&
            atMax &&
            same(back, fit) &&
            moved &&
            name === 'The market square' &&
            next.state === '{"edition":2,"photo":1}' &&
            next.length === before.length &&
            returned &&
            shut,
          start,
          one,
          panned,
          max,
          atMax,
          back,
          next,
          name,
        };
      }),
    );

    results.push(
      await attemptOn(errors, 'photo-buttons', async () => {
        await open();
        await page.addScriptTag({ content: contrastScript });
        const names = [
          'Zoom out',
          'Zoom in',
          'Show the whole photo',
          'Close',
          'Previous photo',
          'Next photo',
        ];
        const disabled = [];
        for (const name of names)
          if (await control(name).isDisabled()) disabled.push(name);
        await page.keyboard.press(tab);
        const first = await focusInfo(page);
        const ring = await page.evaluate(() => ({
          ...window.uiFocusIndicator(document.activeElement),
          color: getComputedStyle(document.activeElement).outlineColor,
        }));
        await page.keyboard.press('Enter');
        const zoomed = await view();
        await page.keyboard.press(tab);
        const second = await focusInfo(page);
        await page.keyboard.press('Enter');
        const fitted = await view();
        // Fit disabled itself: the focus went to the photo.
        const handed = await focusUntil(page, /^div/);
        await control('Next photo').click();
        const next = await counted('2 of 4');
        await control('Previous photo').click();
        const previous = await counted('1 of 4');
        const handedBack = await focusUntil(page, /^div/);
        const shut = await escape();
        return {
          pass:
            JSON.stringify(disabled) ===
              JSON.stringify([
                'Zoom out',
                'Show the whole photo',
                'Previous photo',
              ]) &&
            first === 'button"Zoom in"@dialog' &&
            ring.pass &&
            ring.color === 'rgb(255, 255, 255)' &&
            same(zoomed, { scale: 1, x: -560, y: -400 }) &&
            second === 'button"Show the whole photo"@dialog' &&
            same(fitted, fit) &&
            handed === 'div"A harbour at dawn"@dialog' &&
            next &&
            previous &&
            handedBack === 'div"A harbour at dawn"@dialog' &&
            shut,
          disabled,
          first,
          ring,
          zoomed,
          second,
          fitted,
          handed,
          handedBack,
        };
      }),
    );

    // A key that disables the focused button: the focus goes to the photo,
    // and the next key still reaches the viewer.
    results.push(
      await attemptOn(errors, 'photo-keys-disable-focused', async () => {
        await open();
        await control('Next photo').focus();
        for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
        const last = await counted('4 of 4');
        const toPhoto = await focusUntil(page, /^div/);
        await page.keyboard.press('ArrowLeft');
        const back = await counted('3 of 4');
        await control('Zoom in').focus();
        // The bridge, 600 × 400, fits at 1; two steps reach 4.
        for (let i = 0; i < 2; i++) await page.keyboard.press('=');
        const atMax = await view();
        const zoomToPhoto = await focusUntil(page, /^div/);
        await page.keyboard.press('-');
        const out = await view();
        const shut = await escape();
        return {
          pass:
            last &&
            toPhoto === 'div"A photo that is missing"@dialog' &&
            back &&
            atMax.scale === 4 &&
            zoomToPhoto === 'div"An old stone bridge"@dialog' &&
            out.scale === 2 &&
            shut,
          toPhoto,
          atMax,
          zoomToPhoto,
          out,
        };
      }),
    );

    results.push(
      await attemptOn(errors, 'photo-mouse', async () => {
        await open();
        const at = { x: 340, y: 200 };
        await page.mouse.move(at.x, at.y);
        await page.mouse.wheel(0, -300);
        await until(page, async () => (await view()).scale > fit.scale);
        const wheeled = await view();
        await page.keyboard.type('0');
        await view();
        // A click on the photo zooms to 1:1 at the click; a drag pans.
        await page.mouse.click(at.x, at.y);
        const clicked = await view();
        await page.mouse.move(640, 400);
        await page.mouse.down();
        await page.mouse.move(540, 350, { steps: 5 });
        await page.mouse.up();
        const dragged = await view();
        await page.mouse.click(640, 400);
        const unzoomed = await view();
        // Beside the photo, below the Previous button.
        await page.mouse.click(20, 600);
        const shut = await hidden(viewer);
        const focus = await focusUntil(page, exactly(`button"${lead}"@page`));
        const after = await read();
        return {
          pass:
            wheeled.scale > fit.scale &&
            JSON.stringify(pixel(wheeled, at)) ===
              JSON.stringify({ x: 600, y: 400 }) &&
            same(clicked, { scale: 1, x: -260, y: -200 }) &&
            same(dragged, { scale: 1, x: -360, y: -250 }) &&
            same(unzoomed, fit) &&
            shut &&
            focus === `button"${lead}"@page` &&
            after.state === '{"edition":2}',
          wheeled,
          clicked,
          dragged,
          unzoomed,
          focus,
          after,
        };
      }),
    );

    results.push(
      await attemptOn(errors, 'photo-touch', async () => {
        await open();
        const before = await read();
        // Two fingers 200px apart about the centre, moved to 400px.
        await touch([
          { type: 'pointerdown', id: 1, x: 540, y: 400, ms: 0 },
          { type: 'pointerdown', id: 2, x: 740, y: 400 },
          ...Array.from({ length: 10 }, (_, i) => [
            { type: 'pointermove', id: 1, x: 530 - 10 * i, y: 400 },
            { type: 'pointermove', id: 2, x: 750 + 10 * i, y: 400, ms: 0 },
          ]).flat(),
          { type: 'pointerup', id: 2, x: 840, y: 400 },
          { type: 'pointerup', id: 1, x: 440, y: 400, ms: 0 },
        ]);
        const pinched = await view();
        await touch([
          ...tapAt({ x: 640, y: 400 }),
          ...tapAt({ x: 640, y: 400 }, 80),
        ]);
        const unpinched = await view();
        // A swipe of a third of the width, slowly, and back.
        await touch(stroke({ x: 900, y: 400 }, { x: 500, y: 410 }, { ms: 30 }));
        const swiped = await counted('2 of 4');
        const next = await read();
        await touch(stroke({ x: 300, y: 400 }, { x: 700, y: 400 }, { ms: 30 }));
        const swipedBack = await counted('1 of 4');
        // At 4×, a drag pans the photo; past its edge the move goes on.
        for (let i = 0; i < 3; i++) await page.keyboard.type('+');
        const zoomed = await view();
        await touch(stroke({ x: 1200, y: 400 }, { x: 100, y: 400 }));
        const panned = await view();
        const still = await count.textContent();
        await touch(
          stroke({ x: 1200, y: 400 }, { x: -4000, y: 400 }, { steps: 26 }),
        );
        const handed = await counted('2 of 4');
        const shut = await escape();
        return {
          pass:
            // The photo pixel under the fingers' middle, (1200, 800), stays.
            same(pinched, { scale: 1, x: -560, y: -400 }) &&
            same(unpinched, fit) &&
            swiped &&
            next.state === '{"edition":2,"photo":1}' &&
            next.length === before.length &&
            swipedBack &&
            same(zoomed, { scale: 4, x: -4160, y: -2800 }) &&
            same(panned, { scale: 4, x: -5260, y: -2800 }) &&
            still === '1 of 4' &&
            handed &&
            shut,
          pinched,
          unpinched,
          next,
          zoomed,
          panned,
          still,
        };
      }),
    );

    for (const motion of ['no-preference', 'reduce'])
      results.push(
        await attemptOn(errors, `photo-motion-${motion}`, async () => {
          await page.emulateMedia({ reducedMotion: motion });
          try {
            await open();
            await page.keyboard.type('+');
            const zoom = await viewer
              .locator(PHOTO)
              .evaluate((img) => getComputedStyle(img).transitionDuration);
            await page.keyboard.type('0');
            await settle(page);
            await viewer
              .locator('[data-slot=photo-viewer-strip]')
              .evaluate((strip) => {
                window.stripDurations = [];
                new MutationObserver(() =>
                  window.stripDurations.push(
                    getComputedStyle(strip).transitionDuration,
                  ),
                ).observe(strip, { attributes: true });
              });
            await page.keyboard.press('ArrowRight');
            const moved = await counted('2 of 4');
            const strip = await page.evaluate(() => window.stripDurations);
            const shut = await escape();
            return {
              pass:
                moved &&
                shut &&
                (motion === 'reduce'
                  ? zoom === '0s' && strip.every((d) => d === '0s')
                  : zoom === '0.2s' && strip.includes('0.25s')),
              zoom,
              strip,
            };
          } finally {
            await page.emulateMedia({ reducedMotion: 'no-preference' });
          }
        }),
      );

    results.push(
      // While the strip eases from a zoomed photo to the previous one, the
      // previous one is what shows where it has come into view, although it
      // comes first in the strip and paints below: each slide clips its
      // photo. A loop in the page looks at every frame of the ease.
      await attemptOn(errors, 'photo-strip-clips', async () => {
        await open(market);
        for (let i = 0; i < 5; i++) await page.keyboard.type('+');
        const zoomed = await view();
        await page.evaluate((photo) => {
          const strip = document.querySelector(
            '[data-slot=photo-viewer-strip]',
          );
          const stage = document.querySelector('[data-photo-viewer=stage]');
          const previous =
            strip.querySelector(photo).parentElement.previousElementSibling;
          window.stripHits = [];
          const start = performance.now();
          let eased = false;
          const look = () => {
            const easing = strip.style.transform !== 'translateX(0px)';
            if ((eased && !easing) || performance.now() - start > 5000) return;
            eased ||= easing;
            const slide = previous.getBoundingClientRect();
            const box = stage.getBoundingClientRect();
            const left = Math.max(slide.left, box.left);
            const right = Math.min(slide.right, box.right);
            // Below Previous, which sits at the middle of the side.
            if (easing && right - left > 20)
              window.stripHits.push(
                previous.contains(
                  document.elementFromPoint(
                    (left + right) / 2,
                    box.top + box.height * 0.75,
                  ),
                ),
              );
            requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        }, PHOTO);
        await control('Previous photo').click();
        const moved = await counted('1 of 4');
        const hits = await page.evaluate(() => window.stripHits);
        const shut = await escape();
        return {
          pass:
            zoomed.scale === 4 &&
            moved &&
            hits.length > 0 &&
            hits.every(Boolean) &&
            shut,
          zoomed,
          frames: hits.length,
          covered: hits.filter((hit) => !hit).length,
        };
      }),
    );

    results.push(
      await attemptOn(errors, 'photo-back-forward', async () => {
        const start = await read();
        await open();
        const opened = await read();
        await page.goBack();
        const closedByBack = await hidden(viewer);
        const focus = await focusUntil(page, exactly(`button"${lead}"@page`));
        const back = await read();
        await page.goForward();
        const reopened = await counted('1 of 4');
        const forward = await read();
        await focusUntil(page, /@dialog$/);
        await page.keyboard.press('ArrowRight');
        const moved = await counted('2 of 4');
        const replaced = await read();
        await page.goBack();
        const closedAfterMove = await hidden(viewer);
        const after = await read();
        return {
          pass:
            opened.state === '{"edition":2,"photo":0}' &&
            closedByBack &&
            focus === `button"${lead}"@page` &&
            back.state === start.state &&
            reopened &&
            forward.state === opened.state &&
            moved &&
            replaced.length === opened.length &&
            replaced.state === '{"edition":2,"photo":1}' &&
            closedAfterMove &&
            after.state === start.state &&
            [opened, back, forward, replaced, after].every(
              (r) => r.path === start.path,
            ),
          start,
          opened,
          focus,
          back,
          forward,
          replaced,
          after,
        };
      }),
    );

    results.push(
      await attemptOn(errors, 'photo-leave-cleans-up', async () => {
        await open();
        const lock = () =>
          page.evaluate(() => ({
            inert: !!document.querySelector('[inert]'),
            overflow: getComputedStyle(document.documentElement).overflow,
          }));
        const during = await lock();
        // Past the article to the list, as a link elsewhere would.
        await page.evaluate(() => history.go(-2));
        const left = await until(
          page,
          async () => (await read()).place === 'list',
        );
        const gone = await hidden(viewer);
        const after = await lock();
        await page.getByRole('button', { name: 'Read the article' }).click();
        await open();
        const again = await focusInfo(page);
        const shut = await escape();
        return {
          pass:
            during.inert &&
            during.overflow === 'hidden' &&
            left &&
            gone &&
            !after.inert &&
            after.overflow !== 'hidden' &&
            again === 'div"A harbour at dawn"@dialog' &&
            shut,
          during,
          after,
          again,
        };
      }),
    );

    results.push(
      await attemptOn(errors, 'photo-reload-reopens', async () => {
        const start = await read();
        await open(market);
        await page.reload();
        const reopened = await counted('2 of 4');
        const name = await stage.getAttribute('aria-label');
        const reloaded = await read();
        await focusUntil(page, /@dialog$/);
        const shut = await escape();
        const after = await read();
        return {
          pass:
            reopened &&
            name === 'The market square' &&
            reloaded.state === '{"edition":2,"photo":1}' &&
            shut &&
            after.state === start.state &&
            after.path === start.path,
          start,
          reloaded,
          after,
        };
      }),
    );

    results.push(
      await attemptOn(errors, 'photo-failed', async () => {
        await open(bridge);
        const third = await counted('3 of 4');
        await focusUntil(page, /@dialog$/);
        await page.keyboard.press('ArrowRight');
        const moved = await counted('4 of 4');
        const alert = await viewer
          .getByRole('alert')
          .textContent({ timeout: 5000 })
          .catch(() => null);
        const name = await stage.getAttribute('aria-label');
        const zoomIn = await control('Zoom in').isDisabled();
        const next = await control('Next photo').isDisabled();
        const shut = await escape();
        return {
          pass:
            third &&
            moved &&
            alert === 'The photo could not be loaded.' &&
            name === 'A photo that is missing' &&
            zoomIn &&
            next &&
            shut,
          alert,
          name,
          zoomIn,
          next,
        };
      }),
    );
  } finally {
    await context.close();
  }

  // Each layout check opens its own page, so they run side by side; the
  // results keep their order.
  const layouts = [
    [375, 812],
    [1280, 800],
  ].flatMap(([width, height]) =>
    ['light', 'dark'].map((colorScheme) => [width, height, colorScheme]),
  );
  results.push(
    ...(await Promise.all(
      layouts.map(([width, height, colorScheme]) =>
        attempt(`photo-layout-${width}-${colorScheme}`, async () => {
          const own = await newPage(browser, {
            viewport: { width, height },
            colorScheme,
            reducedMotion: 'reduce',
          });
          try {
            await article(own.page);
            await openOn(own.page);
            await own.page.addScriptTag({ content: contrastScript });
            const m = await own.page.evaluate((photo) => {
              const dialog = document.querySelector('[role=dialog]');
              const box = (el) => {
                const r = el.getBoundingClientRect();
                return [r.left, r.top, r.right, r.bottom].map(
                  (n) => Math.round(n * 10) / 10,
                );
              };
              return {
                stage: box(dialog.querySelector('[data-photo-viewer=stage]')),
                photo: box(dialog.querySelector(photo)),
                buttons: [...dialog.querySelectorAll('button')].map((b) => ({
                  name: b.getAttribute('aria-label'),
                  box: box(b),
                  color: getComputedStyle(b).color,
                })),
                contrast: window.uiContrast(dialog),
              };
            }, PHOTO);
            const [left, top, right, bottom] = m.photo;
            const centred =
              Math.abs(left + right - width) < 1 &&
              Math.abs(top + bottom - height) < 1 &&
              (Math.abs(right - left - width) < 1 ||
                Math.abs(bottom - top - height) < 1);
            const targets = m.buttons.every(
              ({ box: [l, t, r, b] }) =>
                r - l >= 44 &&
                b - t >= 44 &&
                l >= 0 &&
                t >= 0 &&
                r <= width &&
                b <= height,
            );
            return {
              pass:
                JSON.stringify(m.stage) ===
                  JSON.stringify([0, 0, width, height]) &&
                centred &&
                m.buttons.length === 6 &&
                targets &&
                m.buttons.every((b) => b.color === 'rgb(255, 255, 255)') &&
                m.contrast.length > 0 &&
                m.contrast.every((r) => r.pass),
              photo: m.photo,
              buttons: m.buttons,
              failing: m.contrast.filter((r) => !r.pass),
            };
          } finally {
            errors.push(...own.errors.map((e) => `layout ${width}: ${e}`));
            await own.context.close();
          }
        }),
      ),
    )),
  );

  // An app's actions beside the viewer's own controls, on narrow phones: the
  // controls wrap without overlapping, and Close stays a whole 44px target
  // inside the screen.
  results.push(
    ...(await Promise.all(
      [320, 375].map((width) =>
        attempt(`photo-toolbar-actions-${width}`, async () => {
          const own = await newPage(browser, {
            viewport: { width, height: 640 },
            reducedMotion: 'reduce',
          });
          try {
            await own.page.goto(origin + '/list?screen=photos&toolbar=actions');
            await own.page.locator(PHOTO).waitFor();
            const controls = await own.page.evaluate(() =>
              [
                ...document.querySelectorAll(
                  '[data-slot=photo-viewer-toolbar] :is(button, input)',
                ),
              ].map((el) => {
                const r = el.getBoundingClientRect();
                return {
                  name: el.getAttribute('aria-label') ?? el.textContent,
                  box: [r.left, r.top, r.right, r.bottom],
                };
              }),
            );
            const inside = controls.every(
              ({ box: [l, t, r] }) => l >= 0 && t >= 0 && r <= width + 0.5,
            );
            const apart = controls.every(({ box: a }, i) =>
              controls
                .slice(i + 1)
                .every(
                  ({ box: b }) =>
                    a[2] <= b[0] + 0.5 ||
                    b[2] <= a[0] + 0.5 ||
                    a[3] <= b[1] + 0.5 ||
                    b[3] <= a[1] + 0.5,
                ),
            );
            const close = controls.at(-1);
            return {
              pass:
                controls.length === 6 &&
                close?.name === 'Close' &&
                close.box[2] - close.box[0] >= 44 &&
                close.box[3] - close.box[1] >= 44 &&
                inside &&
                apart,
              controls,
            };
          } finally {
            errors.push(...own.errors.map((e) => `toolbar ${width}: ${e}`));
            await own.context.close();
          }
        }),
      ),
    )),
  );

  results.push(
    await attempt('photo-real-pinch', async () => {
      if (engine !== 'chromium')
        return { pass: false, skip: 'no synthesized pinch outside Chromium' };
      const own = await newPage(browser, {
        viewport: { width: 375, height: 812 },
        hasTouch: true,
        isMobile: true,
      });
      try {
        await article(own.page, (l) => l.tap());
        await openOn(own.page, lead, (l) => l.tap());
        const before = await viewOf(own.page);
        const cdp = await own.context.newCDPSession(own.page);
        // Two fingers on the photo, moved apart to twice their distance.
        await cdp.send('Input.synthesizePinchGesture', {
          x: 187,
          y: 406,
          scaleFactor: 2,
          relativeSpeed: 400,
          gestureSourceType: 'touch',
        });
        const after = await viewOf(own.page);
        const page = await own.page.evaluate(
          () => window.visualViewport?.scale,
        );
        return {
          pass: after.scale > before.scale * 1.5 && page === 1,
          before,
          after,
          page,
        };
      } finally {
        errors.push(...own.errors.map((e) => `photo-real-pinch: ${e}`));
        await own.context.close();
      }
    }),
  );
  results.push({ id: 'no-page-errors', pass: errors.length === 0, errors });
  return results;
}
