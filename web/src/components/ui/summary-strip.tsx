import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Button } from './button';
import { Skeleton } from './skeleton';

// SummaryStrip (design/specs/components/summary-strip.md): labelled figures of one scope. It shows
// what the endpoint returned (or the explanatory totals the catalog allows) — it never computes
// money. A figure that could not load reads **—** with its own retry, never R$ 0,00; figures never
// animate.

export type SummaryFigure =
  | { readonly kind: 'value'; readonly value: ReactNode }
  | { readonly kind: 'loading' }
  | { readonly kind: 'unavailable'; readonly retry?: () => void };

export interface SummaryItem {
  readonly label: ReactNode;
  readonly figure: SummaryFigure;
  /** Scope or provenance (**ainda não enviada**, **Subtotal desta página**). */
  readonly caption?: ReactNode;
}

// Items size to their own figure and wrap the strip (never shrinking a figure to fit): each takes
// its content width, at least 10em, grows to fill the row, and starts a new row when the figure
// does not fit — so enlarged text gives fewer columns instead of broken figures. Each item draws
// its top and start rule; the ones on the strip's outer edge are clipped under its border.
const itemRules = cn(
  'flex min-w-[min(100%,10em)] max-w-full grow basis-auto flex-col gap-stack-xs p-inset-panel',
  '-ms-px -mt-px border-s border-t border-border-subtle',
);

/**
 * One figure composed by the screen (label above value, optional caption). The value is the
 * first `<dd>`, so its text is read as **{label}: {value}**.
 */
export function SummaryStripItem({
  label,
  value,
  caption,
  testId,
  secondary = false,
}: {
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly caption?: ReactNode;
  readonly testId?: string;
  /** Explanatory figure, visually secondary to the official one. */
  readonly secondary?: boolean;
}) {
  return (
    <div className={itemRules} data-testid={testId}>
      <dt className="type-table-header text-text-muted">{label}</dt>
      <dd
        className={cn(
          'type-summary-value tabular-nums text-text-primary [overflow-wrap:anywhere]',
          secondary && 'text-text-secondary',
        )}
      >
        {value}
      </dd>
      {caption ? <dd className="type-helper text-text-muted">{caption}</dd> : null}
    </div>
  );
}

export function SummaryStrip({
  items = [],
  children,
  variant = 'totals',
  label,
  className,
}: {
  readonly items?: readonly SummaryItem[];
  /** Composed figures (`SummaryStripItem`), after any `items`. */
  readonly children?: ReactNode;
  /** `explanatory`: figures derived for explanation only, visually secondary to the official one. */
  readonly variant?: 'totals' | 'explanatory' | 'signed';
  /** The strip's name when it stands alone (**Prévia da diferença · ainda não enviada**). */
  readonly label?: string;
  readonly className?: string;
}) {
  const loading = items.some((item) => item.figure.kind === 'loading');
  return (
    <dl
      aria-label={label}
      aria-busy={loading || undefined}
      className={cn(
        'flex min-w-0 flex-wrap overflow-hidden rounded-panel border border-border-default bg-surface-default',
        className,
      )}
    >
      {items.map((item, index) => (
        <div key={index} className={itemRules}>
          <dt className="type-table-header text-text-muted">{item.label}</dt>
          <dd
            className={cn(
              'type-summary-value text-text-primary [overflow-wrap:anywhere]',
              variant === 'explanatory' && 'text-text-secondary',
            )}
          >
            {item.figure.kind === 'value' ? (
              item.figure.value
            ) : item.figure.kind === 'loading' ? (
              <Skeleton className="w-[6ch]" />
            ) : (
              <span className="flex flex-wrap items-baseline gap-inline-md">
                <span>—</span>
                {item.figure.retry ? (
                  <Button variant="text" size="small" onClick={item.figure.retry}>
                    Tentar novamente
                  </Button>
                ) : null}
              </span>
            )}
          </dd>
          {item.figure.kind === 'unavailable' ? (
            <dd className="type-helper text-feedback-danger-fg">Não foi possível carregar</dd>
          ) : item.caption ? (
            <dd className="type-helper text-text-muted">{item.caption}</dd>
          ) : null}
        </div>
      ))}
      {children}
    </dl>
  );
}
