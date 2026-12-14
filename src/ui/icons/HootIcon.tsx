import type { SVGProps } from 'react';
import { HOOT_ICONS, type HootIconName } from './iconRegistry';

export type { HootIconName };

export interface HootIconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  name: HootIconName;
  size?: number;
  title?: string;
  jiggle?: boolean;
}

export function HootIcon({
  name,
  size = 20,
  title,
  jiggle = false,
  className,
  ...rest
}: HootIconProps) {
  const icon = HOOT_ICONS[name];
  const labelled = Boolean(title);
  const mergedClassName = [
    'hoot-icon',
    jiggle ? 'hoot-icon-jiggle' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${icon.width} ${icon.height}`}
      width={size}
      height={size}
      fill="currentColor"
      className={mergedClassName}
      role={labelled ? 'img' : undefined}
      aria-label={labelled ? title : undefined}
      aria-hidden={labelled ? undefined : true}
      focusable="false"
      dangerouslySetInnerHTML={{ __html: icon.body }}
      {...rest}
    />
  );
}
