import React, { useId } from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

export const BrandLogo: React.FC<IconProps> = ({ size = 24, className }) => {
  const uid = useId().replace(/:/g, '');
  const clipId = `rt-clip-${uid}`;
  const bgId = `rt-bg-${uid}`;
  const rimId = `rt-rim-${uid}`;
  const sheenId = `rt-sheen-${uid}`;
  const bubId = `rt-bub-${uid}`;
  const figId = `rt-fig-${uid}`;
  const tblId = `rt-tbl-${uid}`;
  const blurId = `rt-blur-${uid}`;
  const shId = `rt-sh-${uid}`;
  const shSoftId = `rt-shs-${uid}`;
  const maskId = `rt-mask-${uid}`;
  const isSmall = size <= 30;

  return (
    <svg
      width={size}
      height={size}
      viewBox="10 10 108 108"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId}>
          <rect x="12" y="12" width="104" height="104" rx="26" />
        </clipPath>
        <linearGradient id={bgId} x1="14" y1="12" x2="114" y2="116" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="52%" stopColor="#F0F4F9" />
          <stop offset="100%" stopColor="#DCE5F2" />
        </linearGradient>
        <linearGradient id={rimId} x1="16" y1="12" x2="112" y2="116" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
          <stop offset="60%" stopColor="#CBD5E1" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#94A3B8" stopOpacity="0.45" />
        </linearGradient>
        <linearGradient id={sheenId} x1="64" y1="12" x2="64" y2="66" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={bubId} x1="40" y1="22" x2="88" y2="86" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#475B7A" />
          <stop offset="50%" stopColor="#334155" />
          <stop offset="100%" stopColor="#1E293B" />
        </linearGradient>
        <filter id={blurId} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="14" />
        </filter>
        <filter id={shId} x="-20%" y="-20%" width="140%" height="150%">
          <feDropShadow dx="0" dy="3" stdDeviation="3.2" floodColor="#1E293B" floodOpacity="0.24" />
        </filter>
        {!isSmall && (
          <>
            <linearGradient id={figId} x1="64" y1="56" x2="64" y2="96" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#94A3B8" />
              <stop offset="100%" stopColor="#64748B" />
            </linearGradient>
            <linearGradient id={tblId} x1="25" y1="88" x2="103" y2="105" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#64748B" />
              <stop offset="100%" stopColor="#475569" />
            </linearGradient>
            <filter id={shSoftId} x="-20%" y="-20%" width="140%" height="150%">
              <feDropShadow dx="0" dy="2" stdDeviation="2.2" floodColor="#1E293B" floodOpacity="0.17" />
            </filter>
            <mask id={maskId}>
              <rect x="0" y="0" width="128" height="128" fill="white" />
              <path
                d="M34 89.2 C36.5 95.8 49.5 98.4 64 98.4 C78.5 98.4 91.5 95.8 94 89.2"
                stroke="black"
                strokeWidth="4.4"
                strokeLinecap="round"
              />
            </mask>
          </>
        )}
      </defs>

      {/* Clipped Satin Ceramic Tile + Soft Pastel Light Bloom */}
      <g clipPath={`url(#${clipId})`}>
        <rect x="12" y="12" width="104" height="104" fill={`url(#${bgId})`} />
        <circle cx="28" cy="26" r="34" fill="#BAE6FD" opacity="0.45" filter={`url(#${blurId})`} />
        <circle cx="102" cy="96" r="36" fill="#DDD6FE" opacity="0.35" filter={`url(#${blurId})`} />
        <circle cx="100" cy="28" r="24" fill="#A7F3D0" opacity="0.32" filter={`url(#${blurId})`} />
        <ellipse cx="64" cy="18" rx="52" ry="26" fill={`url(#${sheenId})`} />
      </g>
      <rect x="13" y="13" width="102" height="102" rx="25" stroke={`url(#${rimId})`} strokeWidth="2" />

      {isSmall ? (
        /* Optical Small Variant (<= 30px): Crisp Tactile Speech Bubble with 3-party dots */
        <g filter={`url(#${shId})`}>
          <rect
            x="24"
            y="29"
            width="80"
            height="54"
            rx="22"
            fill={`url(#${bubId})`}
            stroke="rgba(255,255,255,0.26)"
            strokeWidth="2"
          />
          <path d="M52.5 81 Q62.2 96 64 97.2 Q65.8 96 75.5 81 Z" fill="#2B3A55" />
          <path
            d="M40 35 H88"
            stroke="rgba(255,255,255,0.55)"
            strokeWidth="2.4"
            strokeLinecap="round"
            opacity="0.32"
          />
          <circle cx="44" cy="56" r="6.4" fill="#7DD3FC" />
          <circle cx="64" cy="56" r="6.4" fill="#FCD34D" />
          <circle cx="84" cy="56" r="6.4" fill="#6EE7B7" />
        </g>
      ) : (
        /* Optical Large Variant (> 30px): Full Satin Ceramic Three-Person Roundtable */
        <g>
          <g filter={`url(#${shId})`}>
            <rect
              x="46"
              y="24.5"
              width="36"
              height="22.5"
              rx="11.25"
              fill={`url(#${bubId})`}
              stroke="rgba(255,255,255,0.26)"
              strokeWidth="1.3"
            />
            <path d="M59.2 46.2 L64 53.2 L68.8 46.2 Z" fill="#2B3A55" />
            <circle cx="55.6" cy="35.8" r="2.45" fill="#FCD34D" />
            <circle cx="64" cy="35.8" r="2.45" fill="#FCD34D" />
            <circle cx="72.4" cy="35.8" r="2.45" fill="#FCD34D" />

            <rect
              x="21.5"
              y="38.5"
              width="24"
              height="17"
              rx="8.5"
              fill={`url(#${bubId})`}
              stroke="rgba(255,255,255,0.26)"
              strokeWidth="1.2"
            />
            <path d="M35.2 54.5 L40.5 60 L41.8 54 Z" fill="#2B3A55" />
            <circle cx="29.6" cy="47" r="2.25" fill="#7DD3FC" />
            <circle cx="37.4" cy="47" r="2.25" fill="#7DD3FC" />

            <rect
              x="82.5"
              y="38.5"
              width="24"
              height="17"
              rx="8.5"
              fill={`url(#${bubId})`}
              stroke="rgba(255,255,255,0.26)"
              strokeWidth="1.2"
            />
            <path d="M92.8 54.5 L87.5 60 L86.2 54 Z" fill="#2B3A55" />
            <circle cx="90.6" cy="47" r="2.25" fill="#6EE7B7" />
            <circle cx="98.4" cy="47" r="2.25" fill="#6EE7B7" />
          </g>

          <path
            d="M43 85.4 C50 82.6 78 82.6 85 85.4"
            stroke="rgba(71,85,105,0.36)"
            strokeWidth="3.6"
            strokeLinecap="round"
          />

          <g mask={`url(#${maskId})`} filter={`url(#${shSoftId})`}>
            <circle cx="64" cy="64" r="6.8" fill={`url(#${figId})`} />
            <path d="M52.5 84.6 V80 C52.5 75.3 56.5 73 64 73 C71.5 73 75.5 75.3 75.5 80 V84.6 Z" fill={`url(#${figId})`} />

            <circle cx="35.5" cy="69.5" r="6.4" fill={`url(#${figId})`} />
            <path d="M25.5 91.5 V86.5 C25.5 81.2 29.3 78.2 35.2 78.2 C39.8 78.2 43 80.5 45.2 85.5 L48.2 92.2 L25.5 92.2 Z" fill={`url(#${figId})`} />

            <circle cx="92.5" cy="69.5" r="6.4" fill={`url(#${figId})`} />
            <path d="M102.5 91.5 V86.5 C102.5 81.2 98.7 78.2 92.8 78.2 C88.2 78.2 85 80.5 82.8 85.5 L79.8 92.2 L102.5 92.2 Z" fill={`url(#${figId})`} />

            <path
              d="M25.5 90.8 C25.5 99.6 42.5 104.2 64 104.2 C85.5 104.2 102.5 99.6 102.5 90.8 C102.5 89.6 101.5 88.8 100.4 89.2 C97.6 94.8 83 98.2 64 98.2 C45 98.2 30.4 94.8 27.6 89.2 C26.5 88.8 25.5 89.6 25.5 90.8 Z"
              fill={`url(#${tblId})`}
            />
          </g>
        </g>
      )}
    </svg>
  );
};

