'use client';


import type { ReactNode, MouseEvent, Ref, AriaAttributes } from 'react';
import { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useFold } from '../../lib/adminView';
import { Button } from '../ui/button';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';
import { GlassLens } from '../liquid-glass/glass-lens';
import { useGlassOn } from '../../hooks/useGlassOn';
import { Switch } from '../ui/switch';
import { Badge, badgeVariants } from '../ui/badge';

/** A card title reduced to a stable scroll target: `"Listener requests"` →
 *  `"listener-requests"`. Shared so a jump table can spell the same slug. */
export function cardAnchor(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export interface EyebrowProps {
  children?: ReactNode;
  className?: string;
}

export function Eyebrow({ children, className }: EyebrowProps) {
  return <span className={cn('eyebrow text-muted', className)}>{children}</span>;
}

export interface CardProps {
  title?: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  children?: ReactNode;
  className?: string;
  bodyClass?: string;
  headClass?: string;
  headingLevel?: 2 | 3;
  // Drops the box border/background and side padding, for sections inside
  // EditorDialog (.card.is-flat in globals.css).
  flat?: boolean;
  /**
   * Scroll-target slug, exposed as `data-card`. Defaults to the slugged title;
   * pass one explicitly when the title is not a plain string.
   */
  anchor?: string;
  /** Lets the card fold to its header on a phone, remembered under this key. */
  foldKey?: string;
  /** Starts folded until the operator says otherwise. */
  foldShut?: boolean;
  /** Holds the card open: something in it is live. */
  foldHold?: boolean;
}

export function Card(props: CardProps) {
  return props.foldKey ? <FoldingCard {...props} foldKey={props.foldKey} /> : <CardFrame {...props} />;
}

function FoldingCard(props: CardProps & { foldKey: string }) {
  const [shut, toggle] = useFold(props.foldKey, !!props.foldShut);
  // A live state is never folded away, and the button goes with it: pressing it
  // would do nothing in sight.
  return <CardFrame {...props} fold={props.foldHold ? undefined : { shut, toggle }} />;
}

function CardFrame({
  title, sub, right, children, className, bodyClass, headClass, flat, anchor, headingLevel, fold,
}: CardProps & { fold?: { shut: boolean; toggle: () => void } }) {
  const Heading = headingLevel === 2 ? 'h2' : headingLevel === 3 ? 'h3' : 'span';
  // Only a plain-string title is slugged; an interpolated one would give a slug
  // that moves with the data.
  const slug = anchor ?? (typeof title === 'string' ? cardAnchor(title) : undefined);
  const bodyId = useId();
  return (
    <section
      data-card={slug}
      data-folded={fold?.shut ? '' : undefined}
      className={cn('card', flat && 'is-flat', className)}
    >
      {(title || right) && (
        <div className={cn('card-head', fold && 'relative', headClass)}>
          {title && <Heading className="title">{title}</Heading>}
          {sub && <span className="sub">{sub}</span>}
          {right && <span className="right" data-over-fold={fold ? '' : undefined}>{right}</span>}
          {fold && (
            /* The whole bar is the button on a phone; `data-over-fold` keeps the
               header's own links and buttons on top of it. */
            <button
              type="button"
              aria-expanded={!fold.shut}
              aria-controls={bodyId}
              aria-label={typeof title === 'string' ? title : 'Card'}
              onClick={fold.toggle}
              className="v3-focus absolute inset-0 flex cursor-pointer items-center justify-end border-0 bg-transparent pr-3.5 text-ink sm:hidden"
            >
              <ChevronDown
                size={16}
                aria-hidden
                className={cn('transition-transform', !fold.shut && 'rotate-180')}
              />
            </button>
          )}
        </div>
      )}
      <div id={fold ? bodyId : undefined} className={cn('card-body', bodyClass)}>{children}</div>
    </section>
  );
}

export type PillTone = 'default' | 'ink' | 'accent' | 'solid';

export interface PillProps {
  children?: ReactNode;
  tone?: PillTone;
  dot?: boolean;
  className?: string;
  onClick?: () => void;
  title?: string;
  /* Toggle state for a pill used as an on/off chip. Set it and the pill
     reports aria-pressed; leave it off for pills that fire a plain action. */
  pressed?: boolean;
  /* Unavailable but still focusable. Keep passing `onClick` — the pill
     swallows it; dropping it falls back to the Badge <span> and loses the tab stop. */
  disabled?: boolean;
}

/* Tag pill over shadcn Badge. `tone` ∈ ink | accent | solid (default =
   muted outline); `dot` prepends a small currentColor dot.

   With `onClick` this renders a real <button>, not a clickable Badge <span>,
   so chip multi-selects keep a tab stop and Enter/Space. `type="button"` is
   load-bearing inside a <form>. Without `onClick` the Badge path is unchanged. */
export function Pill({ children, tone, dot, className, onClick, title, pressed, disabled }: PillProps) {
  const content = (
    <>
      {dot && <span className="size-1.5 rounded-full bg-current" />}
      {children}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        /* text-start matches the Badge <span>; a <button> centres text by default. */
        className={cn(
          badgeVariants({ variant: tone || 'default' }),
          disabled ? 'cursor-default' : 'cursor-pointer',
          'text-start',
          className,
        )}
        /* aria-disabled, not the `disabled` attribute: it keeps the tab stop so
           the state can be announced. The element stays natively clickable, so
           the handler itself has to refuse the click. */
        onClick={disabled ? undefined : onClick}
        title={title}
        aria-pressed={pressed}
        aria-disabled={disabled || undefined}
      >
        {content}
      </button>
    );
  }
  return (
    <Badge variant={tone || 'default'} className={className} title={title}>
      {content}
    </Badge>
  );
}

