/**
 * PWUsage's Terms of Use: the one source for the website's /terms page and the plain-text custom
 * EULA pasted into App Store Connect (`scripts/print-terms.ts`). Edit the text here only.
 *
 * DRAFT: text inside `[[REVIEW: ...]]` is a fact or legal choice that needs the owner or a lawyer.
 * Never invent a value to clear one. While any remain, /terms is not indexed and the print script
 * refuses to produce App Store text (see docs/app-store-terms.md).
 */

export interface TermsSection {
    /** Stable anchor for the web page, and the key tests use to check required coverage. */
    id: string;
    title: string;
    /** Plain-text paragraphs. No HTML or Markdown: App Store Connect accepts only line breaks. */
    paragraphs: string[];
}

export const TERMS_TITLE = 'pwusage Terms of Use';

export const TERMS_UPDATED = '[[REVIEW: effective date, set when the terms are published]]';

/** Contact address for terms questions. Matches the privacy policy and support page. */
export const TERMS_CONTACT_EMAIL = 'support@fm.rodeo';

const DEVELOPER = '[[REVIEW: developer legal name, e.g. the entity shown as the App Store seller]]';

export const TERMS_SECTIONS: TermsSection[] = [
    {
        id: 'agreement',
        title: '1. About these terms',
        paragraphs: [
            `These terms are an agreement between you and ${DEVELOPER} ("we", "us"). They cover the pwusage iOS app and its widgets, Control Center control and Live Activities, the pwusage website, the TRMNL integration and AI assistant connections (together, "pwusage"). By using pwusage you agree to these terms. If you do not agree, do not use pwusage.`,
            'These terms are between you and us only, not with Apple Inc. We, not Apple, are solely responsible for pwusage and its content.',
            'Our Privacy Policy at https://pwusage.fm.rodeo/privacy explains what information pwusage uses and how. It is part of these terms.',
        ],
    },
    {
        id: 'eligibility',
        title: '2. Who can use pwusage',
        paragraphs: [
            'pwusage requires a Tesla account with access to a Tesla energy site, such as a Powerwall. You may connect only energy sites you own or are authorized to manage, and only with your own Tesla account.',
            '[[REVIEW: minimum age, e.g. "You must be at least 18, or the age of majority where you live, to use pwusage."]]',
            'If you invite others to a shared site or join one, each member can see that site\'s energy history, rate plans and settings, and members with the required Tesla permissions may be able to use the features below that change the Powerwall. Share a site only with people you trust to do so.',
        ],
    },
    {
        id: 'tesla',
        title: '3. Tesla services and your Tesla account',
        paragraphs: [
            'pwusage is an independent app. It is not made, endorsed or supported by Tesla, Inc. Tesla and Powerwall are trademarks of Tesla, Inc.',
            'pwusage depends on Tesla\'s sign-in and Fleet API. Tesla handles your sign-in, and you choose which permissions to grant. Tesla can change, limit, rate-limit or stop these services, or end pwusage\'s access, at any time. When that happens, readings can be late, incomplete or unavailable, and features can stop working. We are not responsible for Tesla\'s services, data or decisions.',
            'Your use of your Tesla account, Powerwall and other Tesla products remains subject to Tesla\'s own terms. You can revoke pwusage\'s access at any time in your Tesla account\'s third-party app settings; pwusage then stops working for your sites until you reconnect.',
        ],
    },
    {
        id: 'estimates',
        title: '4. Estimates, not advice',
        paragraphs: [
            'Bill estimates, "bill so far" totals, savings, payback, solar forecasts, Solar Health, export cushions, and Smart Shift recommendations and savings are estimates. They are calculated from Tesla\'s readings, the rate plan pwusage has for your site, and weather forecasts, and each of these can be late, incomplete or wrong.',
            'A rate plan in pwusage may come from Tesla, from public utility rate data, from an AI assistant you choose to use, or from your own entries. It may not match your utility\'s actual rates, fees, taxes, credits, minimum charges, demand charges or billing rules. Your utility bill is the only authority on what you owe.',
            'pwusage does not give financial, tax, legal, electrical or engineering advice, and it does not promise any saving. You decide when to run your jobs and how to set up your Powerwall, and you are responsible for those decisions.',
        ],
    },
    {
        id: 'powerwall-commands',
        title: '5. Features that change your Powerwall',
        paragraphs: [
            'Two features send commands to your Powerwall through Tesla, and only after you confirm them and grant Tesla\'s Energy Product Commands permission:',
            'Battery Saver raises your Powerwall\'s backup reserve to save its charge for when rates spike. pwusage then checks on a schedule and restores your previous backup reserve when the job it is waiting on ends, when the time you chose runs out, or when a built-in time limit is reached. While Battery Saver is on, your home may buy more energy from the grid than it otherwise would.',
            'Sync to Tesla sends pwusage\'s rate plan to your Powerwall. Your Powerwall uses its rate plan to decide when to charge and discharge, so a wrong rate plan can change how it behaves and what you pay.',
            'Commands can be delayed, rejected or applied only in part, and a restore can be delayed or fail if Tesla, your internet connection, your permissions or our service is unavailable. Tesla\'s app shows your Powerwall\'s actual settings. Check them there after any change, and change them there if pwusage cannot.',
            'Do not rely on pwusage to keep backup power available for an outage, a storm, medical equipment or any other situation where losing power could cause harm. Set your backup reserve in Tesla\'s app for those needs.',
        ],
    },
    {
        id: 'license',
        title: '6. Your license to use pwusage',
        paragraphs: [
            'We grant you a personal, non-exclusive, non-transferable, revocable license to use the pwusage iOS app on Apple-branded products you own or control, as permitted by the Usage Rules in the Apple Media Services Terms and Conditions (the app may also be used by other accounts associated with you through Family Sharing or volume purchasing), and to use the pwusage website for your own homes. We keep all other rights in pwusage.',
            '[[REVIEW: the pwusage source code is public on GitHub with no LICENSE file. Confirm whether the code is (or will be) under an open-source license, and if so add a sentence that the license governs the source code and these terms govern the app and service.]]',
        ],
    },
    {
        id: 'acceptable-use',
        title: '7. Acceptable use',
        paragraphs: [
            'Do not use pwusage to access a Tesla account or energy site without permission, interfere with or overload pwusage or Tesla\'s services, get around access limits, scrape or resell data, or break any law. We may suspend or end access that does.',
        ],
    },
    {
        id: 'third-party',
        title: '8. Other services',
        paragraphs: [
            'pwusage works with services run by others, including Tesla, Open-Meteo for weather forecasts, TRMNL displays, and AI assistants you choose to connect. Those services have their own terms and privacy policies, and you must follow the terms that apply to you, including your mobile data plan. We are not responsible for them.',
            'AI assistant connections can read your pwusage data and never change your Powerwall. What an AI assistant does with that data is governed by its provider\'s terms.',
        ],
    },
    {
        id: 'changes',
        title: '9. Changes and availability',
        paragraphs: [
            'pwusage is offered free of charge. Some features are labeled beta and may change or be removed. We may change, suspend or stop pwusage, or any feature, at any time. We may update these terms; we will post the new terms with an updated date, and continuing to use pwusage after that means you accept them.',
            'You can stop using pwusage at any time, and you can delete your account from the Delete Account page on the website. We may suspend or end your access if you break these terms.',
        ],
    },
    {
        id: 'disclaimers',
        title: '10. Disclaimers',
        paragraphs: [
            'To the fullest extent the law allows, pwusage is provided "as is" and "as available", without warranties of any kind, including warranties of accuracy, availability, merchantability, fitness for a particular purpose and non-infringement. Some places do not allow these exclusions, so some may not apply to you.',
            'If the iOS app fails to conform to any warranty that applies, you may notify Apple, and Apple will refund the purchase price of the app, if any. To the maximum extent the law allows, Apple has no other warranty obligation for the app. Any other claims, losses, liabilities, damages, costs or expenses from a failure to conform to a warranty are our responsibility, to the extent these terms do not exclude them.',
        ],
    },
    {
        id: 'liability',
        title: '11. Limitation of liability',
        paragraphs: [
            '[[REVIEW: limitation of liability. Choose the exclusions (e.g. indirect and consequential losses, energy costs, utility charges, equipment or property damage) and the cap (e.g. the greater of the amount you paid us in the past 12 months or a fixed amount), and confirm how they apply to consumers in each country where the app is offered.]]',
            'Nothing in these terms limits liability that cannot be limited under applicable law, including your rights as a consumer.',
        ],
    },
    {
        id: 'support-and-claims',
        title: '12. Support and claims about the app',
        paragraphs: [
            'We, not Apple, provide maintenance and support for pwusage, as described at https://pwusage.fm.rodeo/support. Apple has no obligation to provide any maintenance or support for the app.',
            'We, not Apple, are responsible for addressing any claims by you or a third party about the app or your use of it, including product liability claims, claims that the app fails to meet a legal or regulatory requirement, and claims under consumer protection, privacy or similar laws.',
            'If a third party claims that the app or your use of it infringes their intellectual property rights, we, not Apple, are solely responsible for investigating, defending, settling and discharging that claim.',
        ],
    },
    {
        id: 'legal-compliance',
        title: '13. Legal compliance',
        paragraphs: [
            'You represent and warrant that you are not located in a country that is subject to a U.S. Government embargo or that has been designated by the U.S. Government as a "terrorist supporting" country, and that you are not listed on any U.S. Government list of prohibited or restricted parties.',
        ],
    },
    {
        id: 'governing-law',
        title: '14. Governing law and disputes',
        paragraphs: [
            '[[REVIEW: governing law, venue, and any informal-resolution, arbitration or class-action terms. Do not adopt arbitration without legal advice.]]',
        ],
    },
    {
        id: 'apple-beneficiary',
        title: '15. Apple as third-party beneficiary',
        paragraphs: [
            'You and we acknowledge and agree that Apple and Apple\'s subsidiaries are third-party beneficiaries of these terms, and that once you accept them, Apple will have the right (and will be deemed to have accepted the right) to enforce these terms against you as a third-party beneficiary.',
        ],
    },
    {
        id: 'contact',
        title: '16. Contact',
        paragraphs: [
            `Send questions, complaints or claims about pwusage to ${TERMS_CONTACT_EMAIL}, or to ${DEVELOPER}, [[REVIEW: postal address]], [[REVIEW: telephone number]].`,
        ],
    },
];

const PLACEHOLDER_PATTERN = /\[\[REVIEW:[^\]]*\]\]/g;

/** The review placeholders still in the text, in order. Empty once the terms are ready to publish. */
export function termsReviewPlaceholders(): string[] {
    const text = [TERMS_UPDATED, ...TERMS_SECTIONS.flatMap((s) => [s.title, ...s.paragraphs])].join('\n');
    return text.match(PLACEHOLDER_PATTERN) ?? [];
}

/** The terms as plain text for App Store Connect's custom License Agreement field. */
export function termsPlainText(): string {
    const header = `${TERMS_TITLE}\nLast updated: ${TERMS_UPDATED}`;
    const sections = TERMS_SECTIONS.map((s) => [s.title, ...s.paragraphs].join('\n\n'));
    return [header, ...sections].join('\n\n') + '\n';
}
