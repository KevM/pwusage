import { formatTouName } from '@/lib/format-utils';
import type { UsageData } from '@/lib/energy-repo';
import { wattsToKilowatts } from '@/lib/energy-utils';
import { energyColors } from '@/lib/energy-colors';

export interface DailyByPeriodTableProps {
    today: UsageData[];
}

export function DailyByPeriodTable({ today }: DailyByPeriodTableProps) {
    if (today.length === 0) {
        return (
            <p className="text-sm text-gray-500 dark:text-gray-400">No usage recorded yet today.</p>
        );
    }

    const fmtSigned = (kwh: number) => `${kwh >= 0 ? '+' : '−'}${Math.abs(kwh).toFixed(1)}`;

    // Group and sum by TOU name to prevent duplicates
    const groupedPeriods: {
        touName: string;
        tariffId: number;
        solarProduction: number;
        homeUsage: number;
        gridUsage: number;
    }[] = [];

    for (const u of today) {
        const name = u.touName ?? 'Unknown';
        let period = groupedPeriods.find(p => p.touName === name);
        if (!period) {
            period = {
                touName: name,
                tariffId: u.tariff.id,
                solarProduction: 0,
                homeUsage: 0,
                gridUsage: 0,
            };
            groupedPeriods.push(period);
        }
        period.solarProduction += u.solarProduction;
        period.homeUsage += u.homeUsage;
        period.gridUsage += u.gridUsage;
    }

    return (
        <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
                <thead>
                    <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-gray-500 dark:border-slate-700 dark:text-gray-400">
                        <th scope="col" className="py-2 pr-4">Period</th>
                        <th scope="col" className="py-2 pr-4 text-right">Grid</th>
                        <th scope="col" className="py-2 pr-4 text-right">Solar</th>
                        <th scope="col" className="py-2 pr-4 text-right">Used</th>
                    </tr>
                </thead>
                <tbody>
                    {groupedPeriods.map((u) => {
                        const solarKwh = wattsToKilowatts(u.solarProduction);
                        const homeKwh = wattsToKilowatts(u.homeUsage);
                        // gridUsage positive = import; net export = -gridUsage.
                        const netExportKwh = -wattsToKilowatts(u.gridUsage);
                        return (
                            <tr key={`${u.tariffId}|${u.touName}`} className="border-b border-slate-100 dark:border-slate-800">
                                <td className="py-2 pr-4">{formatTouName(u.touName)}</td>
                                <td className={`py-2 pr-4 text-right ${energyColors.grid.text}`}>
                                    {fmtSigned(netExportKwh)} kWh
                                </td>
                                <td className={`py-2 pr-4 text-right ${energyColors.solar.text}`}>{solarKwh.toFixed(1)} kWh</td>
                                <td className={`py-2 pr-4 text-right ${energyColors.load.text}`}>{homeKwh.toFixed(1)} kWh</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
