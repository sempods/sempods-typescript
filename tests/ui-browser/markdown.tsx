import { useState } from 'react';
import { AppAccess, TargetScreen } from '@sempods/app-sdk/react';
import { Dialog, DialogHeader, DialogTitle, Input } from '@sempods/app-ui';
import { MarkdownField, MarkdownView } from '@sempods/app-ui/markdown';
import { TaskNotes } from './task-notes';

/**
 * Notes as another app may have stored them: Markdown with emphasis, a
 * typed and a hard line break, lists and a web link, beside embedded HTML, an image,
 * a script address and an image in HTML that a reader must not fetch.
 */
const SAMPLE = [
  '# Plan',
  '',
  'Call **before noon** and ask for *Ms Weber*.',
  'The second line of the paragraph.',
  '',
  'Bring the key  ',
  'and the ladder.',
  '',
  '- Shut off the water',
  '- Read the [manual](https://manual.example/tap)',
  '',
  '1. Photo of the tap',
  '2. Model number',
  '',
  '<img src="https://media.example/html.gif" alt="html"> <b>not bold</b>',
  '',
  '![Photo of the tap](https://media.example/tap.png)',
  '',
  '[run](javascript:window.hacked=1)',
].join('\n');

/** A long draft: 400 headings, each with a paragraph. */
const LONG = Array.from(
  { length: 400 },
  (_, i) => `## Step ${i + 1}\n\nCheck **part ${i + 1}** twice.`,
).join('\n\n');

/**
 * The Markdown entry (`?screen=markdown`, #395). Without `part`, no
 * sign-in: a reading view of `SAMPLE`, and a form with a title and the
 * notes as a `MarkdownField`, followed by a button. `notes=empty` starts the
 * notes empty, `notes=short` with “Buy milk”, `notes=marks` with marks between letters, `notes=boundary` with bold next to a space, `notes=linebreak` with a link over two lines, `notes=long` with a long draft, `write` in the write
 * presentation. `notes=longsource` is the long draft with HTML and
 * `notes=code` a short text with code, both written as Markdown. The draft and the number of changes the field reported are
 * on the page. With `dialog`, an open dialog holds the reading view and the
 * field, without the title (#427). With `fill`, a form of fixed height
 * holds the title, the field with `fill` and a footer, and nothing else
 * (#439). With `part=editor`, after sign-in, the README's
 * `task-notes.tsx` edits the fixture's plumber task in its source Context.
 */
export function MarkdownGate({
  part,
  notes,
  write,
  dialog,
  fill,
}: {
  readonly part: string | null;
  readonly notes: string | null;
  readonly write: boolean;
  readonly dialog: boolean;
  readonly fill: boolean;
}) {
  if (part === 'editor')
    return (
      <main className="gate-main">
        <AppAccess appName="Focus" />
        <TargetScreen>
          <h1>Call the plumber</h1>
          <TaskNotes
            subject={location.origin + '/alice/tasks/1'}
            context={location.origin + '/alice/_system/contexts/work'}
          />
        </TargetScreen>
      </main>
    );
  return (
    <MarkdownForm notes={notes} write={write} dialog={dialog} fill={fill} />
  );
}

function MarkdownForm({
  notes,
  write,
  dialog,
  fill,
}: {
  readonly notes: string | null;
  readonly write: boolean;
  readonly dialog: boolean;
  readonly fill: boolean;
}) {
  const [title, setTitle] = useState('Call the plumber');
  const [value, setValue] = useState(
    () =>
      ({
        empty: '',
        short: 'Buy milk',
        marks: 'a**b**c ab~~c~~',
        boundary: 'Keep **(optional)** items',
        linebreak: '[First\\\nSecond](https://example.org)',
        long: LONG,
        longsource: LONG + '\n\n<b>html</b>',
        code: 'Some `code`',
      })[notes ?? ''] ?? SAMPLE,
  );
  const [changes, setChanges] = useState(0);
  const field = (
    <MarkdownField
      label="Notes"
      value={value}
      defaultPresentation={write ? 'write' : 'read'}
      fill={fill}
      onChange={(source) => {
        setChanges((n) => n + 1);
        setValue(source);
      }}
    />
  );
  const output = (
    <output data-draft={JSON.stringify(value)} data-changes={changes} />
  );
  if (fill)
    return (
      <main className="gate-main">
        <form
          aria-label="Fill"
          className="flex h-[min(36rem,calc(100dvh-2rem))] flex-col gap-4"
          onSubmit={(event) => event.preventDefault()}
        >
          <label className="grid gap-1.5">
            Title
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          {field}
          <footer className="flex justify-end">
            <button type="button">Save</button>
          </footer>
        </form>
        {output}
      </main>
    );
  if (dialog)
    return (
      <main className="gate-main">
        <Dialog
          isOpen
          showCloseButton={false}
          isDismissable={false}
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        >
          <DialogHeader>
            <DialogTitle>Call the plumber</DialogTitle>
          </DialogHeader>
          <section aria-label="Task details">
            <MarkdownView source={SAMPLE} />
          </section>
          {field}
        </Dialog>
        {output}
      </main>
    );
  return (
    <main className="gate-main">
      <section aria-label="Task details">
        <h2>Task details</h2>
        <MarkdownView source={SAMPLE} />
      </section>
      <form className="grid gap-5" onSubmit={(event) => event.preventDefault()}>
        <h2>Edit</h2>
        <label className="grid gap-1.5">
          Title
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        {field}
        <button type="button">After the notes</button>
      </form>
      {output}
    </main>
  );
}
