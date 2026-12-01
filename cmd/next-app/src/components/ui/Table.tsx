import React, { useId } from 'react';

interface TableProps extends React.TableHTMLAttributes<HTMLTableElement> {
    caption: string;
    captionClassName?: string;
}

export function Table({
    caption,
    captionClassName = 'sr-only',
    className = 'min-w-full text-left text-sm',
    children,
    ...props
}: TableProps) {
    const captionId = useId();

    return (
        <div role="region" tabIndex={0} aria-labelledby={captionId} className="w-full min-w-0 overflow-x-auto focus-visible:-outline-offset-2">
            <table className={className} {...props}>
                <caption id={captionId} className={captionClassName}>{caption}</caption>
                {children}
            </table>
        </div>
    );
}

export function TableHeader({ className = '', children, ...props }: React.HTMLAttributes<HTMLTableSectionElement>) {
    return <thead className={`bg-gray-50 dark:bg-slate-900 ${className}`} {...props}>{children}</thead>;
}

export function TableBody({ className = '', children, ...props }: React.HTMLAttributes<HTMLTableSectionElement>) {
    return <tbody className={`divide-y divide-gray-200 dark:divide-slate-800 ${className}`} {...props}>{children}</tbody>;
}

export function TableRow({ className = '', children, ...props }: React.HTMLAttributes<HTMLTableRowElement>) {
    return <tr className={`bg-white dark:bg-slate-900 ${className}`} {...props}>{children}</tr>;
}

export function TableHead({ className = '', children, scope = 'col', ...props }: React.ThHTMLAttributes<HTMLTableCellElement>) {
    const style = scope === 'row'
        ? 'px-4 py-3 text-left font-medium text-gray-700 dark:text-gray-200'
        : 'px-4 py-3 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400';

    return (
        <th
            scope={scope}
            className={`${style} ${className}`}
            {...props}
        >
            {children}
        </th>
    );
}

export function TableCell({ className = '', children, ...props }: React.TdHTMLAttributes<HTMLTableCellElement>) {
    return <td className={`px-4 py-3 text-gray-700 dark:text-gray-200 ${className}`} {...props}>{children}</td>;
}