export interface MetaChipProps {
  children?: ReactNode;
  accent?: boolean;
  className?: string;
}

/* Read-only facet chip for the roster cards. `accent` flags a hard lock
   (strict filters, pinned feature); `className` lets a caller cap or truncate
   a long value. */
export function MetaChip({ children, accent, className }: MetaChipProps) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center border px-1.5 py-[3px] text-[10px] font-semibold tracking-[0.02em]',
        accent
          ? 'border-[var(--accent)] text-vermilion'
          : 'border-separator-strong text-muted',
        className,
      )}
    >
      {/* `truncate` needs a block of its own: on the flex box itself the text is
          cut mid-letter with no ellipsis. */}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

/* Legacy `tone` → shadcn Button `variant`. `danger` maps to `destructive`. */
type BtnTone = 'solid' | 'accent' | 'danger';

const BTN_VARIANT: Record<BtnTone, 'solid' | 'accent' | 'destructive'> = {
  solid: 'solid',
  accent: 'accent',
  danger: 'destructive',
};

export interface BtnProps {
  children?: ReactNode;
  tone?: BtnTone;
  sm?: boolean;
  lg?: boolean;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  type?: 'button' | 'submit' | 'reset';
  title?: string;
  className?: string;
  /** React 19 passes `ref` as an ordinary prop; declared so callers can reach
   *  the element without dropping down to <Button>. */
  ref?: Ref<HTMLButtonElement>;
  /** Accessible name, for icon-only buttons whose label is the icon. */
  'aria-label'?: string;
  /** Disclosure state, when this button opens a panel/menu it owns. */
  'aria-expanded'?: boolean;
  'aria-pressed'?: boolean;
  'aria-haspopup'?: boolean | 'menu' | 'dialog' | 'listbox' | 'true';
}

export function Btn({
  children,
  tone,
  sm,
  lg,
  onClick,
  disabled,
  type,
  title,
  className,
  ref,
  ...aria
}: BtnProps) {
  return (
    <Button
      ref={ref}
      variant={tone ? BTN_VARIANT[tone] : 'default'}
      size={sm ? 'sm' : lg ? 'lg' : 'default'}
      onClick={onClick}
      disabled={disabled}
      type={type || 'button'}
      title={title}
      className={className}
      {...aria}
    >
      {children}
    </Button>
  );
}

export interface SegOption {
  id: string;
  label: ReactNode;
  /* Hover tooltip, mainly for icon-only tabs (whose accessible name comes from
     an `sr-only` span inside `label`). */
  title?: string;
}

