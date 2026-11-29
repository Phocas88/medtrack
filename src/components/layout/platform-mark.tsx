import Image from 'next/image';
import { MonitorSmartphone } from 'lucide-react';

const logos = {
  // https://commons.wikimedia.org/wiki/File:Windows_logo_-_2021.svg
  windows: '/branding/platforms/windows.svg',
  // https://commons.wikimedia.org/wiki/File:Google_Play_2022_icon.svg
  android: '/branding/platforms/google-play.svg',
  // https://commons.wikimedia.org/wiki/File:App_Store_(iOS).svg
  ios: '/branding/platforms/app-store.svg',
} as const;

export function PlatformMark({ platform }: { platform: 'web' | keyof typeof logos }) {
  return (
    <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-lavender text-brand-royal-plum">
      {platform === 'web'
        ? <MonitorSmartphone size={24} />
        : <Image src={logos[platform]} alt="" width={28} height={28} className="size-7 object-contain" unoptimized />}
    </span>
  );
}
