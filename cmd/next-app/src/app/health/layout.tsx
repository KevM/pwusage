import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'System Health Check | Powerwall Usage' };

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
    return children;
}
