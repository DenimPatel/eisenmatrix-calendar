import React from 'react';
import { cn } from '@/lib/cn';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: 'default' | 'accent' | 'success' | 'warning' | 'danger' | 'muted';
}

const tones: Record<NonNullable<BadgeProps['tone']>, string> = {
  default: 'border-border bg-elevated text-muted',
  accent: 'border-accent/30 bg-accent-soft text-accent',
  success: 'border-success/40 bg-success-soft text-success-fg',
  warning: 'border-warning/40 bg-warning-soft text-warning-fg',
  danger: 'border-danger/40 bg-danger-soft text-danger-fg',
  muted: 'border-border bg-surface text-muted',
};

export function Badge({ className, tone = 'default', ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium',
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}
