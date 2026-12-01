import type { Metadata } from 'next';

import { redirect } from 'next/navigation';
import { isUserAdmin } from '@/lib/auth-checks';
import { resolveReauthReason } from '@/lib/reauth';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { UserRepo } from '@/lib/user-repo';
import { SiteRepo } from '@/lib/site-repo';
import { AdminDashboard } from './AdminDashboard';

export const metadata: Metadata = { title: 'Admin Dashboard | Powerwall Usage' };

export const dynamic = 'force-dynamic';

export default async function AdminPage() {
    const reason = await resolveReauthReason();
    if (reason) return <SignInRequired reason={reason} callbackPath="/admin" />;

    const isAdmin = await isUserAdmin();
    if (!isAdmin) {
        redirect('/'); // Or show unauthorized message
    }

    const userRepo = new UserRepo();
    // Assuming getAllUsers returns something compatible with the interface defined in AdminDashboard
    // If not, we might need to map it, but it looked compatible from the previous read.
    const [users, sites] = await Promise.all([userRepo.getAllUsers(), new SiteRepo().getHistoryOverview()]);

    return (
        <AdminDashboard users={users} sites={sites} />
    );
}
