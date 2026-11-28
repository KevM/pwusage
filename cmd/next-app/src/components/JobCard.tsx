import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardTitle } from '@/components/ui/Card';
import type { LoadEvent } from '@/lib/nilm/load-detection';

interface JobCardProps {
    job: LoadEvent & { tags?: string[] };
    /** 1-based position in the day, as labelled on the card. */
    number: number;
    selected: boolean;
    onSelect: () => void;
    onEditTags: () => void;
    ref?: React.Ref<HTMLDivElement>;
}

const formatTime = (value: Date | string) => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function formatDuration(minutes: number) {
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** One detected job. A click anywhere highlights it on the chart; the time is the keyboard control for that. */
export function JobCard({ job, number, selected, onSelect, onEditTags, ref }: JobCardProps) {
    const tags = job.tags ?? [];

    return (
        <Card
            ref={ref}
            density="compact"
            className={`relative cursor-pointer transition-shadow hover:shadow-md ${selected ? 'ring-1 ring-gray-300 dark:ring-slate-600' : ''}`}
            onClick={onSelect}
        >
            <Badge className="absolute right-1.5 top-1.5 font-mono text-[10px] px-0 py-0 m-0 rounded-md">
                #{number}
            </Badge>

            <CardBody density="compact">
                <div className="mb-1.5 min-w-0 pr-10">
                    <CardTitle density="compact" className="leading-tight">
                        <button
                            tabIndex={0}
                            type="button"
                            aria-pressed={selected}
                            className="rounded text-left"
                            onClick={(event) => {
                                event.stopPropagation();
                                onSelect();
                            }}
                        >
                            {formatTime(job.startTime)} - {formatTime(job.endTime)}
                            <span className="sr-only">. Highlight job {number} on the chart</span>
                        </button>
                    </CardTitle>
                </div>
                <div className="text-xs text-gray-500 dark:text-gray-400 mb-2">
                    {formatDuration(job.durationMinutes)}
                </div>

                <div className="grid grid-cols-3 gap-2 mb-2 text-xs">
                    <div>
                        <div className="text-[10px] text-gray-500 dark:text-gray-400 uppercase font-semibold">Avg</div>
                        <div className="font-semibold text-sm text-gray-900 dark:text-gray-100">{(job.averagePower / 1000).toFixed(1)}kW</div>
                    </div>
                    <div>
                        <div className="text-[10px] text-gray-500 dark:text-gray-400 uppercase font-semibold">Max</div>
                        <div className="font-semibold text-sm text-gray-900 dark:text-gray-100">{(job.maxPower / 1000).toFixed(1)}kW</div>
                    </div>
                    <div>
                        <div className="text-[10px] text-gray-500 dark:text-gray-400 uppercase font-semibold">kWh</div>
                        <div className="font-semibold text-sm text-gray-900 dark:text-gray-100">{job.kwh.toFixed(1)}</div>
                    </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-0.5 min-h-[1.25rem]">
                        {tags.slice(0, 3).map(tag => (
                            <Badge key={tag} className="text-[10px] px-1.5 py-0 rounded-md max-w-[84px]">
                                <span className="truncate">{tag}</span>
                            </Badge>
                        ))}
                        {tags.length > 3 && (
                            <Badge className="text-[10px] px-1.5 py-0 rounded-md">
                                +{tags.length - 3}
                            </Badge>
                        )}
                    </div>
                    <Button
                        type="button"
                        onClick={(event) => {
                            event.stopPropagation();
                            onEditTags();
                        }}
                        appearance="glyph"
                        size="sm"
                        className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                        title="Edit Tags"
                        aria-label={`Edit tags for job ${number}`}
                    >
                        <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                            <path d="M5.433 13.917l1.262-3.155A4 4 0 017.58 9.42l6.92-6.918a2.121 2.121 0 013 3l-6.92 6.918c-.383.383-.84.685-1.343.886l-3.154 1.262a.5.5 0 01-.65-.65z" />
                            <path d="M3.5 5.75c0-.69.56-1.25 1.25-1.25H10A.75.75 0 0010 3H4.75A2.75 2.75 0 002 5.75v9.5A2.75 2.75 0 004.75 18h9.5A2.75 2.75 0 0017 15.25V10a.75.75 0 00-1.5 0v5.25c0 .69-.56 1.25-1.25 1.25h-9.5c-.69 0-1.25-.56-1.25-1.25v-9.5z" />
                        </svg>
                    </Button>
                </div>
            </CardBody>
        </Card>
    );
}
