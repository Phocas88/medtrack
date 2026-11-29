import Link from 'next/link';
import { PlatformMark } from './platform-mark';

const platforms = [
  { id: 'android', label: 'Download Invexiqs for Android' },
  { id: 'ios', label: 'Install Invexiqs on iPhone and iPad' },
  { id: 'windows', label: 'Download Invexiqs for Windows' },
] as const;

export function PlatformAccess() {
  return (
    <nav id="platforms" aria-label="Apps and downloads" className="scroll-mt-4 border-y border-brand-border-gray bg-brand-warm-cream px-5 py-6">
      <ul className="flex flex-wrap justify-center gap-3 sm:gap-4">
        {platforms.map(({ id, label }) => (
          <li key={id}>
            <Link href={'/install#' + id} aria-label={label} title={label}
              className="grid size-14 place-items-center rounded-xl transition-colors hover:bg-brand-lavender focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-royal-plum">
              <PlatformMark platform={id} />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
