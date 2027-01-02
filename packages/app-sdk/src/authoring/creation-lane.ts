import type { Creation } from '@sempods/client-sdk/edit';
import { Lane, type LaneScope, type MutationOutcome } from './lane.js';

/** A creation captured for sending: its draft and its command (IRI, body). */
export interface Captured<D> {
  readonly draft: D;
  readonly creation: Creation;
  /** Held for an explicit retry under the same IRI after observed absence. */
  readonly retry: boolean;
  /** Created, acknowledged as present or discarded: never sent again. */
  readonly settled: boolean;
}
/** Only the lane changes these, on the one object every form refers to. */
type Recovery = { -readonly [K in 'retry' | 'settled']: boolean };

/** Recovery for a submission made without read access. */
export interface WriteOnlyRecovery {
  /** The address of the original submission, also after remounting. */
  readonly iri: string;
  /** Discards local recovery. The entry may still have arrived. */
  readonly onClose: () => void;
  /** Available only while allowed to write and the address was not taken. */
  readonly onSendAgain?: () => Promise<void>;
}

/**
 * Internal: the write lane of one creation form name (see `useCreation`'s
 * `id`), owned by the app controller. Besides the write itself it owns the
 * captured creation and its recovery, so every form of that name, also one
 * hidden, shown again or remounted, shows the same open creation and none
 * sends it afresh:
 *
 * - `capture` records the draft and command a form is about to send; sending
 *   it again (a retry, or after a failure) reuses the same IRI and body.
 * - A confirmed creation settles it.
 * - Acknowledging a checked unresolved creation (`resolve`) holds it for an
 *   explicit retry when the Pod showed it absent, and settles it when present.
 * - Discarding on leave settles it.
 *
 * It imports nothing from React, so a headless host can drive it too.
 */
export class CreationLane<D> extends Lane<D> {
  captured: Captured<D> | null = null;
  /** Read loss after dispatch must never enable a blind resend. */
  private writeOnly = false;

  /** Records what a form is about to send; returns the captured creation. */
  capture(draft: D, creation: Creation): Captured<D> {
    this.captured = { draft, creation, retry: false, settled: false };
    return this.captured;
  }
  send({ creation }: Captured<D>) {
    return this.execute('create', creation.iri, (view) => {
      this.writeOnly = !view.getSnapshot().read;
      return creation.run({ readBack: !this.writeOnly });
    });
  }
  /** The open creation every form of this name shows, locked, if any. */
  open(): Captured<D> | null {
    const captured = this.captured;
    return captured && (this.pending || this.unresolved || captured.retry)
      ? captured
      : null;
  }
  /**
   * Acknowledges a checked unresolved creation: held for a same-IRI retry when
   * absent, settled when present (the original write may still land, so an
   * absent one is never given up silently).
   */
  resolve() {
    if (!this.isChecked()) return;
    const captured = this.captured;
    if (this.absent && captured) (captured as Recovery).retry = true;
    else this.settle();
    this.acknowledge();
  }
  outstanding() {
    return super.outstanding() || Boolean(this.captured?.retry);
  }
  guard(scope: LaneScope) {
    const guard = super.guard(scope);
    return {
      ...guard,
      // A creation held for a retry asks before it is left, too.
      dirty: () => guard.dirty() || Boolean(this.captured?.retry),
      discard: () => {
        this.settle();
        guard.discard();
      },
    };
  }
  notice(starts: number) {
    return { ...super.notice(starts), onAcknowledge: () => this.resolve() };
  }
  /** Only the notice for this attempt may close or resend it, even across forms. */
  writeOnlyActions(shown: {
    readonly current: boolean;
  }): WriteOnlyRecovery | undefined {
    const captured = this.captured;
    const outcome = this.state?.outcome;
    if (
      !this.writeOnly ||
      !captured ||
      outcome?.kind !== 'unconfirmed' ||
      this.readable()
    )
      return;
    const current = () =>
      shown.current &&
      this.unresolved &&
      this.eligible() &&
      this.state?.outcome === outcome &&
      !this.readable();
    const canSend = () =>
      !('occupied' in outcome && outcome.occupied) &&
      this.canWrite(this.view.getSnapshot().write);
    const onSendAgain = async () => {
      if (!current() || !canSend()) return;
      // Only this explicit action releases the lock. execute takes the
      // pending lock synchronously, before notifying any form.
      this.unresolved = false;
      await this.send(captured);
    };
    return {
      iri: captured.creation.iri,
      ...(canSend() ? { onSendAgain } : {}),
      onClose: () => {
        if (!current()) return;
        this.settle();
        this.acknowledge();
      },
    };
  }
  protected onOutcome(outcome: MutationOutcome<D>) {
    if (outcome.kind === 'created') this.settle();
  }
  /** The captured creation is done: marked settled (forms that sent it reset). */
  private settle() {
    if (this.captured) (this.captured as Recovery).settled = true;
    this.captured = null;
  }
}
