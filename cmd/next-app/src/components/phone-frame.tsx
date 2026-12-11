import Image from 'next/image';

interface PhoneFrameProps {
    /** An iPhone screenshot at 660×1434, from `public/ios/`. */
    src: string;
    alt: string;
    priority?: boolean;
    /** The `sizes` hint for the rendered width. */
    sizes?: string;
    /** Width classes for the frame; the screenshot keeps its aspect ratio. */
    className?: string;
}

/** An iPhone screenshot in a plain CSS bezel, so it reads as the app in light and dark mode. */
export function PhoneFrame({
    src,
    alt,
    priority = false,
    sizes = '(min-width: 768px) 16rem, 70vw',
    className = 'mx-auto w-full max-w-[16rem]',
}: PhoneFrameProps) {
    return (
        <div
            className={`${className} rounded-[2.25rem] border border-gray-300 bg-gray-900 p-1.5 shadow-xl dark:border-gray-700`}
        >
            <Image
                src={src}
                alt={alt}
                width={660}
                height={1434}
                sizes={sizes}
                className="h-auto w-full rounded-[1.85rem]"
                priority={priority}
            />
        </div>
    );
}
