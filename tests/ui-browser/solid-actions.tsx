import { ActionButton, ActionLink, Button, LinkButton } from '@sempods/app-ui';

/**
 * Filled primary controls on curved edges (`?screen=solid`, #440): the
 * default `Button` and `LinkButton`, `ActionButton` in each shape and an
 * `ActionLink`, without content where the shape alone matters, beside the
 * variants that keep their surface inside the border, and a disabled one.
 */
export function SolidGate() {
  return (
    <main className="gate-main">
      <div className="flex flex-wrap items-center gap-4 p-4">
        <Button>Solid button</Button>
        <LinkButton href="#solid">Solid link button</LinkButton>
        <ActionButton>Solid pill</ActionButton>
        <ActionButton shape="round-sm" label="Solid small round" />
        <ActionButton shape="round" label="Solid round" />
        <ActionButton shape="round-lg" label="Solid large round" />
        <ActionLink href="#solid" shape="round" label="Solid action link" />
        <Button isDisabled>Solid disabled</Button>
      </div>
      <div className="flex flex-wrap items-center gap-4 p-4">
        <Button variant="outline">Outline button</Button>
        <ActionButton variant="secondary">Secondary pill</ActionButton>
        <ActionButton variant="ghost" shape="round" label="Ghost round" />
        <Button variant="destructive">Destructive button</Button>
      </div>
    </main>
  );
}
