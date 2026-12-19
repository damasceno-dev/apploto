import type { ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { ThemeControl } from '@/theme/theme-control';
export function IdentitySheet({
  title,
  wide = false,
  children,
}: {
  readonly title: string;
  /** Account forms use the form width (`spacing.size.form-max`) instead of the dialog width. */
  readonly wide?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-stack-md bg-nav-bg p-4 text-nav-text-strong">
        <span className="type-section-title">Lotero</span>
        <ThemeControl iconsOnly />
      </header>
      <main
        className={`mx-auto ${wide ? 'max-w-form-max' : 'max-w-dialog-max'} px-page-inline-compact py-page-block-start`}
      >
        <Card variant="sheet" eyebrow="Lotero">
          <h1 tabIndex={-1} data-screen-title className="type-page-title outline-none">
            {title}
          </h1>
          {children}
        </Card>
      </main>
    </>
  );
}
