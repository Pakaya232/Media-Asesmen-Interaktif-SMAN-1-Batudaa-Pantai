import React from 'react';
import { LOGO_PROVINSI_URL, LOGO_SMA_URL } from '../types';

interface DualLogoMarkProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  surface?: 'light' | 'dark';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<DualLogoMarkProps['size']>, string> = {
  xs: 'h-7 w-7',
  sm: 'h-10 w-10',
  md: 'h-12 w-12 sm:h-14 sm:w-14',
  lg: 'h-16 w-16 sm:h-20 sm:w-20',
};

export function DualLogoMark({
  size = 'sm',
  surface = 'light',
  className = '',
}: DualLogoMarkProps) {
  const imgSize = SIZE_CLASSES[size];
  const badgeWrap =
    surface === 'dark'
      ? 'bg-white/95 p-1 rounded-xl shadow-xs ring-1 ring-amber-300/60'
      : 'bg-white p-0.5 rounded-xl border border-slate-200/80 shadow-2xs';

  return (
    <div className={`inline-flex items-center gap-2 shrink-0 ${className}`}>
      <div className={badgeWrap}>
        <img
          src={LOGO_PROVINSI_URL}
          alt="Logo Provinsi Gorontalo"
          referrerPolicy="no-referrer"
          className={`${imgSize} object-contain`}
        />
      </div>
      <div className={badgeWrap}>
        <img
          src={LOGO_SMA_URL}
          alt="Logo SMA Negeri 1 Batudaa Pantai"
          referrerPolicy="no-referrer"
          className={`${imgSize} object-contain`}
        />
      </div>
    </div>
  );
}
