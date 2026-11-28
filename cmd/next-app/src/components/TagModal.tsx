import React, { useId, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';

interface TagModalProps {
    isOpen: boolean;
    onClose: () => void;
    onSave: (tag: string) => void;
    currentTags?: string[];
    availableTags: string[];
}

export default function TagModal({ isOpen, onClose, onSave, currentTags = [], availableTags }: TagModalProps) {
    const [customTag, setCustomTag] = useState('');
    const titleId = useId();

    if (!isOpen) return null;

    const handleSave = (tag: string) => {
        onSave(tag);
        setCustomTag('');
        onClose();
    };

    return (
        <Dialog onClose={onClose} labelledBy={titleId}>
            <div className="flex justify-between items-center mb-4">
                <h3 id={titleId} className="text-xl font-bold text-gray-900 dark:text-white">Tag Job</h3>
                <button tabIndex={0} type="button" onClick={onClose} aria-label="Close" className="rounded text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white text-2xl">&times;</button>
            </div>

            <div className="mb-4">
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">Select a common tag:</p>
                <div className="flex flex-wrap gap-2">
                    {availableTags.map(tag => (
                        <button
                            tabIndex={0}
                            key={tag}
                            type="button"
                            onClick={() => { if (!currentTags.includes(tag)) handleSave(tag); }}
                            aria-pressed={currentTags.includes(tag)}
                            aria-disabled={currentTags.includes(tag) || undefined}
                            className={`px-3 py-1 rounded-full text-sm border transition-colors
                                ${currentTags.includes(tag)
                                    ? 'bg-blue-600 border-blue-500 text-white font-bold cursor-not-allowed shadow-md'
                                    : 'bg-gray-100 dark:bg-gray-700 border-gray-300 dark:border-gray-600 text-gray-700 dark:text-white hover:bg-gray-200 dark:hover:bg-gray-600 hover:border-gray-400'
                                }`}
                        >
                            {tag}
                        </button>
                    ))}
                </div>
            </div>

            {/* A form, so Enter in the field adds the tag. */}
            <form
                className="mb-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (customTag) handleSave(customTag);
                }}
            >
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">Or enter a custom tag:</p>
                <div className="flex gap-2">
                    <input
                        type="text"
                        aria-label="Custom tag"
                        value={customTag}
                        onChange={(e) => setCustomTag(e.target.value)}
                        className="min-w-0 flex-1 bg-gray-50 dark:bg-gray-800 border border-gray-300 dark:border-gray-700 text-gray-900 dark:text-white px-3 py-2 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                        placeholder="e.g., Workshop"
                    />
                    <button
                        tabIndex={0}
                        type="submit"
                        className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg font-medium"
                    >
                        Add
                    </button>
                </div>
            </form>
        </Dialog>
    );
}