export interface SegProps extends AriaAttributes {
  value: string;
  options: SegOption[];
  accent?: boolean;
  onChange?: (id: string) => void;
  /** Lay the tabs out as a hairline grid that hugs its tabs, with the columns
   *  set by the caller, e.g. `grid-cols-3 @min-[440px]:grid-cols-[repeat(6,auto)]`
   *  (`auto` columns keep each tab its own width; `grid-cols-N` makes them
   *  equal). The group draws the top and left rules and each tab its own right
   *  and bottom ones, so a wrapped row keeps every border, which flex-wrap with
   *  `border-l` does not, and an unselected tab stays the card's own
   *  background, as in the plain layout. Tabs stretch to their row, so a
   *  two-line label never leaves a band. */
  fill?: string;
}

/* Segmented control over shadcn ToggleGroup. Clicking the active item is a
   no-op: the group always keeps a value.

   Where glass may draw (hooks/useGlassOn.ts), a change of value carries the
   selection across as a Liquid Glass lens (components/liquid-glass): the
   selected item's fill is a `data-glass-highlight` span the lens takes its
   colour and corners from, hidden while the lens moves, and the selected label
   reads in the unselected colour while the lens is away from it. At rest it is
   the same flat square fill as without glass, and lite mode keeps the old
   markup whole. */
export function Seg({ value, options, accent, onChange, fill, ...aria }: SegProps) {
  const glass = useGlassOn();
  const onFill = accent ? 'bg-[var(--accent)]' : 'bg-ink';
  const onText = accent ? 'data-[state=on]:text-white' : 'data-[state=on]:text-bg';
  return (
    <ToggleGroup
      {...aria}
      type="single"
      value={value}
      onValueChange={(v: string) => { if (v && onChange) onChange(v); }}
      data-glass-host={glass ? '' : undefined}
      // w-fit/max-w-full keep the control hugging its tabs; a parent `.field`
      // (align-items:stretch) would otherwise stretch it to full width.
      className={cn(
        fill
          ? cn('inline-grid w-fit max-w-full items-stretch gap-0 border-t border-l border-ink', fill)
          : 'inline-flex w-fit max-w-full flex-wrap items-stretch justify-start gap-0 border-t border-l border-ink',
        glass && 'relative isolate',
      )}
    >
      {glass && <GlassLens value={value} />}
      {options.map(o => {
        const selected = o.id === value;
        return (
          <ToggleGroupItem
            key={o.id}
            value={o.id}
            title={o.title}
            className={cn(
              'h-auto min-w-0 rounded-none border-0 px-[13px] py-[7px] text-[10px] font-bold tracking-[0.18em] text-ink uppercase',
              'hover:bg-[var(--ink-soft)] hover:text-ink',
              // Each cell draws its right and bottom rule and the group its top and
              // left, so options that wrap on a phone still close as full rows.
              'border-r border-b border-ink',
              fill ? 'h-full w-full bg-transparent' : 'grow',
              glass
                ? cn(
                    'relative transition-none data-[state=on]:bg-transparent',
                    // Behind data-[state=on] like the plain markup, so it
                    // outranks the base text-ink; the travelling rule stacks
                    // one more attribute to outrank it in turn.
                    selected && cn(onText, 'data-[state=on]:[[data-glass-traveling]_&]:text-ink'),
                  )
                : accent
                  ? 'data-[state=on]:bg-[var(--accent)] data-[state=on]:text-white'
                  : 'data-[state=on]:bg-ink data-[state=on]:text-bg',
            )}
          >
            {glass ? (
              <>
                {selected && (
                  <span
                    aria-hidden="true"
                    data-glass-highlight=""
                    className={cn('absolute inset-0 rounded-none [[data-glass-moving]_&]:opacity-0', onFill)}
                  />
                )}
                <span className="relative z-20">{o.label}</span>
              </>
            ) : o.label}
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}

export interface ToggleProps {
  on?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  /** Accessible name; the switch renders no text of its own. Required so tsc
   *  catches a call site that forgets one. */
  ariaLabel: string;
}

export function Toggle({ on, onClick, disabled, ariaLabel }: ToggleProps) {
  return (
    <Switch
      checked={!!on}
      onCheckedChange={onClick ? () => onClick() : undefined}
      disabled={disabled}
      aria-label={ariaLabel}
    />
  );
}

export interface MetricProps {
  n: ReactNode;
  l: ReactNode;
  accent?: boolean;
}

export function Metric({ n, l, accent }: MetricProps) {
  return (
    <div className={cn('metric', accent && 'accent')}>
      <div className="n mono-num">{n}</div>
      <div className="l">{l}</div>
    </div>
  );
}