export const SparkleIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M8 1.6L9.7 6.3L14.4 8L9.7 9.7L8 14.4L6.3 9.7L1.6 8L6.3 6.3L8 1.6Z"
      fill="currentColor"
    />
  </svg>
);

export const TerminalIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M2.8 4.4L6.6 8L2.8 11.6M8.2 11.6H13.2"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const UserIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <circle cx="8" cy="5.4" r="2.7" stroke="currentColor" strokeWidth="1.5" />
    <path
      d="M3.2 13.4C4.1 11.1 5.9 10 8 10C10.1 10 11.9 11.1 12.8 13.4"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

export const HeadlessIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M3 13V7.5A5 5 0 0 1 13 7.5V13L11.2 11.7L9.6 13L8 11.7L6.4 13L4.8 11.7L3 13Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <circle cx="6.3" cy="7.4" r="0.9" fill="currentColor" />
    <circle cx="9.7" cy="7.4" r="0.9" fill="currentColor" />
  </svg>
);

export const ChatBubbleIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M3 4.2C3 3.3 3.7 2.6 4.6 2.6H11.4C12.3 2.6 13 3.3 13 4.2V9.4C13 10.3 12.3 11 11.4 11H6.3L3.4 13.2V4.2Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
  </svg>
);

export const LockIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.8" stroke="currentColor" strokeWidth="1.4" />
    <path d="M5.5 7V5.2A2.5 2.5 0 0 1 10.5 5.2V7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const EditPenIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M11.2 2.7L13.3 4.8L5.6 12.5L2.7 13.3L3.5 10.4L11.2 2.7Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
  </svg>
);

