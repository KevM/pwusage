# PWUsage

PWUsage helps you time heavy energy use for when grid power is cheapest and save your Tesla Powerwall charge for when rates spike. Rooftop solar is optional.

A Time of Use rate plan splits the day into periods such as Peak and Off-Peak. Your utility may pay a different rate for exported solar than it charges for grid power. PWUsage shows your imports, exports and estimated costs by rate period so you can see when it makes sense to run a job or use stored energy.

- **Live and History** show how your home, Powerwall, grid and solar exchange energy.
- **Bill estimates** show your bill so far and what you might pay at the end of the billing cycle.
- **Smart Shift** estimates the cheapest time to start a job, such as charging your car or running the dishwasher. You can add a calendar to plan charging around upcoming drives.
- **Battery Saver** spares your Powerwall during a big job by raising its backup reserve, then restores your previous reserve.
- **Solar System** shows how your panels are performing and estimates savings and payback.

[Open the web app](https://pwusage.fm.rodeo/) · [Join the iPhone and iPad beta](https://pwusage.fm.rodeo/ios) · [Set up a TRMNL display](https://pwusage.fm.rodeo/trmnl) · [Get support](https://pwusage.fm.rodeo/support)

## Developers

See [`AGENTS.md`](./AGENTS.md) for repo-wide guidance, [`cmd/next-app/AGENTS.md`](./cmd/next-app/AGENTS.md)
for the web app, and [`cmd/ios-app/AGENTS.md`](./cmd/ios-app/AGENTS.md) for the native app.

### Running PWUsage Locally

- **Web app**. Follow the [local database and device setup](./cmd/next-app/README.md#testing-on-a-device). The sandbox uses PostgreSQL with the Supabase extensions required by this project.
- **iPhone and iPad app**. Follow the [iOS setup instructions](./cmd/ios-app/README.md).

### GitHub Actions CI/CD Configuration

The GitHub Actions workflow (`.github/workflows/ci.yml`) automates building, testing, database backups, migrations, and deployments to Vercel. 

To configure CI/CD, set the following secrets in your GitHub repository (**Settings > Secrets and variables > Actions**):

| Secret Name | Required For | Description |
|---|---|---|
| `DATABASE_URL` | Production Migrations & Backups | The production PostgreSQL database connection string. Used to run migrations and perform backups before migrations. |
| `DEV_DATABASE_URL` | Migration Verification & Previews | The development/preview PostgreSQL database connection string. Used to verify migrations on PRs and configure preview deployments. |
| `CRON_SECRET` | Migrations | The API secret used to authorize sub-daily cron triggers. The migration job replaces the `{{CRON_SECRET}}` placeholder in SQL migration files with this secret at deploy time. |
| `BACKUP_BLOB_READ_WRITE_TOKEN` | Database Backups | Read-write token for a **private** Vercel Blob store. Used to upload database backups before migrations run. Never use a public store: backups contain user data and Tesla tokens. |
| `VERCEL_TOKEN` | Vercel Deployment | Vercel Personal Access Token used to authenticate deployments. |
| `VERCEL_ORG_ID` | Vercel Deployment | Vercel Organization ID. |
| `VERCEL_PROJECT_ID` | Vercel Deployment | Vercel Project ID. |
| `DISCORD_WEBHOOK` | Notifications | Discord webhook URL used to send deployment status notifications. |
| `DISCORD_EGRESS_WEBHOOK_URL` | Notifications | Discord webhook URL for the weekly egress check report (#egress channel). |
