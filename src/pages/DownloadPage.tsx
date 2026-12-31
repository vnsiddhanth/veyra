import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { BRAND } from '@/config/brand';
import { DESKTOP_DOWNLOADS, pageInfo } from '@/seo/site';
import { setPageMeta } from '@/utils/meta';
import { cn } from '@/utils/id';

type System = 'windows' | 'mac' | 'linux';

/** Which build to highlight. Phones and tablets have none. */
export function systemFrom(userAgent: string, touchPoints = 0): System | null {
  if (/Android|iPhone|iPad|iPod/i.test(userAgent)) return null;
  if (/Windows/i.test(userAgent)) return 'windows';
  // iPads present themselves as Macs, but no Mac has a touch screen.
  if (/Macintosh/i.test(userAgent)) return touchPoints > 1 ? null : 'mac';
  return /Linux|X11/i.test(userAgent) ? 'linux' : null;
}

export default function DownloadPage() {
  const system = systemFrom(navigator.userAgent, navigator.maxTouchPoints);
  useEffect(() => setPageMeta(pageInfo('/download')!.title, pageInfo('/download')!.description), []);

  return (
    <article className="mx-auto max-w-3xl px-4 py-10 text-[15px] leading-relaxed text-muted">
      <h1 className="text-2xl font-semibold tracking-tight text-fg">{BRAND.name} for desktop</h1>
      <p className="mt-2 max-w-2xl">
        The same editor and tools in their own window, stored on your computer. It opens without a browser or a connection. Your files stay
        on your device, as they do on the website.
      </p>

      <ul className="mt-8 divide-y divide-line rounded-lg border border-line bg-surface">
        {DESKTOP_DOWNLOADS.map((d) => (
          <li key={d.url} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
            <div className="min-w-0 flex-1">
              <h2 className="font-semibold text-fg">{d.name}</h2>
              <p className="text-sm">{d.detail}</p>
            </div>
            <a
              href={d.url}
              aria-label={`Download for ${d.name}`}
              className={cn('inline-flex h-10 items-center rounded-md px-4 text-sm font-medium', d.system === system ? 'bg-accent text-accent-fg hover:brightness-110' : 'border border-line text-fg hover:bg-surface-2')}
            >
              Download
            </a>
          </li>
        ))}
      </ul>

      <h2 className="mt-10 text-lg font-semibold text-fg">Opening it the first time</h2>
      <p className="mt-2">
        These builds don’t carry a paid developer signature yet, so your system will ask you to confirm. Only continue if you downloaded the file from this page.
      </p>
      <dl className="mt-4 space-y-4">
        <div>
          <dt className="font-medium text-fg">Windows</dt>
          <dd>
            On “Windows protected your PC”, choose More info, then Run anyway. If Smart App Control is on, Windows blocks unsigned apps with no
            option to continue. Keep it on and install {BRAND.name} from your browser instead (see below).
          </dd>
        </div>
        <div>
          <dt className="font-medium text-fg">macOS</dt>
          <dd>Drag {BRAND.name} to Applications and open it once. Then go to System Settings, Privacy &amp; Security, and choose Open Anyway.</dd>
        </div>
        <div>
          <dt className="font-medium text-fg">Linux</dt>
          <dd>Allow the file to run as a program in its Properties, then open it.</dd>
        </div>
      </dl>

      <h2 className="mt-10 text-lg font-semibold text-fg">Or install it from your browser</h2>
      <p className="mt-2">
        In Chrome or Edge, use the install button in the address bar. You get a {BRAND.name} icon and window, it works offline, and it updates by
        itself.
      </p>

      <h2 className="mt-10 text-lg font-semibold text-fg">Good to know</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>Projects in the desktop app are separate from projects in your browser. Move one across by saving its project file.</li>
        <li>The desktop app doesn’t update itself. Help, Check for Updates opens the latest version.</li>
        <li>
          It sends no visit or export counts. The connection is used only for features that download a model, such as{' '}
          <Link to="/tools/auto-subtitles" className="text-accent underline underline-offset-2">
            automatic subtitles
          </Link>
          , and they ask first.
        </li>
      </ul>
    </article>
  );
}
