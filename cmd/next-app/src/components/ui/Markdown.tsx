import ReactMarkdown from 'react-markdown'; // eslint-disable-line no-restricted-imports -- the one wrapper

/** Markdown whose links stay in Safari's Tab order. */
export function Markdown({ children }: { children: string }) {
    return (
        <ReactMarkdown
            components={{
                // `node` is react-markdown's syntax tree, not a DOM attribute.
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
                a: ({ node, children: label, href, ...props }) => <a tabIndex={0} href={href} {...props}>{label}</a>,
            }}
        >
            {children}
        </ReactMarkdown>
    );
}
