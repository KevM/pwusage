import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Manage Trmnl Connection | Powerwall Usage' };

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
    return children;
}
