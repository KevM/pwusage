'use client';

import React from 'react';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: 'primary' | 'secondary' | 'outline' | 'danger';
    size?: 'sm' | 'md' | 'lg';
    appearance?: 'default' | 'glyph' | 'icon';
    icon?: React.ReactNode;
    iconPosition?: 'left' | 'right';
    renderAs?: 'button' | 'span';
    ref?: React.Ref<HTMLButtonElement>;
}

export function Button({
    children,
    variant = 'primary',
    size = 'md',
    appearance = 'default',
    icon,
    iconPosition = 'left',
    renderAs = 'button',
    className = '',
    disabled,
    onClick,
    ...props
}: ButtonProps) {
    // An unavailable button stays in the tab order, so keyboard and screen reader users can
    // find it and keep their place while it works. It ignores activation (and form submit).
    const inactive = disabled || props['aria-disabled'] === true || props['aria-disabled'] === 'true';

    // Base styles that apply to all buttons
    const baseStyles = "inline-flex items-center justify-center rounded-md font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-base aria-disabled:pointer-events-none aria-disabled:cursor-not-allowed";

    // Variant styles utilizing the new Frosted theme
    const variants = {
        primary: "bg-primary text-bg-base hover:bg-primary/90 shadow-sm aria-disabled:bg-gray-200 aria-disabled:text-gray-400 dark:aria-disabled:bg-slate-800 dark:aria-disabled:text-slate-500 aria-disabled:shadow-none",
        secondary: "bg-secondary text-gray-900 dark:text-gray-100 hover:bg-secondary/80 aria-disabled:bg-gray-200 aria-disabled:text-gray-400 dark:aria-disabled:bg-slate-800 dark:aria-disabled:text-slate-500",
        danger: "bg-red-600 text-white hover:bg-red-700 shadow-sm aria-disabled:bg-gray-200 aria-disabled:text-gray-400 dark:aria-disabled:bg-slate-800 dark:aria-disabled:text-slate-500 aria-disabled:shadow-none",
        outline: "border border-secondary bg-transparent hover:bg-bg-muted text-gray-900 dark:text-gray-100 dark:hover:text-gray-900 aria-disabled:border-gray-200 aria-disabled:text-gray-400 dark:aria-disabled:border-slate-800 dark:aria-disabled:text-slate-500"
    };

    const sizes = {
        sm: "h-8 px-3 text-xs",
        md: "h-10 px-4 py-2 text-sm",
        lg: "h-12 px-8 text-base",
    };

    const glyphSizes = {
        sm: "h-8 w-8",
        md: "h-10 w-10",
        lg: "h-11 w-11",
    };

    const glyphStyles = "rounded-full text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-slate-800";

    const resolvedStyles = appearance === 'glyph'
        ? `${baseStyles} ${glyphStyles} ${glyphSizes[size]}`
        : `${baseStyles} ${variants[variant]} ${sizes[size]} ${appearance === 'icon' ? 'gap-2' : ''}`;

    const content = (
        <>
            {appearance === 'icon' && icon && iconPosition === 'left' ? <span className="shrink-0">{icon}</span> : null}
            {children}
            {appearance === 'icon' && icon && iconPosition === 'right' ? <span className="shrink-0">{icon}</span> : null}
        </>
    );

    if (renderAs === 'span') {
        return <span data-button className={`${resolvedStyles} ${className}`}>{content}</span>;
    }

    return (
        <button
            tabIndex={0}
            className={`${resolvedStyles} ${className}`}
            {...props}
            aria-disabled={inactive || undefined}
            onClick={inactive ? (event) => event.preventDefault() : onClick}
        >
            {content}
        </button>
    );
}
