import type { ComponentProps, ReactNode } from 'react';
import type { ContextSource } from '@sempods/app-sdk/react';
import { cn } from 'cn';
import { Badge } from '../components/badge.js';

export interface SourceBadgeProps extends Omit<
  ComponentProps<'span'>,
  'children'
> {
  /** The row's source from `useContextSources().of(...)`, or `null`. */
  readonly source: ContextSource | null;
  /**
   * Shown while the source is `null` (its Pod has not listed the Context
   * yet). Without it, nothing renders then.
   */
  readonly placeholder?: ReactNode;
}

// Written out, so Tailwind finds each class (styles.css, `--source-tint-*`).
const tints = [
  'bg-(--source-tint-0)',
  'bg-(--source-tint-1)',
  'bg-(--source-tint-2)',
  'bg-(--source-tint-3)',
  'bg-(--source-tint-4)',
  'bg-(--source-tint-5)',
  'bg-(--source-tint-6)',
  'bg-(--source-tint-7)',
] as const;

// The outline badge, but wrapping: a long Pod or Context name takes more
// lines instead of being cut, so the corners are less round; in a flex row
// it shrinks instead of pushing its neighbours out. Forced colours drop the
// tint; text and border stay.
const wrapping =
  'h-auto min-h-5 max-w-full min-w-0 shrink justify-start rounded-lg text-start whitespace-normal wrap-anywhere forced-colors:bg-transparent';

/**
 * Names where a row comes from in a view that combines Contexts or Pods:
 * under its title, in its details, beside each area of a grouped
 * confirmation and as the selected value of a destination control. The text
 * (`source.text`) is the identity; a quiet tint from `source.tint` only
 * decorates it and gives way in forced colours. Passive: no role, not
 * focusable, no actions; put those on the row or control around it.
 */
export function SourceBadge({
  source,
  placeholder,
  className,
  ...props
}: SourceBadgeProps) {
  if (!source)
    return placeholder === undefined ? null : (
      <Badge
        variant="outline"
        data-slot="source-badge"
        className={cn(wrapping, 'text-muted-foreground', className)}
        {...props}
      >
        {placeholder}
      </Badge>
    );
  const tint = source.tint % tints.length;
  return (
    <Badge
      variant="outline"
      data-slot="source-badge"
      data-tint={tint}
      className={cn(wrapping, tints[tint], className)}
      {...props}
    >
      {source.text}
    </Badge>
  );
}
