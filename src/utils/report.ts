import { BRAND } from '@/config/brand';

export type ReportKind = 'bug' | 'complaint' | 'idea' | 'other';

export const KIND_LABEL: Record<ReportKind, string> = { bug: 'Bug', complaint: 'Complaint', idea: 'Idea', other: 'Other' };

/** Facts about this browser that make a bug reproducible. No file names or content. */
export function systemInfo(): string {
  const w = window as unknown as { VideoEncoder?: unknown; VideoDecoder?: unknown };
  return [
    `Browser: ${navigator.userAgent}`,
    `Screen: ${screen.width}×${screen.height} @${window.devicePixelRatio}x`,
    `WebCodecs: ${w.VideoEncoder && w.VideoDecoder ? 'yes' : 'no'}`,
    `Cross-origin isolated: ${window.crossOriginIsolated ? 'yes' : 'no'}`,
    `Cores: ${navigator.hardwareConcurrency ?? '?'}`,
    `Page: ${location.origin}`,
  ].join('\n');
}

export interface ReportInput {
  kind: ReportKind;
  /** Human label of where it happened, e.g. a tool title. */
  where: string;
  what: string;
  steps?: string;
  /** Browser details to append, or null to leave them out. */
  info: string | null;
}

export interface Report {
  subject: string;
  body: string;
  mailto: string;
  issue: string;
  /** The whole report as plain text, for copying into any email. */
  text: string;
}

/** Builds the email, GitHub issue and plain-text forms of a report. Nothing is sent. */
export function buildReport({ kind, where, what, steps = '', info }: ReportInput): Report {
  const subject = `[${BRAND.name} ${KIND_LABEL[kind]}] ${where}: ${what.trim().split('\n')[0]!.slice(0, 60) || 'feedback'}`;
  const body = [
    `Type: ${KIND_LABEL[kind]}`,
    `Where: ${where}`,
    '',
    'What happened:',
    what.trim() || '(describe it here)',
    ...(kind === 'bug' && steps.trim() ? ['', 'Steps to reproduce:', steps.trim()] : []),
    ...(info ? ['', '---', info] : []),
  ].join('\n');
  const label = kind === 'bug' ? 'bug' : kind === 'idea' ? 'enhancement' : '';
  return {
    subject,
    body,
    mailto: `mailto:${BRAND.supportEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
    issue: `${BRAND.repoUrl}/issues/new?title=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}&labels=${label}`,
    text: `To: ${BRAND.supportEmail}\nSubject: ${subject}\n\n${body}`,
  };
}

/** Removes a file's name (with or without extension) from text, so reports never carry it. */
export function stripFileName(text: string, fileName?: string): string {
  if (!fileName) return text;
  const dot = fileName.lastIndexOf('.');
  const names = [fileName, dot > 0 ? fileName.slice(0, dot) : ''].filter((n) => n.length >= 3);
  return names.reduce((t, n) => t.split(n).join('[file]'), text);
}
