type IconProps = {
  size?: number;
  className?: string;
};

/** Telegram paper-plane mark. Uses currentColor so it can sit on any surface. */
export function PlaneIcon({ size = 24, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path d="M49.4 17.9 14.9 31.2c-1.6.6-1.6 1.6-.3 2l8.8 2.8 3.4 10.3c.4 1.1.2 1.6 1.4 1.6.9 0 1.3-.4 1.8-.9l4.3-4.2 8.9 6.6c1.6.9 2.8.4 3.2-1.5l5.8-27.4c.6-2.5-1-3.6-2.8-2.6Zm-24.1 18 20.7-13c1-.6 1.9-.3 1.2.4L28.5 39.7l-.7 7.2-2.5-11Z" />
    </svg>
  );
}

/** The blue squircle tile + white plane used as the product mark. */
export function BrandMark({ size = 38, className }: IconProps) {
  return (
    <span
      className={className ? `brand-mark ${className}` : "brand-mark"}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}
      aria-hidden="true"
    >
      <PlaneIcon size={Math.round(size * 0.56)} />
    </span>
  );
}
