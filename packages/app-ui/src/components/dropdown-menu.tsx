import * as React from 'react';
import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import {
  composeRenderProps,
  Header as HeaderPrimitive,
  MenuItem as MenuItemPrimitive,
  Menu as MenuPrimitive,
  MenuSection as MenuSectionPrimitive,
  MenuTrigger as MenuTriggerPrimitive,
  OverlayTriggerStateContext,
  Popover as PopoverPrimitive,
  Separator as SeparatorPrimitive,
  SubmenuTrigger as SubmenuTriggerPrimitive,
  type MenuItemProps as MenuItemPrimitiveProps,
  type MenuSectionProps as MenuSectionPrimitiveProps,
} from 'react-aria-components';
import { CheckIcon, ChevronRightIcon } from 'lucide-react';

function DropdownMenuTrigger({
  ...props
}: React.ComponentProps<typeof MenuTriggerPrimitive>) {
  return <MenuTriggerPrimitive data-slot="dropdown-menu-trigger" {...props} />;
}

function DropdownMenu({
  'data-slot': dataSlot = 'dropdown-menu-content',
  placement = 'bottom start',
  offset = 4,
  crossOffset = 0,
  className,
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof MenuPrimitive<object>>,
  'children' | 'className'
> &
  Pick<
    React.ComponentProps<typeof PopoverPrimitive>,
    'placement' | 'offset' | 'crossOffset'
  > & {
    'data-slot'?: string;
    className?: string;
    children?: React.ReactNode;
  }) {
  // Opened again during its exit animation, a popover would stay mounted, and
  // its menu takes the focus only on mount: a dialog an item opened, answered
  // at once, left the menu shown without focus or Escape (#391). Each opening
  // mounts a new popover, which ends the old one's exit.
  const isOpen = React.useContext(OverlayTriggerStateContext)?.isOpen ?? false;
  const [opening, setOpening] = React.useState({ isOpen, count: 0 });
  if (opening.isOpen !== isOpen)
    setOpening({ isOpen, count: opening.count + (isOpen ? 1 : 0) });
  // `duration-100` times the keyframes, but `transition-property` defaults to
  // `all`, so the styles React Aria sets before it reveals the popover, such
  // as its position and a hiding opacity, became transitions. On a device
  // with touch points React Aria reveals it two frames late; a menu closed
  // in between waited for transitions that the reveal cancels, and stayed
  // shown with the focus (#426). `transition-none` keeps the keyframes.
  return (
    <PopoverPrimitive
      key={opening.count}
      data-slot={dataSlot}
      placement={placement}
      offset={offset}
      crossOffset={crossOffset}
      className={cn(
        'z-50 w-(--trigger-width) min-w-32 origin-(--trigger-anchor-point) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 transition-none duration-100 outline-none data-entering:animate-in data-entering:fade-in-0 data-entering:zoom-in-95 data-exiting:animate-out data-exiting:overflow-hidden data-exiting:fade-out-0 data-exiting:zoom-out-95 data-[placement=bottom]:slide-in-from-top-2 data-[placement=left]:slide-in-from-right-2 data-[placement=right]:slide-in-from-left-2 data-[placement=top]:slide-in-from-bottom-2',
        className,
      )}
    >
      <MenuPrimitive
        className="max-h-[inherit] overflow-x-hidden overflow-y-auto outline-hidden"
        {...props}
      >
        {children}
      </MenuPrimitive>
    </PopoverPrimitive>
  );
}

function DropdownMenuGroup({
  ...props
}: Omit<MenuSectionPrimitiveProps<object>, 'children'> & {
  children?: React.ReactNode;
}) {
  return <MenuSectionPrimitive data-slot="dropdown-menu-group" {...props} />;
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof HeaderPrimitive> & {
  inset?: boolean;
}) {
  return (
    <HeaderPrimitive
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        'px-1.5 py-1 text-xs font-medium text-muted-foreground data-inset:pl-7',
        className,
      )}
      {...props}
    />
  );
}