export const ShieldAlertIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M8 2L13 4.1V7.9C13 11 10.8 13.2 8 14.2C5.2 13.2 3 11 3 7.9V4.1L8 2Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <path d="M8 5.6V8.5M8 10.7V10.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const BoltIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M9 1.8L3.6 9H8L7 14.2L12.4 7H8L9 1.8Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
  </svg>
);

export const RelayIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M12.5 6.2A4.8 4.8 0 0 0 4.2 4.5M3.5 9.8A4.8 4.8 0 0 0 11.8 11.5"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
    />
    <path
      d="M12.6 3.5V6.3H9.8M3.4 12.5V9.7H6.2"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const CrosstalkIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M2.8 5.5H12.5M10 3L12.7 5.5L10 8M13.2 10.5H3.5M6 8L3.3 10.5L6 13"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const TimelineViewIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <rect x="2.5" y="2.8" width="11" height="2.6" rx="1.2" fill="currentColor" opacity="0.9" />
    <rect x="2.5" y="6.8" width="8.5" height="2.6" rx="1.2" fill="currentColor" opacity="0.6" />
    <rect x="2.5" y="10.8" width="11" height="2.6" rx="1.2" fill="currentColor" opacity="0.9" />
  </svg>
);

export const SplitViewIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <rect x="2.2" y="2.8" width="5" height="10.4" rx="1.4" stroke="currentColor" strokeWidth="1.4" />
    <rect x="8.8" y="2.8" width="5" height="10.4" rx="1.4" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

export const SearchIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <circle cx="7.2" cy="7.2" r="4.4" stroke="currentColor" strokeWidth="1.45" />
    <path d="M10.6 10.6L13.5 13.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const SlidersIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M2.5 4.5H13.5M2.5 8H13.5M2.5 11.5H13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    <circle cx="5.5" cy="4.5" r="1.5" fill="var(--rt-surface)" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="10.5" cy="8" r="1.5" fill="var(--rt-surface)" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="6.8" cy="11.5" r="1.5" fill="var(--rt-surface)" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

export const ChevronDownIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M4.2 6.2L8 10L11.8 6.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const PlusIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M8 3.2V12.8M3.2 8H12.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const CopyIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <rect x="5.5" y="5.5" width="7.8" height="7.8" rx="1.6" stroke="currentColor" strokeWidth="1.35" />
    <path d="M10.5 5.5V3.8C10.5 3.1 9.9 2.5 9.2 2.5H3.8C3.1 2.5 2.5 3.1 2.5 3.8V9.2C2.5 9.9 3.1 10.5 3.8 10.5H5.5" stroke="currentColor" strokeWidth="1.35" />
  </svg>
);

export const CheckIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const QuoteIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M6.5 4.2L3 7.7L6.5 11.2M3.4 7.7H9.6C11.6 7.7 13 9 13 11V12"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const SendArrowIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M8 12.6V3.6M4.2 7.2L8 3.4L11.8 7.2"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const StopSquareIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <rect x="4" y="4" width="8" height="8" rx="1.6" fill="currentColor" />
  </svg>
);

export const PauseIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <rect x="4.2" y="3.2" width="2.6" height="9.6" rx="1" fill="currentColor" />
    <rect x="9.2" y="3.2" width="2.6" height="9.6" rx="1" fill="currentColor" />
  </svg>
);

export const PlayIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M5 3.4L12.6 8L5 12.6V3.4Z" fill="currentColor" />
  </svg>
);

export const FolderIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M2.2 4.6C2.2 3.8 2.8 3.2 3.6 3.2H6.4L7.8 4.8H12.4C13.2 4.8 13.8 5.4 13.8 6.2V11.6C13.8 12.4 13.2 13 12.4 13H3.6C2.8 13 2.2 12.4 2.2 11.6V4.6Z"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinejoin="round"
    />
  </svg>
);

export const CloseIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M4.2 4.2L11.8 11.8M11.8 4.2L4.2 11.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const ExportIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M8 2.6V9.6M5.2 5.4L8 2.6L10.8 5.4M3 10.5V12.2C3 12.9 3.6 13.5 4.3 13.5H11.7C12.4 13.5 13 12.9 13 12.2V10.5"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const TrashIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path
      d="M3 4.5H13M5.8 4.5V3.2C5.8 2.7 6.2 2.3 6.7 2.3H9.3C9.8 2.3 10.2 2.7 10.2 3.2V4.5M4.4 4.5L5 12.5C5.1 13.1 5.6 13.6 6.2 13.6H9.8C10.4 13.6 10.9 13.1 11 12.5L11.6 4.5"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const ArrowDownIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
    <path d="M8 3.2V12.4M4.4 9L8 12.6L11.6 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
