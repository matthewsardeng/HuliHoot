import type { SVGProps } from 'react';

export const HOOT_MARK_PATHS = {
  brow: 'M8 15 L16 9.5 L24 15 L32 9.5 L40 15',
  beak: 'M21.25 33.5 L24 37.5 L26.75 33.5',
  eyes: [
    { cx: 16.5, cy: 25, r: 7 },
    { cx: 31.5, cy: 25, r: 7 },
  ],
} as const;

interface HootLogoProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  size?: number;
  strokeWidth?: number;
  title?: string;
}

export function HootLogo({
  size = 24,
  strokeWidth = 3,
  title,
  ...rest
}: HootLogoProps) {
  const labelled = Boolean(title);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={labelled ? 'img' : undefined}
      aria-hidden={labelled ? undefined : true}
      focusable="false"
      {...rest}
    >
      {labelled ? <title>{title}</title> : null}
      <path d={HOOT_MARK_PATHS.brow} />
      {HOOT_MARK_PATHS.eyes.map((eye) => (
        <circle key={eye.cx} cx={eye.cx} cy={eye.cy} r={eye.r} />
      ))}
      <path d={HOOT_MARK_PATHS.beak} />
    </svg>
  );
}

interface HootWordmarkProps {
  size?: number;
  className?: string;
}

export function HootWordmark({ size = 24, className }: HootWordmarkProps) {
  return (
    <span className={className} style={{ display: 'inline-flex', alignItems: 'center', gap: size * 0.35 }}>
      <HootLogo size={size} />
      <span style={{ fontSize: size * 0.75, fontWeight: 600, letterSpacing: '-0.01em', lineHeight: 1 }}>
        HuliHoot
      </span>
    </span>
  );
}
