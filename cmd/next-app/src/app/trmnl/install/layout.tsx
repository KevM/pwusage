import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Connect to Trmnl | Powerwall Usage' };

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
    return children;
}
