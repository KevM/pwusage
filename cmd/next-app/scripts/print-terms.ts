/**
 * Prints pwusage's Terms of Use as plain text for App Store Connect's custom License Agreement.
 *
 *   npx tsx scripts/print-terms.ts            # refuses while review placeholders remain
 *   npx tsx scripts/print-terms.ts --draft    # prints the draft anyway, for review only
 *
 * See docs/app-store-terms.md for where the text goes.
 */
import { termsPlainText, termsReviewPlaceholders } from '../src/lib/legal/terms-of-use';

const placeholders = termsReviewPlaceholders();
if (placeholders.length > 0 && !process.argv.includes('--draft')) {
    console.error(`The terms still have ${placeholders.length} review placeholder(s); resolve them before App Store use:`);
    for (const p of placeholders) console.error(`- ${p}`);
    process.exit(1);
}
process.stdout.write(termsPlainText());
