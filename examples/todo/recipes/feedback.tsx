import { fields, text } from '@sempods/client-sdk/edit';
import { UpdateNotice, useCreation } from '@sempods/app-sdk/react';

const feedback = fields(
  { message: text('https://schema.org/text', { language: null, trim: true }) },
  { type: 'https://schema.org/Comment' },
);

/** Mount inside SempodsProvider, outside TargetScreen. The inbox IRI is known. */
export function FeedbackForm({ inbox }: { readonly inbox: string }) {
  const entry = useCreation(feedback, {
    initial: { message: '' },
    collection: 'feedback',
    context: inbox,
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (entry.canCreate) void entry.create();
      }}
    >
      <label>
        Feedback
        <textarea
          disabled={!entry.canEdit}
          value={entry.draft.message}
          onChange={(event) => entry.change({ message: event.target.value })}
        />
      </label>
      <button type="submit" disabled={!entry.canCreate}>
        Send
      </button>
      <UpdateNotice {...entry.notice} />
    </form>
  );
}
