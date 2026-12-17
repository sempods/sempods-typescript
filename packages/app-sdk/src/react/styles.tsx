/** Internal shared baseline. Public tokens inherit from the host; no style registry.
 * Without them, the fallbacks are a sage palette with outlined primary actions. A UI kit
 * restyles both action roles through their surface, text and border tokens. */
export function SdkStyles() {
  return (
    <style href="sempods-sdk" precedence="sempods">
      {layered(styles)}
    </style>
  );
}

/**
 * Internal: puts an SDK sheet into the `sempods` cascade layer. React inserts
 * the first hoisted sheet at the start of the head, so this statement usually
 * fixes the page's layer order: `sempods` above a reset in `base` (Tailwind's
 * preflight) and below every layer declared later, such as Tailwind's
 * `components` and `utilities`. Unlayered host rules win over all of it.
 */
export function layered(css: string): string {
  return `@layer base, sempods;\n@layer sempods {${css}}\n`;
}
const surfaces =
  ':where([data-sempods-ui="access"], [data-sempods-ui="editor"], [data-sempods-ui="notice"], [data-sempods-ui="prompt"], [data-sempods-ui="toast"], .sp-sdk-dialog)';
const styles = `
:where([data-sempods-ui]) {
  --sp-bg:var(--sempods-bg,light-dark(#f7f9f7,#131b18));
  --sp-text:var(--sempods-text,light-dark(#26382f,#e5ede8));
  --sp-muted:var(--sempods-muted,light-dark(#52665a,#b0c0b6));
  --sp-line:var(--sempods-line,light-dark(#dce5df,#364a3d));
  --sp-accent:var(--sempods-accent,light-dark(#3e6b56,#a2cbb4));
  --sp-on-accent:var(--sempods-on-accent,light-dark(#ffffff,#131b18));
  --sp-field-line:var(--sempods-field-line,light-dark(#7e8d83,#738b7c));
  --sp-primary-bg:var(--sempods-primary-bg,var(--sp-bg));
  --sp-primary-text:var(--sempods-primary-text,var(--sp-accent));
  --sp-primary-border:var(--sempods-primary-border,var(--sp-accent));
  --sp-secondary-bg:var(--sempods-secondary-bg,transparent);
  --sp-secondary-text:var(--sempods-secondary-text,var(--sp-accent));
  --sp-secondary-border:var(--sempods-secondary-border,transparent);
  --sp-focus:var(--sempods-focus,var(--sp-accent));
  --sp-font:var(--sempods-font,system-ui,sans-serif);
  --sp-radius:var(--sempods-radius,8px);
  color:var(--sp-text); font:400 1rem/1.5 var(--sp-font); overflow-wrap:anywhere;
}
:where([data-sempods-ui="access"]) { background:var(--sp-bg); }
${surfaces} :where(.sp-sdk-actions) { display:flex; flex-wrap:wrap; gap:8px; }
${surfaces}, ${surfaces} * { box-sizing:border-box; }
${surfaces} :where(button,input,select,textarea) { font:inherit; max-width:100%; min-width:0; min-height:44px; }
/* Two action roles with three parts each: surface, text, border. Borders keep
   the outer size of 44px; hover mixes a role's text into its surface. */
${surfaces} :where(button) { font-weight:500; border:1px solid var(--sp-secondary-border); border-radius:var(--sp-radius); color:var(--sp-secondary-text); background:var(--sp-secondary-bg); padding:9px 13px; cursor:pointer; }
${surfaces} :where(button:hover:not(:disabled)) { background:color-mix(in oklch,var(--sp-secondary-bg),var(--sp-secondary-text) 8%); }
${surfaces} :where(button.sp-sdk-primary) { color:var(--sp-primary-text); background:var(--sp-primary-bg); border:2px solid var(--sp-primary-border); padding:8px 12px; }
${surfaces} :where(button.sp-sdk-primary:hover:not(:disabled)) { background:color-mix(in oklch,var(--sp-primary-bg),var(--sp-primary-text) 12%); }
${surfaces} :where(input,select,textarea) { color:var(--sp-text); background:var(--sp-bg); border:1px solid var(--sp-field-line); border-radius:var(--sp-radius); padding:10px 12px; }
${surfaces} :where(input:not([type=checkbox]):not([type=radio]),select,textarea) { display:block; width:100%; margin-block:6px 14px; }
${surfaces} :where(input[type=checkbox],input[type=radio]) { width:24px; height:24px; min-height:24px; flex:none; vertical-align:middle; margin:0; margin-inline-end:10px; accent-color:var(--sp-accent); }
/* Only a label whose direct child is the native box: a checkbox whose input sits
   deeper, such as app-ui's (React Aria's hidden input), sizes its label and
   target itself. */
${surfaces} :where(label):has(> input[type=checkbox], > input[type=radio]) { display:inline-flex; align-items:center; min-height:44px; min-width:44px; cursor:pointer; }
${surfaces} :where(:disabled) { opacity:.55; cursor:default; }
${surfaces} :where(:focus-visible) { outline:2px solid var(--sp-focus); outline-offset:3px; }
${surfaces} :where(input:not([type=checkbox]):not([type=radio]),select,textarea):where(:focus-visible) { outline-offset:-1px; }
${surfaces} :where(p) { margin-block:12px; }
${surfaces} :where(dl) { display:grid; gap:12px; margin:12px 0; }
${surfaces} :where(dt) { color:var(--sp-muted); font-size:.875rem; }
${surfaces} :where(dd) { margin:0; white-space:pre-wrap; overflow-wrap:anywhere; }
/* Comparison values: no value and empty text read apart from text; a language tag and a conflict stay visible.
   In the text colour: muted text falls below 4.5:1 on the tinted in-place card. */
${surfaces} :where(dd) :where(dl) { margin:4px 0 0; padding-inline-start:12px; border-inline-start:1px solid var(--sp-line); gap:8px; }
${surfaces} :where(dd) :where(ul) { margin:4px 0 0; padding-inline-start:20px; white-space:normal; }
${surfaces} :where(dd) :where(li) { white-space:pre-wrap; }
${surfaces} :where(.sp-sdk-none) { font-style:italic; }
${surfaces} :where(.sp-sdk-tag) { font-size:.875rem; }
${surfaces} :where(.sp-sdk-conflict) { display:block; font-weight:600; }
${surfaces} :where(details) { color:var(--sp-muted); font-size:.875rem; margin-block:12px; }
${surfaces} :where(summary) { min-height:44px; padding-block:10px; cursor:pointer; }
/* Explicit, so a reset such as Tailwind's preflight (margin:0) keeps modals centred. */
:where(.sp-sdk-dialog) { margin:auto; background:var(--sp-bg); border:0; border-radius:calc(var(--sp-radius) * 1.5); padding:24px; max-width:min(420px,calc(100vw - 32px)); box-shadow:0 12px 32px rgb(0 0 0 / .2); }
:where(.sp-sdk-dialog)::backdrop { background:rgb(0 0 0 / .45); }
:where(.sp-sdk-dialog) :where(h2) { font-size:1.25rem; font-weight:600; margin:0 0 8px; }
:where(.sp-sdk-dialog) :where(.sp-sdk-actions) { justify-content:flex-end; margin-top:20px; }
:where([data-sempods-ui="notice"]) { margin-block:12px; }
:where([data-sempods-ui="notice"][role=alert]) { border-inline-start:2px solid var(--sp-accent); padding-inline-start:12px; }
:where([data-sempods-ui="editor"]) { margin-block:16px; }
/* The editor's row ends with Cancel and Save, as a confirmation does; the independent
   Remove leads, set apart by the free space and at least 24px. Wrapped rows stay at the end. */
:where([data-sempods-ui="editor"]) > :where(.sp-sdk-actions) { justify-content:flex-end; }
:where([data-sempods-ui="editor"]) > :where(.sp-sdk-actions) > :where(.sp-sdk-apart) { color:var(--sp-muted); margin-inline-end:auto; }
:where([data-sempods-ui="editor"]) > :where(.sp-sdk-actions) > :where(.sp-sdk-apart + *) { margin-inline-start:16px; }
:where([data-sempods-ui="editor"][data-inline]) { margin-block:4px; padding:8px; border-radius:calc(var(--sp-radius) * 1.5); background:color-mix(in srgb,var(--sp-accent) 5%,transparent); }
:where([data-sempods-ui="editor"][data-inline]) :where(input:not([type=checkbox]):not([type=radio]),select,textarea) { margin-block:0 8px; }
:where([data-sempods-ui="editor"][data-presentation="plain"]) { margin-block:0; }
:where([data-sempods-ui="editor"][data-presentation="plain"]) > :where(fieldset) { display:grid; gap:12px; min-inline-size:0; }
:where([data-sempods-ui="editor"][data-presentation="plain"]) :where(input:not([type=checkbox]):not([type=radio]),select,textarea) { margin-block:6px 0; }
:where([data-sempods-ui="editor"][data-presentation="plain"]) > :where(.sp-sdk-actions) { margin-block-start:24px; }
/* In a host frame (data-sempods-frame, such as app-ui's ScreenDialog) the plain editor's
   actions are the frame's footer: a fixed row that stays at the frame's bottom while
   the content scrolls, its divider across the frame's padding to both edges, its
   buttons inset by that padding again (safe area included), so they line up with the
   fields. The frame states its padding and surface in --sempods-frame-*. As the frame's
   last content, the row also covers the frame's bottom space, unless an outcome notice
   follows it; content after the editor keeps that space. A fixed row: in a flex column
   it neither grows nor shrinks. The frame scrolls a focused field clear of the row's
   height, which the editor measures as --sempods-frame-footer (wrapped rows included;
   one row until measured). Below 20rem high (a phone in landscape with its keyboard)
   the row scrolls with the content instead, so it never covers the focused field and
   nothing is reserved. */
:where([data-sempods-frame]) :where([data-sempods-ui="editor"][data-presentation="plain"]) > :where(.sp-sdk-actions) { position:sticky; bottom:0; z-index:1; flex:none; margin-left:calc(-1 * var(--sempods-frame-left,0px)); margin-right:calc(-1 * var(--sempods-frame-right,0px)); padding:16px var(--sempods-frame-right,0px) var(--sempods-frame-bottom,0px) var(--sempods-frame-left,0px); border-top:1px solid var(--sp-line); background:var(--sempods-frame-bg,var(--sp-bg)); }
:where([data-sempods-frame]) :where([data-sempods-ui="editor"][data-presentation="plain"]:last-child) > :where(.sp-sdk-actions:not(:has(~ [data-sempods-ui="notice"]))) { margin-bottom:calc(-1 * var(--sempods-frame-bottom,0px)); }
:where([data-sempods-frame]:has([data-sempods-ui="editor"][data-presentation="plain"] > .sp-sdk-actions)) { scroll-padding-bottom:var(--sempods-frame-footer,calc(61px + var(--sempods-frame-bottom,0px))); }
@media (height < 20rem) {
  :where([data-sempods-frame]) :where([data-sempods-ui="editor"][data-presentation="plain"]) > :where(.sp-sdk-actions) { position:static; }
  :where([data-sempods-frame]:has([data-sempods-ui="editor"][data-presentation="plain"] > .sp-sdk-actions)) { scroll-padding-bottom:0; }
}
:where([data-sempods-ui="editor"]) > :where(section) { border-block:1px solid var(--sp-line); padding-block:12px; margin-block:16px; }
:where([data-sempods-ui="editor"]) :where(h3) { font-size:1rem; font-weight:600; margin-block:16px 8px; }
:where([data-sempods-ui="editor"]) > :where(section) > :where(button) { margin-block:4px; }
/* The review comes first: its heading names the decision, a divider below sets it
   apart from the fields. Its own width decides the layout (a row, a card or a
   dialog): stacked pairs, each value beside its label, and two columns from 34rem,
   where the field rows' column headings name the values and a draft without fields
   keeps a label above each. */
:where([data-sempods-ui="editor"]) > :where([data-sempods-ui="review"]) { container-type:inline-size; border-block-start:0; padding-block:0; margin-block:0 16px; }
:where([data-sempods-ui="review"]) > :where(h3:first-child) { margin-block-start:0; }
:where([data-sempods-ui="review"]) :where(.sp-sdk-columns) { color:var(--sp-muted); font-size:.875rem; margin-block:12px 4px; }
:where([data-sempods-ui="review"]) :where(.sp-sdk-columns:not([data-caption])), :where([data-sempods-ui="review"]) :where(.sp-sdk-columns) > :where([aria-hidden]) { display:none; }
:where([data-sempods-ui="review"]) :where(.sp-sdk-columns) + :where(dl) { margin-block-start:4px; }
:where([data-sempods-ui="review"]) :where([data-sempods-ui="comparison"]) > :where(div) > :where(dt) { color:var(--sp-text); font-size:1rem; font-weight:600; }
:where([data-sempods-ui="review"]) :where(.sp-sdk-pair) { margin:2px 0 0; padding:0; border:0; gap:2px; }
:where([data-sempods-ui="review"]) :where(.sp-sdk-pair) > :where(div) { display:flex; flex-wrap:wrap; column-gap:12px; }
:where([data-sempods-ui="review"]) :where(.sp-sdk-pair) > :where(div) > :where(dt) { flex:0 0 9rem; line-height:1.5rem; padding-block-start:1px; }
:where([data-sempods-ui="review"]) :where(.sp-sdk-pair) > :where(div) > :where(dd) { flex:1 1 10rem; min-width:0; }
:where([data-sempods-ui="review"]) :where(.sp-sdk-note) { margin:4px 0 0; font-size:.875rem; font-style:italic; }
:where([data-sempods-ui="review"]) > :where(details) { color:var(--sp-text); font-size:1rem; }
:where([data-sempods-ui="review"]) > :where(details) > :where(summary) { width:fit-content; color:var(--sp-secondary-text); font-weight:500; }
/* The actions end the review and stay at the bottom edge while any of it shows,
   above a frame's footer (its measured height); a phone gives each its own row.
   Below 30rem high those rows would cover the comparison and the footer, so
   they scroll with the review; in one row (from 34rem wide) they stay from
   20rem high, below which the footer scrolls with the content too. */
:where([data-sempods-ui="review"]) > :where(.sp-sdk-actions) { position:sticky; bottom:0; z-index:1; justify-content:flex-end; margin-block-start:12px; padding-block:12px calc(12px + env(safe-area-inset-bottom,0px)); border-block-start:1px solid var(--sp-line); background:var(--sp-bg); }
:where([data-sempods-ui="review"]) > :where(.sp-sdk-actions) > :where(button) { flex:1 1 auto; }
:where([data-sempods-ui="editor"][data-inline]) > :where([data-sempods-ui="review"]) > :where(.sp-sdk-actions) { background:color-mix(in srgb,var(--sp-accent) 5%,var(--sp-bg)); }
:where([data-sempods-frame]) :where([data-sempods-ui="editor"][data-presentation="plain"]) > :where([data-sempods-ui="review"]) > :where(.sp-sdk-actions) { bottom:var(--sp-footer,calc(61px + var(--sempods-frame-bottom,0px))); padding-block-end:12px; background:var(--sempods-frame-bg,var(--sp-bg)); }
@media (height < 30rem) { :where([data-sempods-ui="review"]) > :where(.sp-sdk-actions) { position:static; } }
@container (min-width:34rem) {
  :where([data-sempods-ui="review"]) :where(.sp-sdk-columns), :where([data-sempods-ui="review"]) :where([data-sempods-ui="comparison"]) > :where(div) { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,2fr) minmax(0,2fr); column-gap:16px; }
  :where([data-sempods-ui="review"]) :where(.sp-sdk-columns) > :where([aria-hidden]) { display:block; }
  :where([data-sempods-ui="review"]) :where([data-sempods-ui="comparison"]) > :where(div) > :where(dd) { grid-column:2 / -1; }
  :where([data-sempods-ui="review"]) :where(.sp-sdk-pair) { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); column-gap:16px; margin:0; }
  :where([data-sempods-ui="review"]) :where(.sp-sdk-pair) > :where(div) { display:block; }
  :where([data-sempods-ui="review"]) :where([data-sempods-ui="comparison"]) :where(.sp-sdk-pair) > :where(div) > :where(dt) { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
  :where([data-sempods-ui="review"]) > :where(.sp-sdk-actions) > :where(button) { flex:0 1 auto; }
  @media (height >= 20rem) { :where([data-sempods-ui="review"]) > :where(.sp-sdk-actions) { position:sticky; } }
}
:where([data-sempods-ui="remove-button"]) { display:inline-grid; place-items:center; flex:none; box-sizing:border-box; min-width:44px; min-height:44px; padding:0 10px; border:0; border-radius:calc(var(--sp-radius) * 2.75); color:var(--sp-muted); background:transparent; font-weight:500; cursor:pointer; }
:where([data-sempods-ui="remove-button"]:hover:not(:disabled)) { color:var(--sp-text); background:color-mix(in srgb,var(--sp-accent) 8%,transparent); }
:where([data-sempods-ui="remove-button"]:disabled) { opacity:.55; cursor:default; }
:where([data-sempods-ui="remove-button"]:focus-visible) { outline:2px solid var(--sp-focus); outline-offset:3px; }
`;
