import type { SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'ref'> & { strokeWidth?: number | string };

/** An icon of our own, in lucide's geometry and stroke, so it sits with the other tools. */
function Drawn({
  name,
  d,
  strokeWidth = 2,
  className,
  ...rest
}: IconProps & { name: string; d: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      data-icon={name}
      aria-hidden="true"
      {...rest}
    >
      <path d={d} />
    </svg>
  );
}

/** The Fillet icon's square with its corner cut straight instead of rounded. */
export function ChamferIcon(props: IconProps) {
  const d = 'M21 11 13 3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4';
  return <Drawn name="chamfer" d={d} {...props} />;
}

/** Turns about a pin: the pin, and three quarters of a turn round it. */
export function RevoluteIcon(props: IconProps) {
  const pin = 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5';
  const turn = 'M20.5 12A8.5 8.5 0 1 1 12 3.5h4.5M14 1l2.5 2.5L14 6';
  return <Drawn name="revolute" d={pin + turn} {...props} />;
}

/** Slides along a rail: a block on it, and both ways it goes. */
export function SliderIcon(props: IconProps) {
  const block = 'M2 20h20M7 11h10v9H7z';
  const ways = 'M4 5h16M6.5 2.5 4 5l2.5 2.5M17.5 2.5 20 5l-2.5 2.5';
  return <Drawn name="slider" d={block + ways} {...props} />;
}

/** A shaft that slides along its axis and turns about it. */
export function CylindricalIcon(props: IconProps) {
  const shaft =
    'M5 12c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6';
  const up = 'M12 11.5V2M9 5l3-3 3 3';
  return <Drawn name="cylindrical" d={shaft + up} {...props} />;
}

/** A plate lying on a plane. */
export function PlanarIcon(props: IconProps) {
  const plane = 'M7.5 5 2 19h14.5L22 5z';
  const plate = 'M10.5 8.5 8.2 15.5h5.8l2.3-7z';
  return <Drawn name="planar" d={plane + plate} {...props} />;
}

/** A ball with its stud, in the socket. */
export function BallIcon(props: IconProps) {
  const ball = 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10M12 7V2';
  const socket = 'M3.5 11a8.5 8.5 0 0 0 17 0';
  return <Drawn name="ball" d={ball + socket} {...props} />;
}

/** A dimension: a line with arrows between two extension lines (Measure has the ruler). */
export function DimensionIcon(p: IconProps) {
  return (
    <Drawn
      {...p}
      name="dimension"
      d="M4 4v16M20 4v16M4 12h16M8 8.5 4.5 12 8 15.5M16 8.5l3.5 3.5L16 15.5"
    />
  );
}