const dropdownMenuItemVariants = cva(
  'group/dropdown-menu-item relative flex cursor-default items-center outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      selectionMode: {
        none: "gap-1.5 rounded-md px-1.5 py-1 text-sm [&:is([data-hovered],[data-pressed],[data-focus-visible])]:bg-accent [&:is([data-hovered],[data-pressed],[data-focus-visible])]:text-accent-foreground not-data-[variant=destructive]:[&:is([data-hovered],[data-pressed],[data-focus-visible])]:**:text-accent-foreground data-inset:pl-7 data-[variant=destructive]:text-destructive data-[variant=destructive]:[&:is([data-hovered],[data-pressed],[data-focus-visible])]:bg-destructive/10 data-[variant=destructive]:[&:is([data-hovered],[data-pressed],[data-focus-visible])]:text-destructive dark:data-[variant=destructive]:[&:is([data-hovered],[data-pressed],[data-focus-visible])]:bg-destructive/20 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive",
        single:
          "gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm [&:is([data-hovered],[data-pressed],[data-focus-visible])]:bg-accent [&:is([data-hovered],[data-pressed],[data-focus-visible])]:text-accent-foreground [&:is([data-hovered],[data-pressed],[data-focus-visible])]:**:text-accent-foreground data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4",
        multiple:
          "gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm [&:is([data-hovered],[data-pressed],[data-focus-visible])]:bg-accent [&:is([data-hovered],[data-pressed],[data-focus-visible])]:text-accent-foreground [&:is([data-hovered],[data-pressed],[data-focus-visible])]:**:text-accent-foreground data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4",
      },
    },
  },
);

function DropdownMenuItem({
  className,
  inset,
  variant = 'default',
  children,
  ...props
}: MenuItemPrimitiveProps<object> & {
  inset?: boolean;
  variant?: 'default' | 'destructive';
}) {
  return (
    <MenuItemPrimitive
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      textValue={typeof children === 'string' ? children : props.textValue}
      className={composeRenderProps(className, (className, { selectionMode }) =>
        cn(dropdownMenuItemVariants({ selectionMode }), className),
      )}
      {...props}
    >
      {composeRenderProps(
        children,
        (children, { isSelected, selectionMode }) => (
          <>
            {selectionMode !== 'none' ? (
              <span
                className="pointer-events-none absolute right-2 flex items-center justify-center"
                data-slot={
                  selectionMode === 'single'
                    ? 'dropdown-menu-radio-item-indicator'
                    : 'dropdown-menu-checkbox-item-indicator'
                }
              >
                {isSelected ? <CheckIcon /> : null}
              </span>
            ) : null}
            {children}
          </>
        ),
      )}
    </MenuItemPrimitive>
  );
}

function DropdownMenuSub({
  ...props
}: React.ComponentProps<typeof SubmenuTriggerPrimitive>) {
  return <SubmenuTriggerPrimitive data-slot="dropdown-menu-sub" {...props} />;
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: MenuItemPrimitiveProps<object> & {
  inset?: boolean;
}) {
  return (
    <MenuItemPrimitive
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      textValue={typeof children === 'string' ? children : props.textValue}
      className={cn(
        "flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none [&:is([data-hovered],[data-pressed],[data-focus-visible])]:bg-accent [&:is([data-hovered],[data-pressed],[data-focus-visible])]:text-accent-foreground not-data-[variant=destructive]:[&:is([data-hovered],[data-pressed],[data-focus-visible])]:**:text-accent-foreground data-inset:pl-7 data-open:bg-accent data-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {composeRenderProps(children, (children) => (
        <>
          {children}
          <ChevronRightIcon className="ml-auto" />
        </>
      ))}
    </MenuItemPrimitive>
  );
}

function DropdownMenuSubContent({
  placement = 'end top',
  crossOffset = -3,
  offset = 0,
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenu>) {
  return (
    <DropdownMenu
      data-slot="dropdown-menu-sub-content"
      className={cn(
        'w-auto min-w-[96px] rounded-lg bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/10 duration-100',
        className,
      )}
      placement={placement}
      crossOffset={crossOffset}
      offset={offset}
      {...props}
    />
  );
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SeparatorPrimitive>) {
  return (
    <SeparatorPrimitive
      data-slot="dropdown-menu-separator"
      className={cn('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({
  className,
  ...props
}: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        'ml-auto text-xs tracking-widest text-muted-foreground group-[:is([data-hovered],[data-pressed],[data-focus-visible])]/dropdown-menu-item:text-accent-foreground',
        className,
      )}
      {...props}
    />
  );
}

export {
  DropdownMenuTrigger,
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
