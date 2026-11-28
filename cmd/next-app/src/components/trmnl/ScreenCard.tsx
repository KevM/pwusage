import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';

interface ScreenCardProps {
    /** Positional name, for example "Screen 2". */
    label: string;
    isEditing: boolean;
    isDragging: boolean;
    canDelete: boolean;
    canMoveUp: boolean;
    canMoveDown: boolean;
    /** A click on the card itself: selects it without moving focus. */
    onSelect: () => void;
    /** The Edit button: selects it and goes to its settings. */
    onEdit: () => void;
    onDelete: () => void;
    onMove: (offset: -1 | 1) => void;
    onDragStart: (event: React.DragEvent<HTMLElement>) => void;
    onDragEnd: () => void;
    onDragOver: (event: React.DragEvent<HTMLDivElement>) => void;
    onDrop: (event: React.DragEvent<HTMLDivElement>) => void;
    children: React.ReactNode;
}

const stop = (action: () => void) => (event: React.MouseEvent) => {
    event.stopPropagation();
    action();
};

/**
 * One TRMNL screen in rotation. The card is clickable but is not itself a control:
 * its buttons are, so none is nested in another. Move up/down do what dragging does.
 */
export function ScreenCard({
    label, isEditing, isDragging, canDelete, canMoveUp, canMoveDown,
    onSelect, onEdit, onDelete, onMove, onDragStart, onDragEnd, onDragOver, onDrop, children,
}: ScreenCardProps) {
    return (
        <Card
            onClick={onSelect}
            onDragOver={onDragOver}
            onDrop={onDrop}
            className={`cursor-pointer p-3 transition-all duration-150 min-w-0 ${isEditing ? 'border-2 border-zinc-700 dark:border-zinc-200 shadow-lg' : ''} ${isDragging ? 'scale-[0.99] opacity-60' : (isEditing ? 'scale-100 hover:shadow-xl' : 'scale-100 hover:shadow-sm')}`}
        >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    {/* Mouse-only shortcut for the Move buttons. */}
                    <span
                        draggable
                        aria-hidden="true"
                        onDragStart={onDragStart}
                        onDragEnd={onDragEnd}
                        title="Drag to reorder screens"
                        className={`shrink-0 inline-flex items-center justify-center w-5 h-5 rounded border border-gray-300 dark:border-slate-700 text-xs text-gray-600 dark:text-gray-300 transition-transform duration-150 ${isDragging ? 'cursor-grabbing scale-110' : 'cursor-grab hover:scale-110'}`}
                    >
                        ⋮⋮
                    </span>
                    <span className="text-sm font-semibold truncate">{label}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                    <Button type="button" data-move="-1" variant="outline" size="sm" disabled={!canMoveUp}
                        onClick={stop(() => onMove(-1))} aria-label={`Move ${label} up`} title="Move up">
                        <span aria-hidden="true">↑</span>
                    </Button>
                    <Button type="button" data-move="1" variant="outline" size="sm" disabled={!canMoveDown}
                        onClick={stop(() => onMove(1))} aria-label={`Move ${label} down`} title="Move down">
                        <span aria-hidden="true">↓</span>
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={stop(onEdit)}
                        aria-label={`Edit ${label}`} aria-current={isEditing || undefined}>
                        Edit
                    </Button>
                    <Button type="button" variant="outline" size="sm" disabled={!canDelete} onClick={stop(onDelete)}
                        className="border-red-300 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/20"
                        aria-label={`Delete ${label}`} title={`Delete ${label}`}>
                        <span aria-hidden="true">🗑</span>
                    </Button>
                </div>
            </div>

            <div className={isEditing ? 'rounded-md p-2 bg-zinc-200 dark:bg-zinc-800' : ''}>
                {children}
            </div>
        </Card>
    );
}
