import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/primitives';
import { CheckField } from '@/tools/shared/controls';
import { BRAND } from '@/config/brand';
import { buildReport, systemInfo } from '@/utils/report';

/**
 * Report a problem without leaving the page, so the tool keeps its file and settings.
 * Nothing is sent from here: the person copies the report or opens their own email or GitHub.
 */
/**
 * `returnFocus` is the control that opened the dialog. Safari does not focus a button when it is clicked,
 * so `document.activeElement` alone would send focus back to the page body on close.
 */
export function ReportDialog({ where, error, onClose, returnFocus }: { where: string; error: string; onClose(): void; returnFocus?: HTMLElement | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState('');
  const [includeInfo, setIncludeInfo] = useState(true);
  const [copied, setCopied] = useState<'yes' | 'blocked' | null>(null);
  const info = useMemo(systemInfo, []);
  const what = `I got this error: ${error}${note.trim() ? `\n\n${note.trim()}` : ''}`;
  const report = buildReport({ kind: 'bug', where, what, info: includeInfo ? info : null });

  // Callers pass a fresh onClose on every render; keep the latest without re-running the focus effect.
  const close = useRef(onClose);
  close.current = onClose;
  const opener = useRef(returnFocus);

  useEffect(() => {
    const back = opener.current ?? (document.activeElement as HTMLElement | null);
    ref.current?.querySelector('textarea')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      back?.focus();
    };
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report.text);
      setCopied('yes');
    } catch {
      setCopied('blocked');
    }
  };

  const area = 'w-full rounded-md border border-line bg-surface-2 p-2.5 text-sm text-fg';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="report-title"
        className="max-h-full w-full max-w-lg space-y-4 overflow-y-auto rounded-lg border border-line-strong bg-surface p-5 text-fg shadow-2xl"
      >
        <div className="flex items-center">
          <h2 id="report-title" className="text-lg font-semibold">
            Report this problem
          </h2>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose}>
            Close
          </Button>
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border border-line p-3 text-sm">
          <dt className="text-muted">Where</dt>
          <dd>{where}</dd>
          <dt className="text-muted">Error</dt>
          <dd className="break-words">{error}</dd>
        </dl>
        <div className="text-sm">
          <label htmlFor="report-note" className="mb-1 block text-xs text-muted">
            What were you trying to do? (optional)
          </label>
          <textarea id="report-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} className={area} placeholder="e.g. Trimming a 2-minute clip from my phone" />
        </div>
        <CheckField label="Include browser details" checked={includeInfo} onChange={setIncludeInfo} hint="Browser version, screen size and feature support. Never your files or file names." />
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={copy}>
            {copied === 'yes' ? 'Copied' : 'Copy report'}
          </Button>
          <a href={report.mailto} className="inline-flex h-9 items-center rounded-md border border-line px-3 text-sm font-medium hover:bg-surface-2">
            Email
          </a>
          <a href={report.issue} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center rounded-md border border-line px-3 text-sm font-medium hover:bg-surface-2">
            GitHub issue
          </a>
        </div>
        {copied === 'blocked' && (
          <div className="space-y-1 text-xs text-muted">
            <p>Copying was blocked. Select the report below and copy it yourself.</p>
            <textarea readOnly rows={6} value={report.text} className={area} aria-label="Report text" onFocus={(e) => e.currentTarget.select()} />
          </div>
        )}
        <p className="text-xs text-faint">
          Nothing is sent until you choose to. No file or file name is included. To send it, paste it into an email to {BRAND.supportEmail}.
        </p>
      </div>
    </div>
  );
}
