import React from "react";

interface KarmaLogoProps {
  className?: string;
  withText?: boolean;
}

/** Skar mascot mark, shared with the Android launcher icon. */
export const KarmaLogo: React.FC<KarmaLogoProps> = ({
  className = "w-12 h-12",
  withText = false,
}) => {
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/skar-app-icon.png" alt="Karma Skar mascot" className="w-full h-full rounded-[24%] object-cover drop-shadow-[0_0_10px_var(--glow,rgba(167,139,250,0.35))]" />
      {withText && (
        <span className="font-display font-extrabold text-2xl lg:text-3xl tracking-tight whitespace-nowrap grad-text">
          KARMA
        </span>
      )}
    </div>
  );
};

export default KarmaLogo;
